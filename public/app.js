// إضافة/حذف أسطر البنود في نماذج الطلبات والخطط وأوامر الشراء
document.addEventListener('click', function (e) {
  if (e.target.matches('[data-add-line]')) {
    e.preventDefault();
    const table = document.querySelector(e.target.getAttribute('data-add-line'));
    const tmpl = table.querySelector('tr.line-row');
    const clone = tmpl.cloneNode(true);
    clone.querySelectorAll('input').forEach(i => { i.value = i.type === 'number' ? '' : ''; });
    clone.querySelectorAll('select').forEach(s => { s.selectedIndex = 0; });
    table.querySelector('tbody').appendChild(clone);
    recalc();
  }
  if (e.target.matches('[data-del-line]')) {
    e.preventDefault();
    const row = e.target.closest('tr');
    const tbody = row.parentElement;
    if (tbody.querySelectorAll('tr.line-row').length > 1) row.remove();
    else row.querySelectorAll('input').forEach(i => i.value = '');
    recalc();
  }
});

// حساب الإجماليات
function recalc() {
  // طلبات الشراء والخطط: مجموع القيم التقديرية
  const estInputs = document.querySelectorAll('input[name="est_value"]');
  if (estInputs.length) {
    let t = 0;
    estInputs.forEach(i => t += parseFloat(i.value) || 0);
    const el = document.getElementById('grand-total');
    if (el) el.textContent = t.toLocaleString('en-US', { minimumFractionDigits: 2 });
  }
  // أوامر الشراء: كمية × سعر + ضريبة
  const rows = document.querySelectorAll('tr.line-row');
  let subtotal = 0, hasPO = false;
  rows.forEach(r => {
    const qty = r.querySelector('input[name="qty"]');
    const price = r.querySelector('input[name="unit_price"]');
    if (!qty || !price) return;
    hasPO = true;
    const lt = (parseFloat(qty.value) || 0) * (parseFloat(price.value) || 0);
    const cell = r.querySelector('.line-total');
    if (cell) cell.textContent = lt.toLocaleString('en-US', { minimumFractionDigits: 2 });
    subtotal += lt;
  });
  if (hasPO) {
    const vat = parseFloat(document.getElementById('vat-rate')?.value || '15');
    const vatAmt = subtotal * vat / 100;
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v.toLocaleString('en-US', { minimumFractionDigits: 2 }); };
    set('po-subtotal', subtotal); set('po-vat', vatAmt); set('po-total', subtotal + vatAmt);
  }
}
document.addEventListener('input', function (e) {
  if (e.target.matches('input[name="est_value"], input[name="qty"], input[name="unit_price"]')) recalc();
});
recalc();

// البحث في أصناف النظام المحاسبي (نافذة منبثقة)
let activeRow = null;
document.addEventListener('click', async function (e) {
  if (e.target.matches('[data-item-search]')) {
    e.preventDefault();
    activeRow = e.target.closest('tr');
    document.getElementById('item-modal').classList.add('open');
    document.getElementById('item-q').value = '';
    document.getElementById('item-results').innerHTML = '<tr><td colspan="3" class="muted">اكتب للبحث في كروت الأصناف…</td></tr>';
    document.getElementById('item-q').focus();
  }
  if (e.target.matches('[data-close-modal]') || e.target.classList.contains('modal-bg')) {
    document.querySelectorAll('.modal-bg').forEach(m => m.classList.remove('open'));
  }
  if (e.target.matches('[data-pick-item]')) {
    e.preventDefault();
    const { code, name, unit } = e.target.dataset;
    if (activeRow) {
      activeRow.querySelector('input[name="item_code"]').value = code || '';
      activeRow.querySelector('input[name="item_name"]').value = name || '';
      const u = activeRow.querySelector('input[name="unit"]');
      if (u && unit) u.value = unit;
    }
    document.getElementById('item-modal').classList.remove('open');
  }
});

let searchTimer = null;
document.addEventListener('input', function (e) {
  if (e.target.id !== 'item-q') return;
  clearTimeout(searchTimer);
  const q = e.target.value.trim();
  searchTimer = setTimeout(async () => {
    if (q.length < 2) return;
    const box = document.getElementById('item-results');
    box.innerHTML = '<tr><td colspan="3" class="muted">جارٍ البحث…</td></tr>';
    try {
      const r = await fetch('/api/items?q=' + encodeURIComponent(q));
      const data = await r.json();
      if (!data.ok) { box.innerHTML = `<tr><td colspan="3" class="muted">تعذر البحث: ${data.error}</td></tr>`; return; }
      if (!data.items.length) { box.innerHTML = '<tr><td colspan="3" class="muted">لا نتائج</td></tr>'; return; }
      box.innerHTML = data.items.map(it =>
        `<tr><td>${it.code ?? ''}</td><td>${it.name ?? ''}</td>
         <td><button class="btn sm" data-pick-item data-code="${it.code ?? ''}" data-name="${(it.name ?? '').replace(/"/g, '&quot;')}" data-unit="${it.unit ?? ''}">اختيار</button></td></tr>`).join('');
    } catch (err) {
      box.innerHTML = '<tr><td colspan="3" class="muted">خطأ في الاتصال</td></tr>';
    }
  }, 350);
});
