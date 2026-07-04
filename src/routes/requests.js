const router = require('express').Router();
const { db, audit } = require('../db');
const { requireRole, userProjectIds, canAccessProject } = require('../auth');
const { PR_STATUS, fmtMoney, nextNumber, checkWithinPlan, leafCostCodes, limits } = require('../helpers');
const erp = require('../erp');

function prTotal(prId) {
  return db.prepare('SELECT COALESCE(SUM(est_value),0) t FROM pr_lines WHERE pr_id = ?').get(prId).t;
}
function getPR(id) {
  return db.prepare(`
    SELECT r.*, p.name project_name, p.code project_code, u.full_name creator,
           pm.full_name pm_name, gm.full_name gm_name, rj.full_name rejecter
    FROM purchase_requests r
    JOIN projects p ON p.id = r.project_id
    JOIN users u ON u.id = r.created_by
    LEFT JOIN users pm ON pm.id = r.pm_approved_by
    LEFT JOIN users gm ON gm.id = r.gm_approved_by
    LEFT JOIN users rj ON rj.id = r.rejected_by
    WHERE r.id = ?`).get(id);
}
function userProjects(user) {
  const pids = userProjectIds(user);
  const w = pids ? `AND id IN (${pids.join(',')})` : '';
  return db.prepare(`SELECT * FROM projects WHERE status = 'active' ${w} ORDER BY name`).all();
}
function parseLines(body) {
  const names = [].concat(body.item_name || []);
  const codes = [].concat(body.item_code || []);
  const units = [].concat(body.unit || []);
  const qtys = [].concat(body.qty || []);
  const ccs = [].concat(body.cost_code_id || []);
  const vals = [].concat(body.est_value || []);
  const lines = [];
  for (let i = 0; i < names.length; i++) {
    if (!String(names[i] || '').trim()) continue;
    lines.push({
      item_name: String(names[i]).trim(),
      item_code: String(codes[i] || '').trim(),
      unit: String(units[i] || '').trim(),
      qty: parseFloat(qtys[i]) || 0,
      cost_code_id: parseInt(ccs[i], 10),
      est_value: parseFloat(vals[i]) || 0
    });
  }
  return lines;
}

// ---- قائمة الطلبات ----
router.get('/requests', (req, res) => {
  const pids = userProjectIds(req.user);
  const scope = pids ? `AND r.project_id IN (${pids.join(',')})` : '';
  const status = req.query.status || '';
  const rows = db.prepare(`
    SELECT r.*, p.name project_name, u.full_name creator,
      (SELECT COALESCE(SUM(est_value),0) FROM pr_lines WHERE pr_id = r.id) total
    FROM purchase_requests r JOIN projects p ON p.id = r.project_id JOIN users u ON u.id = r.created_by
    WHERE 1=1 ${scope} ${status ? 'AND r.status = @status' : ''}
    ORDER BY r.id DESC LIMIT 200`).all(status ? { status } : {});
  res.render('prs', { rows, PR_STATUS, fmtMoney, status });
});

// ---- إنشاء طلب ----
router.get('/requests/new', requireRole('warehouse', 'supervisor', 'projects_manager'), (req, res) => {
  res.render('pr_form', {
    projects: userProjects(req.user),
    costCodes: leafCostCodes(),
    limits: limits(),
    erpConfigured: erp.erpConfigured()
  });
});

router.post('/requests', requireRole('warehouse', 'supervisor', 'projects_manager'), (req, res) => {
  const projectId = parseInt(req.body.project_id, 10);
  if (!canAccessProject(req.user, projectId)) return res.status(403).send('غير مصرح بهذا المشروع');
  const lines = parseLines(req.body);
  if (!lines.length) return res.status(400).render('error', { title: 'خطأ', message: 'أضف بنداً واحداً على الأقل للطلب.' });

  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  const total = lines.reduce((s, l) => s + l.est_value, 0);
  const planCheck = checkWithinPlan(projectId, lines, total);
  const number = nextNumber('PR', 'purchase_requests', project.code);

  const tx = db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO purchase_requests (number, project_id, status, within_plan, need_date, notes, created_by)
      VALUES (?,?,?,?,?,?,?)`)
      .run(number, projectId, 'pending_pm', planCheck.within ? 1 : 0, req.body.need_date || null, req.body.notes || null, req.user.id);
    const ins = db.prepare(`INSERT INTO pr_lines (pr_id, item_code, item_name, unit, qty, cost_code_id, est_value) VALUES (?,?,?,?,?,?,?)`);
    for (const l of lines) ins.run(info.lastInsertRowid, l.item_code, l.item_name, l.unit, l.qty, l.cost_code_id, l.est_value);
    return info.lastInsertRowid;
  });
  const id = tx();
  audit(req.user.id, 'create', 'purchase_request', id, number);
  res.redirect(`/requests/${id}`);
});

// ---- عرض الطلب ----
router.get('/requests/:id', (req, res) => {
  const pr = getPR(req.params.id);
  if (!pr || !canAccessProject(req.user, pr.project_id)) return res.status(404).render('error', { title: 'غير موجود', message: 'الطلب غير موجود.' });
  const lines = db.prepare(`
    SELECT l.*, c.code cc_code, c.name cc_name FROM pr_lines l JOIN cost_codes c ON c.id = l.cost_code_id
    WHERE l.pr_id = ?`).all(pr.id);
  const po = db.prepare('SELECT * FROM purchase_orders WHERE pr_id = ?').get(pr.id);
  const lim = limits();
  const total = prTotal(pr.id);
  res.render('pr_view', {
    pr, lines, po, PR_STATUS, fmtMoney, total,
    isPetty: lim.petty > 0 && total <= lim.petty,
    canApprovePM: pr.status === 'pending_pm' && ['projects_manager', 'admin'].includes(req.user.role),
    canApproveGM: pr.status === 'pending_gm' && ['gm', 'admin'].includes(req.user.role),
    canMakePO: pr.status === 'approved' && ['procurement', 'admin'].includes(req.user.role)
  });
});

// ---- الاعتماد والرفض ----
router.post('/requests/:id/approve', (req, res) => {
  const pr = getPR(req.params.id);
  if (!pr) return res.status(404).send('غير موجود');
  const lim = limits();
  const total = prTotal(pr.id);
  const now = new Date().toISOString();

  if (pr.status === 'pending_pm' && ['projects_manager', 'admin'].includes(req.user.role)) {
    // ضمن الخطة (وتحت الحد الأعلى إن كان مفعّلاً) → يكفي مدير المشاريع، وإلا يصعد للمدير العام
    const exceedsMax = lim.max > 0 && total > lim.max;
    const next = (pr.within_plan && !exceedsMax) ? 'approved' : 'pending_gm';
    db.prepare(`UPDATE purchase_requests SET status = ?, pm_approved_by = ?, pm_approved_at = ? WHERE id = ?`)
      .run(next, req.user.id, now, pr.id);
    audit(req.user.id, 'approve_pm', 'purchase_request', pr.id, next);
  } else if (pr.status === 'pending_gm' && ['gm', 'admin'].includes(req.user.role)) {
    db.prepare(`UPDATE purchase_requests SET status = 'approved', gm_approved_by = ?, gm_approved_at = ? WHERE id = ?`)
      .run(req.user.id, now, pr.id);
    audit(req.user.id, 'approve_gm', 'purchase_request', pr.id, null);
  } else {
    return res.status(403).send('غير مصرح');
  }
  res.redirect(`/requests/${pr.id}`);
});

router.post('/requests/:id/reject', (req, res) => {
  const pr = getPR(req.params.id);
  if (!pr) return res.status(404).send('غير موجود');
  const allowed = (pr.status === 'pending_pm' && ['projects_manager', 'admin'].includes(req.user.role))
    || (pr.status === 'pending_gm' && ['gm', 'admin'].includes(req.user.role));
  if (!allowed) return res.status(403).send('غير مصرح');
  db.prepare(`UPDATE purchase_requests SET status = 'rejected', rejected_by = ?, rejected_at = ?, reject_reason = ? WHERE id = ?`)
    .run(req.user.id, new Date().toISOString(), req.body.reason || null, pr.id);
  audit(req.user.id, 'reject', 'purchase_request', pr.id, req.body.reason);
  res.redirect(`/requests/${pr.id}`);
});

// ---- واجهات مساعدة: البحث في أصناف النظام المحاسبي ورصيدها ----
router.get('/api/items', async (req, res) => {
  try {
    const items = await erp.searchItems(String(req.query.q || '').trim());
    res.json({ ok: true, items });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
});
router.get('/api/stock/:code', async (req, res) => {
  try {
    const rows = await erp.getStock(req.params.code);
    res.json({ ok: true, rows });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
});

module.exports = router;
