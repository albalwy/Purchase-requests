const { db } = require('./db');

const ROLES = {
  admin: 'مدير النظام',
  warehouse: 'أمين مستودع',
  supervisor: 'مشرف مشروع',
  projects_manager: 'مدير المشاريع',
  procurement: 'مدير المشتريات',
  gm: 'المدير العام'
};

function requireLogin(req, res, next) {
  if (!req.session.userId) return res.redirect('/login');
  const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(req.session.userId);
  if (!user) { req.session.destroy(() => {}); return res.redirect('/login'); }
  req.user = user;
  res.locals.user = user;
  res.locals.roleName = ROLES[user.role] || user.role;
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.redirect('/login');
    if (req.user.role === 'admin' || roles.includes(req.user.role)) return next();
    return res.status(403).render('error', { title: 'غير مصرح', message: 'ليست لديك صلاحية الوصول لهذه الصفحة.' });
  };
}

// المشاريع المسموح بها للمستخدم: null = كل المشاريع
function userProjectIds(user) {
  if (!['warehouse', 'supervisor'].includes(user.role)) return null;
  const rows = db.prepare('SELECT project_id FROM user_projects WHERE user_id = ?').all(user.id);
  return rows.length ? rows.map(r => r.project_id) : null;
}

function canAccessProject(user, projectId) {
  const ids = userProjectIds(user);
  return ids === null || ids.includes(Number(projectId));
}

module.exports = { ROLES, requireLogin, requireRole, userProjectIds, canAccessProject };
