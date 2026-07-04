const router = require('express').Router();
const { db, verifyPassword, audit } = require('../db');
const { requireLogin, userProjectIds } = require('../auth');
const { PR_STATUS, PLAN_STATUS, fmtMoney, currentMonth } = require('../helpers');

router.get('/login', (req, res) => {
  if (req.session.userId) return res.redirect('/');
  res.render('login', { error: null });
});

router.post('/login', (req, res) => {
  const { username, password } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get((username || '').trim());
  if (!user || !verifyPassword(password || '', user.password_hash)) {
    return res.render('login', { error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
  }
  req.session.userId = user.id;
  audit(user.id, 'login', 'user', user.id, null);
  res.redirect('/');
});

router.post('/logout', (req, res) => req.session.destroy(() => res.redirect('/login')));

router.get('/', requireLogin, (req, res) => {
  const u = req.user;
  const pids = userProjectIds(u);
  const scope = pids ? `AND r.project_id IN (${pids.join(',')})` : '';

  const counts = {};
  for (const s of Object.keys(PR_STATUS)) {
    counts[s] = db.prepare(`SELECT COUNT(*) c FROM purchase_requests r WHERE r.status = ? ${scope}`).get(s).c;
  }

  // ما ينتظر اعتماد المستخدم الحالي
  let awaiting = [];
  if (u.role === 'projects_manager' || u.role === 'admin') {
    awaiting = awaiting.concat(db.prepare(`
      SELECT r.*, p.name project_name, 'pr' kind FROM purchase_requests r JOIN projects p ON p.id = r.project_id
      WHERE r.status = 'pending_pm' ORDER BY r.created_at`).all());
  }
  if (u.role === 'gm' || u.role === 'admin') {
    awaiting = awaiting.concat(db.prepare(`
      SELECT r.*, p.name project_name, 'pr' kind FROM purchase_requests r JOIN projects p ON p.id = r.project_id
      WHERE r.status = 'pending_gm' ORDER BY r.created_at`).all());
    awaiting = awaiting.concat(db.prepare(`
      SELECT m.*, p.name project_name, 'plan' kind, (p.code || ' / ' || m.month) number FROM monthly_plans m
      JOIN projects p ON p.id = m.project_id WHERE m.status = 'pending' ORDER BY m.created_at`).all());
  }

  const recent = db.prepare(`
    SELECT r.*, p.name project_name, u2.full_name creator,
      (SELECT COALESCE(SUM(est_value),0) FROM pr_lines WHERE pr_id = r.id) total
    FROM purchase_requests r JOIN projects p ON p.id = r.project_id JOIN users u2 ON u2.id = r.created_by
    WHERE 1=1 ${scope} ORDER BY r.id DESC LIMIT 8`).all();

  // خطط الشهر الحالي
  const plans = db.prepare(`
    SELECT m.*, p.name project_name FROM monthly_plans m JOIN projects p ON p.id = m.project_id
    WHERE m.month = ? ${pids ? `AND m.project_id IN (${pids.join(',')})` : ''}`).all(currentMonth());

  res.render('dashboard', { counts, awaiting, recent, plans, PR_STATUS, PLAN_STATUS, fmtMoney, currentMonth: currentMonth() });
});

module.exports = router;
