const { db, getSetting } = require('./db');

const PR_STATUS = {
  draft: { label: 'مسودة', cls: 'gray' },
  pending_pm: { label: 'بانتظار مدير المشاريع', cls: 'amber' },
  pending_gm: { label: 'بانتظار المدير العام', cls: 'orange' },
  approved: { label: 'معتمد', cls: 'green' },
  rejected: { label: 'مرفوض', cls: 'red' },
  po_issued: { label: 'صدر أمر شراء', cls: 'blue' }
};
const PLAN_STATUS = {
  draft: { label: 'مسودة', cls: 'gray' },
  pending: { label: 'بانتظار اعتماد المدير العام', cls: 'amber' },
  approved: { label: 'معتمدة', cls: 'green' },
  rejected: { label: 'مرفوضة', cls: 'red' }
};
const PO_STATUS = {
  sent: { label: 'مرسل للمورد', cls: 'blue' },
  closed: { label: 'مغلق', cls: 'green' },
  cancelled: { label: 'ملغي', cls: 'red' }
};

function fmtMoney(n) {
  return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function currentMonth() {
  return new Date().toISOString().slice(0, 7); // YYYY-MM
}

// ترقيم المستندات: PR-{كود المشروع}-{السنة}-{تسلسل}
function nextNumber(prefix, table, projectCode) {
  const year = new Date().getFullYear();
  const like = `${prefix}-${projectCode}-${year}-%`;
  const r = db.prepare(`SELECT COUNT(*) c FROM ${table} WHERE number LIKE ?`).get(like);
  const seq = String(r.c + 1).padStart(4, '0');
  return `${prefix}-${projectCode}-${year}-${seq}`;
}

// فحص «ضمن الخطة الشهرية»: خطة معتمدة للمشروع والشهر، كل بنود الطلب واردة فيها،
// وإجمالي الطلب ضمن المتبقي من سقف الخطة
function checkWithinPlan(projectId, lines, totalEst) {
  const month = currentMonth();
  const plan = db.prepare(`SELECT * FROM monthly_plans WHERE project_id = ? AND month = ? AND status = 'approved'`)
    .get(projectId, month);
  if (!plan) return { within: false, reason: 'لا توجد خطة شهرية معتمدة لهذا الشهر' };

  const planCodes = new Set(db.prepare('SELECT cost_code_id FROM plan_lines WHERE plan_id = ?').all(plan.id).map(r => r.cost_code_id));
  for (const l of lines) {
    if (!planCodes.has(Number(l.cost_code_id))) return { within: false, reason: 'بند تكلفة غير وارد في الخطة الشهرية' };
  }
  const planTotal = db.prepare('SELECT COALESCE(SUM(est_value),0) t FROM plan_lines WHERE plan_id = ?').get(plan.id).t;
  const consumed = db.prepare(`
    SELECT COALESCE(SUM(l.est_value),0) t FROM pr_lines l
    JOIN purchase_requests r ON r.id = l.pr_id
    WHERE r.project_id = ? AND r.within_plan = 1
      AND r.status IN ('pending_pm','pending_gm','approved','po_issued')
      AND strftime('%Y-%m', r.created_at) = ?`).get(projectId, month).t;
  if (totalEst > planTotal - consumed) {
    return { within: false, reason: `يتجاوز المتبقي من سقف الخطة (${fmtMoney(planTotal - consumed)} ر.س)` };
  }
  return { within: true, reason: '' };
}

// شجرة بنود التكلفة مع المسار الكامل للعرض
function costCodeTree() {
  const all = db.prepare('SELECT * FROM cost_codes WHERE active = 1 ORDER BY level, code').all();
  const byParent = {};
  for (const c of all) {
    const k = c.parent_id || 0;
    (byParent[k] = byParent[k] || []).push(c);
  }
  return { all, byParent };
}
function costCodePath(id) {
  const parts = [];
  let cur = db.prepare('SELECT * FROM cost_codes WHERE id = ?').get(id);
  while (cur) {
    parts.unshift(`${cur.code} ${cur.name}`);
    cur = cur.parent_id ? db.prepare('SELECT * FROM cost_codes WHERE id = ?').get(cur.parent_id) : null;
  }
  return parts.join(' / ');
}
// البنود الورقية (بلا أبناء) — هي وحدها القابلة للاختيار على المستندات
function leafCostCodes() {
  return db.prepare(`
    SELECT c.*, (SELECT COUNT(*) FROM cost_codes x WHERE x.parent_id = c.id AND x.active = 1) AS kids
    FROM cost_codes c WHERE c.active = 1 ORDER BY c.level, c.code`).all()
    .filter(c => c.kids === 0)
    .map(c => ({ id: c.id, label: costCodePath(c.id) }));
}

function limits() {
  return {
    petty: parseFloat(getSetting('petty_limit') || '0'),
    quotes: parseFloat(getSetting('quotes_limit') || '0'),
    max: parseFloat(getSetting('max_limit') || '0'),
    vat: parseFloat(getSetting('vat_rate') || '15')
  };
}

module.exports = { PR_STATUS, PLAN_STATUS, PO_STATUS, fmtMoney, currentMonth, nextNumber, checkWithinPlan, costCodeTree, costCodePath, leafCostCodes, limits };
