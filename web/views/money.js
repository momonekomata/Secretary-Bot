// Money: a budget month at a glance (spent against the budget, by category, by day) and its transactions, which can be
// recategorised or deleted; plus a button to read new receipts and card alerts from Gmail.
import { api, baht, esc, fmtDate, meter, num, toast } from '../app.js';
import { columns, meterList, showTick } from '../charts.js';
import { T } from '../i18n.js';

const dayLabel = (day, opts = { weekday: 'short', day: 'numeric', month: 'short' }) => fmtDate(`${day}T12:00:00Z`, opts);
const amount = (x) => (x.currency ? `${num(x.amount, { maximumFractionDigits: 2 })} ${x.currency}` : baht(x.amount));

function summaryCard(d) {
  let budget = '';
  if (d.budget) {
    const r = d.spent / d.budget;
    const status =
      r > 1
        ? `<span class="status" style="color:var(--critical)">▲ ${esc(T('overBudget'))}</span>`
        : r >= 0.9
          ? `<span class="status" style="color:var(--serious)">! ${esc(T('nearBudget'))}</span>`
          : `<span class="muted small">${esc(T('budgetLeft', { n: baht(d.budget - d.spent) }))}</span>`;
    budget = `${meter(d.spent, d.budget, T('spending'))}${status}`;
  }
  return `<section class="card"><h2>💰 ${esc(d.label)}</h2>
    <div class="value" style="font-size:34px">${baht(d.spent)} <small>${d.budget ? esc(T('ofBudget', { n: baht(d.budget) })) : esc(T('spent'))}</small></div>
    ${budget}
    ${d.income ? `<p class="small" style="margin:8px 0 0">${esc(T('income'))}: <strong>${baht(d.income)}</strong></p>` : ''}
    ${Object.keys(d.foreign).length ? `<p class="muted small" style="margin:4px 0 0">${esc(T('foreign'))}: ${Object.entries(d.foreign).map(([c, n]) => `${num(n, { maximumFractionDigits: 2 })} ${esc(c)}`).join(' · ')}</p>` : ''}</section>`;
}

function txnList(d, filter) {
  const options = (sel) => d.allCategories.map((c) => `<option value="${esc(c.key)}" ${c.key === sel ? 'selected' : ''}>${esc(c.label)}</option>`).join('');
  const rows = d.txns.map(
    (x) => `<li class="txn" data-row="${x.id}"><span class="grow"><strong>${esc(x.payee || x.label)}</strong><br>
      <span class="muted small">${esc(dayLabel(x.day))} · </span><select data-cat="${x.id}" aria-label="${esc(T('category'))}">${options(x.category)}</select>${x.note ? `<br><span class="muted small">${esc(x.note)}</span>` : ''}</span>
      <span class="time" style="color:${x.flow === 'in' ? 'var(--good-text)' : 'var(--ink)'}">${x.flow === 'in' ? '+' : ''}${esc(amount(x))}</span>
      <button class="icon-del" type="button" data-del="${x.id}" aria-label="${esc(T('delete'))}">🗑</button></li>`,
  );
  return `<section class="card"><h2>🧾 ${esc(T('transactions'))}${filter ? ` · ${esc(d.allCategories.find((c) => c.key === filter)?.label ?? filter)} <button class="chip" type="button" id="clear-filter">✕ ${esc(T('all'))}</button>` : ''}</h2>
    ${rows.length ? `<ul class="list">${rows.join('')}</ul>` : `<p class="empty">${esc(T('noMoney'))}</p>`}</section>`;
}

export async function render(el, ctx, back = 0, filter = '') {
  const d = await api(`/money?back=${back}${filter ? `&category=${encodeURIComponent(filter)}` : ''}`);
  el.innerHTML = `<h1>${esc(T('money'))}</h1>
    <div class="daynav"><button class="icon-btn" type="button" id="prev" aria-label="${esc(T('prevMonth'))}">‹</button><strong>${esc(d.label)}</strong>
      <button class="icon-btn" type="button" id="next" aria-label="${esc(T('nextMonth'))}" ${back === 0 ? 'disabled' : ''}>›</button></div>
    ${summaryCard(d)}
    <section class="card"><h2>📊 ${esc(T('byDay'))}</h2><div id="daily"></div></section>
    <section class="card"><h2>🏷️ ${esc(T('byCategory'))}</h2>${d.categories.some((c) => c.spent > 0) ? '<div id="cats"></div>' : `<p class="empty">${esc(T('noMoney'))}</p>`}</section>
    ${d.categories.some((c) => c.budget) ? `<section class="card"><h2>🎯 ${esc(T('categoryBudgets'))}</h2><div id="budgets"></div></section>` : ''}
    ${txnList(d, filter)}
    ${d.scan ? `<section class="card"><h2>📧 ${esc(T('gmail'))}</h2><p class="small muted" style="margin:0 0 10px">${esc(T('scanHint'))}</p><button class="btn ghost" type="button" id="scan">${esc(T('scanNow'))}</button><p class="small" id="scan-out"></p></section>` : ''}`;

  el.querySelector('#prev').addEventListener('click', () => render(el, ctx, back + 1, ''));
  el.querySelector('#next').addEventListener('click', () => render(el, ctx, Math.max(0, back - 1), ''));
  el.querySelector('#clear-filter')?.addEventListener('click', () => render(el, ctx, back, ''));

  const n = d.daily.length;
  columns(
    el.querySelector('#daily'),
    d.daily.map((x, i) => ({ label: dayLabel(x.day), tick: showTick(i, n, 5) ? dayLabel(x.day, { day: 'numeric' }) : '', value: x.spent, valueText: baht(x.spent) })),
    { name: T('spending'), xName: T('date'), height: 130 },
  );
  const cats = el.querySelector('#cats');
  // By category: ranked bars on one shared scale (largest first). Tap a row to filter the transactions.
  if (cats) {
    meterList(
      cats,
      d.categories.filter((c) => c.spent > 0).map((c) => ({ key: c.key, label: c.label, value: c.spent, valueText: baht(c.spent) })),
      { onClick: (r) => render(el, ctx, back, r.key) },
    );
  }
  // Category budgets: each row a meter against its own budget; near and over switch to a status colour + icon + label.
  const budgets = el.querySelector('#budgets');
  if (budgets) {
    meterList(
      budgets,
      d.categories.filter((c) => c.budget).map((c) => ({ key: c.key, label: c.label, value: c.spent, valueText: baht(c.spent), limit: c.budget, limitText: baht(c.budget) })),
      { overText: T('overBudget'), nearText: T('nearBudget'), onClick: (r) => render(el, ctx, back, r.key) },
    );
  }
  el.querySelectorAll('[data-cat]').forEach((s) =>
    s.addEventListener('change', async () => {
      await api(`/money/${s.dataset.cat}`, { method: 'PUT', body: { category: s.value } });
      toast(T('saved'));
      await render(el, ctx, back, filter);
    }),
  );
  el.querySelectorAll('[data-del]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(T('confirmDelete'))) return;
      await api(`/money/${b.dataset.del}`, { method: 'DELETE' });
      toast(T('deleted'));
      await render(el, ctx, back, filter);
    }),
  );
  el.querySelector('#scan')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    el.querySelector('#scan-out').textContent = T('scanning');
    try {
      const r = await api('/money/scan', { method: 'POST' });
      el.querySelector('#scan-out').textContent = r.summary;
      await new Promise((res) => setTimeout(res, 1500));
      await render(el, ctx, back, filter);
    } catch (err) {
      el.querySelector('#scan-out').textContent = err.message;
      e.target.disabled = false;
    }
  });
}
