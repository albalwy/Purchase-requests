const router = require('express').Router();
const { db, audit } = require('../db');
const { requireRole, userProjectIds } = require('../auth');
const { PO_STATUS, PR_STATUS, fmtMoney, nextNumber, limits } = require('../helpers');

function getPO(id) {
  return db.prepare(`
    SELECT o.*, p.name project_name, p.code project_code, v.name vendor_name, v.vat_number vendor_vat,
           r.number pr_number, u.full_name creator
    FROM purchase_orders o
    JOIN projects p ON p.id = o.project_id
    JOIN vendors v ON v.id = o.vendor_id
    JOIN purchase_requests r ON r.id = o.pr_id
    JOIN users u ON u.id = o.created_by
    WHERE o.id = ?`).get(id);
}

router.get('/orders', (req, res) => {
  const pids = userProjectIds(req.user);
  const scope = pids ? `AND o.project_id IN (${pids.join(',')})` : '';
  const rows = db.prepare(`
    SELECT o.*, p.name project_name, v.name vendor_name, r.number pr_number
    FROM purchase_orders o JOIN projects p ON p.id = o.project_id
    JOIN vendors v ON v.id = o.vendor_id JOIN purchase_requests r ON r.id = o.pr_id
    WHERE 1=1 ${scope} ORDER BY o.id DESC LIMIT 200`).all();
  res.render('pos', { rows, PO_STATUS, fmtMoney });
});

// إنشاء أمر شراء من طلب معتمد
router.get('/orders/new/:prId', requireRole('procurement'), (req, res) => {
  const pr = db.prepare(`
    SELECT r.*, p.name project_name, p.code project_code FROM purchase_requests r
    JOIN projects p ON p.id = r.project_id WHERE r.id = ? AND r.status = 'approved'`).get(req.params.prId);
  if (!pr) return res.status(400).render('error', { title: 'غير صالح', message: 'الطلب غير موجود أو غير معتمد.' });
  const lines = db.prepare('SELECT * FROM pr_lines WHERE pr_id = ?').all(pr.id);
  const vendors = db.prepare('SELECT * FROM vendors WHERE active = 1 ORDER BY name').all();
  res.render('po_form', { pr, lines, vendors, vat: limits().vat, fmtMoney });
});

router.post('/orders', requireRole('procurement'), (req, res) => {
  const pr = db.prepare(`SELECT r.*, p.code project_code FROM purchase_requests r JOIN projects p ON p.id = r.project_id WHERE r.id = ? AND r.status = 'approved'`).get(req.body.pr_id);
  if (!pr) return res.status(400).send('الطلب غير معتمد');
  const vendorId = parseInt(req.body.vendor_id, 10);
  if (!vendorId) return res.status(400).render('error', { title: 'خطأ', message: 'اختر المورد.' });

  const names = [].concat(req.body.item_name || []);
  const units = [].concat(req.body.unit || []);
  const qtys = [].concat(req.body.qty || []);
  const prices = [].concat(req.body.unit_price || []);
  const vat = limits().vat;

  const tx = db.transaction(() => {
    let subtotal = 0;
    const items = [];
    for (let i = 0; i < names.length; i++) {
      if (!String(names[i] || '').trim()) continue;
      const qty = parseFloat(qtys[i]) || 0;
      const price = parseFloat(prices[i]) || 0;
      const lineTotal = Math.round(qty * price * 100) / 100;
      subtotal += lineTotal;
      items.push({ name: String(names[i]).trim(), unit: String(units[i] || ''), qty, price, lineTotal });
    }
    if (!items.length) throw new Error('أضف بنداً واحداً على الأقل.');
    const vatAmount = Math.round(subtotal * vat) / 100;
    const number = nextNumber('PO', 'purchase_orders', pr.project_code);
    const info = db.prepare(`
      INSERT INTO purchase_orders (number, pr_id, project_id, vendor_id, status, payment_terms, delivery_terms, notes, subtotal, vat_rate, vat_amount, total, created_by)
      VALUES (?,?,?,?,'sent',?,?,?,?,?,?,?,?)`)
      .run(number, pr.id, pr.project_id, vendorId, req.body.payment_terms || null, req.body.delivery_terms || null,
        req.body.notes || null, subtotal, vat, vatAmount, subtotal + vatAmount, req.user.id);
    const ins = db.prepare('INSERT INTO po_lines (po_id, item_name, unit, qty, unit_price, line_total) VALUES (?,?,?,?,?,?)');
    for (const it of items) ins.run(info.lastInsertRowid, it.name, it.unit, it.qty, it.price, it.lineTotal);
    db.prepare(`UPDATE purchase_requests SET status = 'po_issued' WHERE id = ?`).run(pr.id);
    return info.lastInsertRowid;
  });
  const id = tx();
  audit(req.user.id, 'create', 'purchase_order', id, null);
  res.redirect(`/orders/${id}`);
});

router.get('/orders/:id', (req, res) => {
  const po = getPO(req.params.id);
  if (!po) return res.status(404).render('error', { title: 'غير موجود', message: 'أمر الشراء غير موجود.' });
  const lines = db.prepare('SELECT * FROM po_lines WHERE po_id = ?').all(po.id);
  res.render('po_view', {
    po, lines, PO_STATUS, fmtMoney,
    print: req.query.print === '1',
    canManage: ['procurement', 'admin'].includes(req.user.role)
  });
});

router.post('/orders/:id/status', requireRole('procurement'), (req, res) => {
  const status = req.body.status;
  if (!['closed', 'cancelled'].includes(status)) return res.status(400).send('حالة غير صالحة');
  const po = getPO(req.params.id);
  if (!po || po.status !== 'sent') return res.status(400).send('غير صالح');
  db.prepare('UPDATE purchase_orders SET status = ? WHERE id = ?').run(status, po.id);
  if (status === 'cancelled') db.prepare(`UPDATE purchase_requests SET status = 'approved' WHERE id = ?`).run(po.pr_id);
  audit(req.user.id, status === 'closed' ? 'close' : 'cancel', 'purchase_order', po.id, null);
  res.redirect(`/orders/${po.id}`);
});

module.exports = router;
