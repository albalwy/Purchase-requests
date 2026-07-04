const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'app.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS user_projects (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, project_id)
);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS cost_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id INTEGER REFERENCES cost_codes(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  level INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (parent_id, code)
);
CREATE TABLE IF NOT EXISTS vendors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  vat_number TEXT,
  phone TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS monthly_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  month TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  approved_by INTEGER REFERENCES users(id),
  approved_at TEXT,
  reject_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (project_id, month)
);
CREATE TABLE IF NOT EXISTS plan_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id INTEGER NOT NULL REFERENCES monthly_plans(id) ON DELETE CASCADE,
  cost_code_id INTEGER NOT NULL REFERENCES cost_codes(id),
  description TEXT NOT NULL,
  unit TEXT,
  qty REAL NOT NULL DEFAULT 0,
  est_value REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS purchase_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  status TEXT NOT NULL DEFAULT 'draft',
  within_plan INTEGER NOT NULL DEFAULT 0,
  need_date TEXT,
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  pm_approved_by INTEGER REFERENCES users(id),
  pm_approved_at TEXT,
  gm_approved_by INTEGER REFERENCES users(id),
  gm_approved_at TEXT,
  rejected_by INTEGER REFERENCES users(id),
  rejected_at TEXT,
  reject_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS pr_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_id INTEGER NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
  item_code TEXT,
  item_name TEXT NOT NULL,
  unit TEXT,
  qty REAL NOT NULL DEFAULT 0,
  cost_code_id INTEGER NOT NULL REFERENCES cost_codes(id),
  est_value REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS purchase_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  pr_id INTEGER NOT NULL REFERENCES purchase_requests(id),
  project_id INTEGER NOT NULL REFERENCES projects(id),
  vendor_id INTEGER NOT NULL REFERENCES vendors(id),
  status TEXT NOT NULL DEFAULT 'sent',
  payment_terms TEXT,
  delivery_terms TEXT,
  notes TEXT,
  subtotal REAL NOT NULL DEFAULT 0,
  vat_rate REAL NOT NULL DEFAULT 15,
  vat_amount REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS po_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  item_name TEXT NOT NULL,
  unit TEXT,
  qty REAL NOT NULL DEFAULT 0,
  unit_price REAL NOT NULL DEFAULT 0,
  line_total REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  details TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

function scryptHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const check = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(check, 'hex'));
}

// ---- البذر الأولي (مرة واحدة) ----
function seed() {
  const userCount = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (userCount === 0) {
    db.prepare(`INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)`)
      .run('admin', scryptHash('admin123'), 'مدير النظام', 'admin');
  }
  const projCount = db.prepare('SELECT COUNT(*) c FROM projects').get().c;
  if (projCount === 0) {
    const ins = db.prepare('INSERT INTO projects (code, name) VALUES (?,?)');
    ins.run('109', 'مشروع دايموند');
    ins.run('28', 'مشروع رواق');
    ins.run('K1', 'مشروع فيلا كحيل');
    ins.run('B1', 'مشروع باحاذق');
  }
  const defaults = {
    company_name: 'شركة القصواء للتطوير العقاري',
    vat_rate: '15',
    petty_limit: '0',
    quotes_limit: '0',
    max_limit: '0',
    session_secret: crypto.randomBytes(32).toString('hex'),
    erp_server: '', erp_port: '1433', erp_database: '', erp_user: '', erp_password: '', erp_encrypt: '0',
    erp_items_table: '', erp_items_code_col: '', erp_items_name_col: '', erp_items_unit_col: '',
    erp_stock_table: '', erp_stock_item_col: '', erp_stock_qty_col: '', erp_stock_wh_col: ''
  };
  const insSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?,?)');
  for (const [k, v] of Object.entries(defaults)) insSetting.run(k, v);

  const ccCount = db.prepare('SELECT COUNT(*) c FROM cost_codes').get().c;
  if (ccCount === 0) {
    // عينة مصغرة قابلة للتعديل والحذف — تُستبدل بدليل الشركة عند استلامه
    const ins = db.prepare('INSERT INTO cost_codes (parent_id, code, name, level) VALUES (?,?,?,?)');
    const l1 = ins.run(null, '01', 'الأعمال الإنشائية', 1).lastInsertRowid;
    const l2 = ins.run(l1, '01', 'أعمال الخرسانة', 2).lastInsertRowid;
    const l3 = ins.run(l2, '01', 'خرسانة جاهزة', 3).lastInsertRowid;
    ins.run(l3, '01', 'خرسانة مقاومة 350', 4);
    ins.run(l2, '02', 'حديد التسليح', 3);
    const f1 = ins.run(null, '02', 'أعمال التشطيبات', 1).lastInsertRowid;
    ins.run(f1, '01', 'أعمال البلاط والرخام', 2);
    ins.run(f1, '02', 'أعمال الدهانات', 2);
  }
}
seed();

function getSetting(key) {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? r.value : null;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value ?? ''));
}
function audit(userId, action, entity, entityId, details) {
  db.prepare('INSERT INTO audit_log (user_id, action, entity, entity_id, details) VALUES (?,?,?,?,?)')
    .run(userId || null, action, entity, entityId || null, details || null);
}

module.exports = { db, scryptHash, verifyPassword, getSetting, setSetting, audit };
