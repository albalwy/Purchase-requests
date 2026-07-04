const router = require('express').Router();
const { db, scryptHash, getSetting, setSetting, audit } = require('../db');
const { ROLES, requireRole } = require('../auth');
const { costCodeTree, costCodePath } = require('../helpers');
const erp = require('../erp');

// ================= المستخدمون =================
router.get('/users', requireRole('gm'), (req, res) => {
  const users = db.prepare('SELECT * FROM users ORDER BY id').all();
  const projects = db.prepare(`SELECT * FROM projects WHERE status = 'active' ORDER BY name`).all();
  const assignments = db.prepare('SELECT * FROM user_projects').all();
  const byUser = {};
  for (const a of assignments) (byUser[a.user_id] = byUser[a.user_id] || []).push(a.project_id);
  res.render('users', { users, projects, byUser, ROLES, edit: req.query.edit ? db.prepare('SELECT * FROM users WHERE id = ?').get(req.query.edit) : null });
});

router.post('/users', requireRole('gm'), (req, res) => {
  const { id, username, full_name, role, password } = req.body;
  const active = req.body.active ? 1 : 0;
  const projIds = [].concat(req.body.project_ids || []).map(Number).filter(Boolean);
  const tx = db.transaction(() => {
    let userId;
    if (id) {
      userId = Number(id);
      db.prepare('UPDATE users SET username = ?, full_name = ?, role = ?, active = ? WHERE id = ?')
        .run(username.trim(), full_name.trim(), role, active, userId);
      if (password) db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(scryptHash(password), userId);
    } else {
      if (!password) throw new Error('كلمة المرور مطلوبة للمستخدم الجديد');
      userId = db.prepare('INSERT INTO users (username, password_hash, full_name, role, active) VALUES (?,?,?,?,?)')
        .run(username.trim(), scryptHash(password), full_name.trim(), role, active).lastInsertRowid;
    }
    db.prepare('DELETE FROM user_projects WHERE user_id = ?').run(userId);
    const ins = db.prepare('INSERT INTO user_projects (user_id, project_id) VALUES (?,?)');
    for (const p of projIds) ins.run(userId, p);
    return userId;
  });
  const userId = tx();
  audit(req.user.id, id ? 'update' : 'create', 'user', userId, username);
  res.redirect('/users');
});

// ================= المشاريع =================
router.get('/projects', requireRole('gm', 'projects_manager', 'procurement'), (req, res) => {
  const projects = db.prepare('SELECT * FROM projects ORDER BY id').all();
  res.render('projects', { projects, edit: req.query.edit ? db.prepare('SELECT * FROM projects WHERE id = ?').get(req.query.edit) : null, canEdit: ['gm', 'admin'].includes(req.user.role) });
});

router.post('/projects', requireRole('gm'), (req, res) => {
  const { id, code, name, status } = req.body;
  if (id) {
    db.prepare('UPDATE projects SET code = ?, name = ?, status = ? WHERE id = ?').run(code.trim(), name.trim(), status || 'active', id);
  } else {
    db.prepare('INSERT INTO projects (code, name) VALUES (?,?)').run(code.trim(), name.trim());
  }
  audit(req.user.id, id ? 'update' : 'create', 'project', id || null, `${code} ${name}`);
  res.redirect('/projects');
});

// ================= دليل بنود التكلفة (4 مستويات) =================
router.get('/costcodes', requireRole('gm', 'projects_manager', 'procurement'), (req, res) => {
  const { all, byParent } = costCodeTree();
  const canEdit = ['gm', 'admin'].includes(req.user.role);
  const edit = req.query.edit ? db.prepare('SELECT * FROM cost_codes WHERE id = ?').get(req.query.edit) : null;
  res.render('costcodes', { all, byParent, canEdit, edit, costCodePath });
});

router.post('/costcodes', requireRole('gm'), (req, res) => {
  const { id, code, name, parent_id } = req.body;
  const parentId = parent_id ? Number(parent_id) : null;
  const level = parentId ? (db.prepare('SELECT level FROM cost_codes WHERE id = ?').get(parentId).level + 1) : 1;
  if (level > 4) return res.status(400).render('error', { title: 'خطأ', message: 'الدليل محدود بأربعة مستويات.' });
  if (id) {
    db.prepare('UPDATE cost_codes SET code = ?, name = ? WHERE id = ?').run(code.trim(), name.trim(), id);
  } else {
    db.prepare('INSERT INTO cost_codes (parent_id, code, name, level) VALUES (?,?,?,?)').run(parentId, code.trim(), name.trim(), level);
  }
  audit(req.user.id, id ? 'update' : 'create', 'cost_code', id || null, `${code} ${name}`);
  res.redirect('/costcodes');
});

router.post('/costcodes/:id/toggle', requireRole('gm'), (req, res) => {
  db.prepare('UPDATE cost_codes SET active = 1 - active WHERE id = ?').run(req.params.id);
  res.redirect('/costcodes');
});

// ================= الموردون =================
router.get('/vendors', requireRole('gm', 'procurement'), (req, res) => {
  const vendors = db.prepare('SELECT * FROM vendors ORDER BY name').all();
  res.render('vendors', { vendors, edit: req.query.edit ? db.prepare('SELECT * FROM vendors WHERE id = ?').get(req.query.edit) : null });
});

router.post('/vendors', requireRole('gm', 'procurement'), (req, res) => {
  const { id, name, vat_number, phone } = req.body;
  const active = req.body.active ? 1 : 0;
  if (id) {
    db.prepare('UPDATE vendors SET name = ?, vat_number = ?, phone = ?, active = ? WHERE id = ?').run(name.trim(), vat_number || null, phone || null, active, id);
  } else {
    db.prepare('INSERT INTO vendors (name, vat_number, phone) VALUES (?,?,?)').run(name.trim(), vat_number || null, phone || null);
  }
  audit(req.user.id, id ? 'update' : 'create', 'vendor', id || null, name);
  res.redirect('/vendors');
});

// ================= الإعدادات (الحدود المالية + ربط النظام المحاسبي) =================
const SETTING_KEYS = ['company_name', 'vat_rate', 'petty_limit', 'quotes_limit', 'max_limit',
  'erp_server', 'erp_port', 'erp_database', 'erp_user', 'erp_password', 'erp_encrypt',
  'erp_items_table', 'erp_items_code_col', 'erp_items_name_col', 'erp_items_unit_col',
  'erp_stock_table', 'erp_stock_item_col', 'erp_stock_qty_col', 'erp_stock_wh_col'];

router.get('/settings', requireRole('gm'), (req, res) => {
  const s = {};
  for (const k of SETTING_KEYS) s[k] = getSetting(k) || '';
  res.render('settings', { s, saved: req.query.saved === '1', testResult: null });
});

router.post('/settings', requireRole('gm'), (req, res) => {
  for (const k of SETTING_KEYS) {
    if (k === 'erp_password' && !req.body[k]) continue; // لا تمسح كلمة المرور إن تُركت فارغة
    if (k in req.body) setSetting(k, req.body[k]);
  }
  setSetting('erp_encrypt', req.body.erp_encrypt ? '1' : '0');
  audit(req.user.id, 'update', 'settings', null, null);
  res.redirect('/settings?saved=1');
});

router.post('/settings/test-erp', requireRole('gm'), async (req, res) => {
  const s = {};
  for (const k of SETTING_KEYS) s[k] = getSetting(k) || '';
  let testResult;
  try {
    const v = await erp.testConnection();
    testResult = { ok: true, message: `تم الاتصال بنجاح: ${String(v).split('\n')[0]}` };
  } catch (e) {
    testResult = { ok: false, message: `فشل الاتصال: ${e.message}` };
  }
  res.render('settings', { s, saved: false, testResult });
});

module.exports = router;
