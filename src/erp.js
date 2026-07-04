// موصّل قاعدة بيانات النظام المحاسبي (MS SQL) — اتصال متحكم به بالكامل من شاشة الإعدادات
const sql = require('mssql');
const { getSetting } = require('./db');

// أسماء الجداول والأعمدة تأتي من الإعدادات — نقيّدها بأحرف آمنة فقط لمنع حقن SQL
function safeIdent(name) {
  const clean = String(name || '').trim();
  if (!/^[\w.؀-ۿ\[\]$ -]+$/.test(clean) || !clean) throw new Error(`اسم غير صالح: ${name}`);
  return clean;
}

function erpConfigured() {
  return !!(getSetting('erp_server') && getSetting('erp_database') && getSetting('erp_items_table'));
}

function buildConfig() {
  return {
    server: getSetting('erp_server'),
    port: parseInt(getSetting('erp_port') || '1433', 10),
    database: getSetting('erp_database'),
    user: getSetting('erp_user'),
    password: getSetting('erp_password'),
    options: {
      encrypt: getSetting('erp_encrypt') === '1',
      trustServerCertificate: true
    },
    connectionTimeout: 10000,
    requestTimeout: 15000
  };
}

async function withConnection(fn) {
  const pool = new sql.ConnectionPool(buildConfig());
  try {
    await pool.connect();
    return await fn(pool);
  } finally {
    await pool.close().catch(() => {});
  }
}

async function testConnection() {
  return withConnection(async pool => {
    const r = await pool.request().query('SELECT @@VERSION AS v');
    return r.recordset[0].v;
  });
}

// البحث في كروت الأصناف حسب الجدول والأعمدة المعرفة في الإعدادات
async function searchItems(q) {
  if (!erpConfigured()) return [];
  const table = safeIdent(getSetting('erp_items_table'));
  const codeCol = safeIdent(getSetting('erp_items_code_col') || 'code');
  const nameCol = safeIdent(getSetting('erp_items_name_col') || 'name');
  const unitColRaw = getSetting('erp_items_unit_col');
  const unitSel = unitColRaw ? `, ${safeIdent(unitColRaw)} AS unit` : `, '' AS unit`;
  return withConnection(async pool => {
    const r = await pool.request()
      .input('q', sql.NVarChar, `%${q}%`)
      .query(`SELECT TOP 30 ${codeCol} AS code, ${nameCol} AS name ${unitSel}
              FROM ${table}
              WHERE ${codeCol} LIKE @q OR ${nameCol} LIKE @q
              ORDER BY ${nameCol}`);
    return r.recordset;
  });
}

// رصيد صنف من جدول/استعلام الأرصدة إن عُرِّف في الإعدادات
async function getStock(itemCode) {
  const table = getSetting('erp_stock_table');
  if (!table) return null;
  const t = safeIdent(table);
  const itemCol = safeIdent(getSetting('erp_stock_item_col') || 'item_code');
  const qtyCol = safeIdent(getSetting('erp_stock_qty_col') || 'qty');
  const whColRaw = getSetting('erp_stock_wh_col');
  const whSel = whColRaw ? `${safeIdent(whColRaw)} AS warehouse,` : `'' AS warehouse,`;
  return withConnection(async pool => {
    const r = await pool.request()
      .input('c', sql.NVarChar, itemCode)
      .query(`SELECT ${whSel} SUM(${qtyCol}) AS qty FROM ${t} WHERE ${itemCol} = @c GROUP BY ${whColRaw ? safeIdent(whColRaw) : "''"}`);
    return r.recordset;
  });
}

module.exports = { erpConfigured, testConnection, searchItems, getStock };
