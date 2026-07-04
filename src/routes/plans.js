const router = require('express').Router();
const { db, audit } = require('../db');
const { requireRole, userProjectIds, canAccessProject } = require('../auth');
const { PLAN_STATUS, fmtMoney, currentMonth, leafCostCodes } = require('../helpers');

function getPlan(id) {
  return db.prepare(`
    SELECT m.*, p.name project_name, p.code project_code, u.full_name creator, a.full_name approver
    FROM monthly_plans m JOIN projects p ON p.id = m.project_id
    JOIN users u ON u.id = m.created_by LEFT JOIN users a ON a.id = m.approved_by
    WHERE m.id = ?`).get(id);
}

router.get('/plans', (req, res) => {
  const pids = userProjectIds(req.user);
  const scope = pids ? `AND m.project_id IN (${pids.join(',')})` : '';
  const rows = db.prepare(`
    SELECT m.*, p.name project_name,
      (SELECT COALESCE(SUM(est_value),0) FROM plan_lines WHERE plan_id = m.id) total
    FROM monthly_plans m JOIN projects p ON p.id = m.project_id
    WHERE 1=1 ${scope} ORDER BY m.month DESC, m.id DESC LIMIT 100`).all();
  res.render('plans', { rows, PLAN_STATUS, fmtMoney });
});

router.get('/plans/new', requireRole('supervisor', 'projects_manager'), (req, res) => {
  const pids = userProjectIds(req.user);
  const w = pids ? `AND id IN (${pids.join(',')})` : '';
  const projects = db.prepare(`SELECT * FROM projects WHERE status = 'active' ${w} ORDER BY name`).all();
  res.render('plan_form', { projects, costCodes: leafCostCodes(), currentMonth: currentMonth() });
});

router.post('/plans', requireRole('supervisor', 'projects_manager'), (req, res) => {
  const projectId = parseInt(req.body.project_id, 10);
  if (!canAccessProject(req.user, projectId)) return res.status(403).send('غير مصرح بهذا المشروع');
  const month = req.body.month || currentMonth();
  const exists = db.prepare('SELECT id FROM monthly_plans WHERE project_id = ? AND month = ?').get(projectId, month);
  if (exists) return res.status(400).render('error', { title: 'مكرر', message: 'توجد خطة لهذا المشروع في هذا الشهر بالفعل.' });

  const descs = [].concat(req.body.description || []);
  const units = [].concat(req.body.unit || []);
  const qtys = [].concat(req.body.qty || []);
  const ccs = [].concat(req.body.cost_code_id || []);
  const vals = [].concat(req.body.est_value || []);

  const tx = db.transaction(() => {
    const info = db.prepare(`INSERT INTO monthly_plans (project_id, month, status, notes, created_by) VALUES (?,?,'pending',?,?)`)
      .run(projectId, month, req.body.notes || null, req.user.id);
    const ins = db.prepare(`INSERT INTO plan_lines (plan_id, cost_code_id, description, unit, qty, est_value) VALUES (?,?,?,?,?,?)`);
    let count = 0;
    for (let i = 0; i < descs.length; i++) {
      if (!String(descs[i] || '').trim()) continue;
      ins.run(info.lastInsertRowid, parseInt(ccs[i], 10), String(descs[i]).trim(), String(units[i] || ''), parseFloat(qtys[i]) || 0, parseFloat(vals[i]) || 0);
      count++;
    }
    if (!count) throw new Error('أضف بنداً واحداً على الأقل للخطة.');
    return info.lastInsertRowid;
  });
  const id = tx();
  audit(req.user.id, 'create', 'monthly_plan', id, `${projectId}/${month}`);
  res.redirect(`/plans/${id}`);
});

router.get('/plans/:id', (req, res) => {
  const plan = getPlan(req.params.id);
  if (!plan || !canAccessProject(req.user, plan.project_id)) return res.status(404).render('error', { title: 'غير موجود', message: 'الخطة غير موجودة.' });
  const lines = db.prepare(`
    SELECT l.*, c.code cc_code, c.name cc_name FROM plan_lines l JOIN cost_codes c ON c.id = l.cost_code_id
    WHERE l.plan_id = ?`).all(plan.id);
  const total = lines.reduce((s, l) => s + l.est_value, 0);
  // المستهلك من الخطة: الطلبات «ضمن الخطة» لنفس المشروع والشهر
  const consumed = db.prepare(`
    SELECT COALESCE(SUM(l.est_value),0) t FROM pr_lines l JOIN purchase_requests r ON r.id = l.pr_id
    WHERE r.project_id = ? AND r.within_plan = 1 AND r.status IN ('pending_pm','pending_gm','approved','po_issued')
      AND strftime('%Y-%m', r.created_at) = ?`).get(plan.project_id, plan.month).t;
  res.render('plan_view', {
    plan, lines, total, consumed, PLAN_STATUS, fmtMoney,
    canApprove: plan.status === 'pending' && ['gm', 'admin'].includes(req.user.role)
  });
});

router.post('/plans/:id/approve', requireRole('gm'), (req, res) => {
  const plan = getPlan(req.params.id);
  if (!plan || plan.status !== 'pending') return res.status(400).send('حالة غير صالحة');
  db.prepare(`UPDATE monthly_plans SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ?`)
    .run(req.user.id, new Date().toISOString(), plan.id);
  audit(req.user.id, 'approve', 'monthly_plan', plan.id, null);
  res.redirect(`/plans/${plan.id}`);
});

router.post('/plans/:id/reject', requireRole('gm'), (req, res) => {
  const plan = getPlan(req.params.id);
  if (!plan || plan.status !== 'pending') return res.status(400).send('حالة غير صالحة');
  db.prepare(`UPDATE monthly_plans SET status = 'rejected', reject_reason = ? WHERE id = ?`)
    .run(req.body.reason || null, plan.id);
  audit(req.user.id, 'reject', 'monthly_plan', plan.id, req.body.reason);
  res.redirect(`/plans/${plan.id}`);
});

module.exports = router;
