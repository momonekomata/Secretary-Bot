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

/** What's on each credit card since its last bill payment (this month's view only). */
const short = (day) => dayLabel(day, { day: 'numeric', month: 'short' });
const monthYear = (day) => dayLabel(day, { month: 'short', year: 'numeric' });
const daysUntil = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);

/** A statement's status: paid (good), overdue (critical), due within the reminder days (serious), else when it's due. */
function billStatus(c, today) {
  const b = c.bill;
  const left = daysUntil(today, b.due);
  if (b.paid > 0 && b.remaining > 0) {
    const remaining = '฿' + num(b.remaining, { maximumFractionDigits: 2 });
    return `<span class="status">${esc(T(b.stated ? 'billRemaining' : 'billEstimated', { n: remaining, d: short(b.due) }))}</span>`;
  }
  if (b.paid > 0) return `<span class="status" style="color:var(--good-text)">✓ ${esc(T('billPaid', { n: baht(b.paid) }))}</span>`;
  // What the bank asks for when its statement or bill was read; otherwise what's logged on the card.
  if ((b.stated ? b.stated.total : b.amount) <= 0) return `<span class="muted small">${esc(T('billDue', { d: short(b.due) }))}</span>`;
  if (left < 0) return `<span class="status" style="color:var(--critical)">▲ ${esc(T('billOverdue', { d: short(b.due) }))}</span>`;
  if (left <= (c.info.remindDays ?? 3)) return `<span class="status" style="color:var(--serious)">! ${esc(left === 0 ? T('billToday') : T('billSoon', { n: left, d: short(b.due) }))}</span>`;
  return `<span class="muted small">${esc(T('billDue', { d: short(b.due) }))}</span>`;
}

function cardForm(c) {
  const i = c.info ?? {};
  return `<form class="card-dates" data-card="${esc(c.name)}" hidden style="margin-top:8px">
    <div class="row" style="gap:6px">
      <label class="field" style="margin:0">${esc(T('statementDay'))}<input name="statementDay" type="number" min="1" max="31" required value="${i.statementDay ?? ''}"></label>
      <label class="field" style="margin:0">${esc(T('dueDay'))}<input name="dueDay" type="number" min="1" max="31" required value="${i.dueDay ?? ''}"></label>
      <label class="field" style="margin:0">${esc(T('remindDays'))}<input name="remindDays" type="number" min="0" max="14" value="${i.remindDays ?? 3}"></label>
    </div>
    <div class="row" style="gap:6px;margin-top:6px"><button class="btn" type="submit">${esc(T('save'))}</button>${c.info ? `<button class="btn ghost" type="button" data-forget="${esc(c.name)}">${esc(T('forgetDates'))}</button>` : ''}</div></form>`;
}

/** The entries behind a card's totals (tap the card's name): grouped by statement, newest first. */
function cardEntriesList(c) {
  const label = { statement: () => T('cardOnStatement', { d: short(c.bill.closed) }), next: () => T('cardNextList'), payments: () => T('cardPaymentsList', { d: short(c.bill.closed) }), since: () => T('cardSinceList', { d: short(c.since) }) };
  const groups = (c.entries ?? [])
    .filter((g) => g.key !== 'payments' || g.items.length)
    .map((g) => {
      const total = g.items.reduce((n, x) => n + x.amount, 0);
      const rows = g.items.map(
        (x) => `<li><span class="grow">${esc(x.payee)}<br><span class="muted small">${esc(dayLabel(x.day))} · #${x.id}${x.orig ? ` · ${esc(num(x.orig.amount, { maximumFractionDigits: 2 }))} ${esc(x.orig.currency)}` : ''}${x.note ? ` · ${esc(x.note)}` : ''}</span></span>
          <span class="time">${x.amount < 0 ? '−' : ''}${baht(Math.abs(x.amount))}</span>${x.doc ? `<button class="icon-del" type="button" data-doc="${x.id}" aria-label="${esc(T('viewSlip'))}" title="${esc(T('viewSlip'))}">📎</button>` : ''}</li>`,
      );
      return `<p class="small" style="margin:8px 0 2px"><strong>${esc(label[g.key]())}</strong> <span class="muted">· ${g.items.length} · ${total < 0 ? '−' : ''}${baht(Math.abs(Math.round(total * 100) / 100))}</span></p>
        ${rows.length ? `<ul class="list compact">${rows.join('')}</ul>` : `<p class="small muted" style="margin:0">${esc(T('nothingLogged'))}</p>`}`;
    });
  return `<div class="card-entries" data-entries="${esc(c.name)}" hidden style="flex-basis:100%">${groups.join('')}</div>`;
}

/** A card's name: tap it to show or hide the entries behind its totals. */
const cardName = (c) => `<button class="name-btn" type="button" data-cardlist="${esc(c.name)}" aria-expanded="false"><strong>💳 ${esc(c.name)}</strong> <span class="muted small" aria-hidden="true">▾</span></button>`;

/** What's on each credit card (this month's view only): the latest statement and its due date when the card's days are set. */
function cardsCard(d, today) {
  if (!d.cards.length) return '';
  const rows = d.cards.map((c) => {
    const dates = `<button class="chip" type="button" data-dates="${esc(c.name)}">🗓️ ${esc(c.info ? T('cardDatesShort', { s: c.info.statementDay, d: c.info.dueDay }) : T('setDueDates'))}</button>`;
    if (c.bill) {
      const b = c.bill;
      return `<li style="flex-wrap:wrap"><span class="grow">${cardName(c)}<br>
        <span class="small">${esc(b.stated ? T('statementToStated', { d: short(b.closed), n: baht(b.stated.total), c: b.count }) : T('statementTo', { d: short(b.closed), n: b.count }))}</span> ${billStatus(c, today)}<br>
        <span class="muted small">${esc(T('nextStatement', { n: baht(b.next), c: b.nextCount }))}</span><br>${dates}</span>
        <span class="time">${baht(b.stated ? b.stated.total : b.amount)}</span>${cardEntriesList(c)}${cardForm(c)}</li>`;
    }
    return `<li style="flex-wrap:wrap"><span class="grow">${cardName(c)}<br><span class="muted small">${esc(T('cardSince', { d: short(c.since), n: c.count }))} · ${esc(c.lastPayment ? T('cardLastPaid', { n: baht(c.lastPayment.amount), d: short(c.lastPayment.day) }) : T('cardNoPayment'))}</span><br>${dates}</span><span class="time">${baht(c.spent)}</span>${cardEntriesList(c)}${cardForm(c)}</li>`;
  });
  return `<section class="card"><h2>💳 ${esc(T('onCards'))}</h2><p class="small muted" style="margin:0">${esc(T('onCardsHint'))}</p><ul class="list">${rows.join('')}</ul></section>`;
}

/** One account's form: add (no account) or say what's in it now. */
function accountForm(a) {
  return `<form class="account-form" ${a ? `data-account="${esc(a.name)}"` : ''} hidden style="margin-top:8px">
    <div class="row" style="gap:6px;flex-wrap:wrap">
      ${a ? '' : `<label class="field" style="margin:0">${esc(T('accountName'))}<input name="name" required maxlength="60" placeholder="${esc(T('accountNameHint'))}"></label>`}
      <label class="field" style="margin:0">${esc(T('balanceNow'))}<input name="balance" type="number" step="0.01" required inputmode="decimal" value="${a ? a.balance : ''}"></label>
    </div>
    <div class="row" style="gap:6px;margin-top:6px"><button class="btn" type="submit">${esc(T('save'))}</button>${a ? `<button class="btn ghost" type="button" data-stopaccount="${esc(a.name)}">${esc(T('stopTracking'))}</button>` : ''}</div></form>`;
}

/** Accounts: what's in each, worked out from the last balance given and the transactions logged since. Current month only. */
function accountsCard(d) {
  if (d.back !== 0) return '';
  const total = d.accounts.reduce((n, a) => n + a.balance, 0);
  const rows = d.accounts.map((a) => {
    const told = a.toldAt.slice(0, 10);
    const how = a.moves ? T('accountSince', { n: baht(a.told), d: short(told), m: a.moves }) : T('accountAsOf', { d: short(told) });
    return `<li style="flex-wrap:wrap"><span class="grow"><strong>${esc(a.name)}</strong><br><span class="muted small">${esc(how)}</span><br>
      <button class="chip" type="button" data-editaccount="${esc(a.name)}">✏️ ${esc(T('edit'))}</button></span>
      <span class="time">${a.balance < 0 ? '−' : ''}${baht(Math.abs(a.balance))}</span>${accountForm(a)}</li>`;
  });
  return `<section class="card"><h2>🏦 ${esc(T('accounts'))}${d.accounts.length > 1 ? ` · ${total < 0 ? '−' : ''}${baht(Math.abs(Math.round(total * 100) / 100))}` : ''}</h2>
    ${rows.length ? `<ul class="list">${rows.join('')}</ul>` : `<p class="small muted" style="margin:0">${esc(T('accountsHint'))}</p>`}
    <button class="chip" type="button" id="add-account" style="margin-top:8px">＋ ${esc(T('addAccount'))}</button>${accountForm(null)}</section>`;
}

/** Monthly limits at some shops (e.g. game top-ups), with what's been spent there this month. */
function payeesCard(d) {
  const rows = d.payees.map((p) => {
    const pct = Math.round((p.spent / p.limit) * 100);
    return `<li><span class="grow"><strong>${esc(p.name)}</strong>${p.words.length > 1 ? `<br><span class="muted small">${esc(p.words.join(', '))}</span>` : ''}</span>
      <span class="time" ${p.spent > p.limit ? 'style="color:var(--critical)"' : ''}>${baht(p.spent)} / ${baht(p.limit)} (${pct}%)</span>
      <button class="icon-del" type="button" data-delpayee="${esc(p.name)}" aria-label="${esc(T('delete'))}">🗑</button></li>`;
  });
  return `<section class="card"><h2>🎯 ${esc(T('shopLimits'))}</h2>
    ${rows.length ? `<ul class="list">${rows.join('')}</ul>` : `<p class="small muted" style="margin:0">${esc(T('shopLimitsHint'))}</p>`}
    <form class="inline" id="add-payee"><input name="words" required maxlength="200" placeholder="${esc(T('shopNames'))}" aria-label="${esc(T('shopNames'))}">
      <input name="limit" type="number" min="1" step="1" required inputmode="numeric" placeholder="${esc(T('perMonth'))}" aria-label="${esc(T('perMonth'))}" style="max-width:110px">
      <button class="btn ghost" type="submit">＋</button></form></section>`;
}

/** Subscriptions: the ones the user saved (📌, with their charge day) and the ones found in the log. Current month only. */
function subscriptionsCard(d) {
  if (d.back !== 0) return '';
  const active = d.subscriptions.filter((x) => !x.stopped);
  const stopped = d.subscriptions.filter((x) => x.stopped);
  const perMonth = Math.round(active.reduce((n, x) => n + x.perMonth, 0));
  const row = (x) => {
    const how = x.saved
      ? T(x.cadence === 'monthly' ? 'subSavedMonthly' : 'subSavedYearly', { day: x.saved.day, next: short(x.next), last: x.last ? short(x.last) : '—' })
      : T(x.cadence === 'monthly' ? 'subMonthly' : 'subYearly', { n: x.count, d: short(x.last), next: short(x.next) });
    return `<li><span class="grow">${x.saved ? '📌 ' : ''}${esc(x.payee)}<br><span class="muted small">${esc(how)}</span></span><span class="time">${baht(x.amount)}</span><button class="icon-del" type="button" data-delsub="${esc(x.payee)}" aria-label="${esc(T(x.saved ? 'delete' : 'notSubscription'))}" title="${esc(T(x.saved ? 'delete' : 'notSubscription'))}">${x.saved ? '🗑' : '✕'}</button></li>`;
  };
  return `<section class="card"><h2>🔁 ${esc(T('subscriptions'))}${active.length ? ` · ${esc(T('perMonthShort', { n: baht(perMonth) }))}` : ''}</h2>
    ${active.length ? `<ul class="list">${active.map(row).join('')}</ul>` : `<p class="small muted" style="margin:0">${esc(T('subsHint'))}</p>`}
    ${stopped.length ? `<p class="small muted" style="margin:8px 0 0">${esc(T('subStopped'))}: ${esc(stopped.map((x) => `${x.payee} (${short(x.last)})`).join(', '))}</p>` : ''}
    <button class="chip" type="button" id="add-sub" style="margin-top:8px">＋ ${esc(T('addSub'))}</button>
    <form id="sub-form" hidden style="margin-top:8px"><div class="row" style="gap:6px;flex-wrap:wrap">
      <label class="field" style="margin:0">${esc(T('subName'))}<input name="name" required maxlength="60"></label>
      <label class="field" style="margin:0;max-width:110px">${esc(T('subAmount'))}<input name="amount" type="number" min="1" step="0.01" required inputmode="decimal"></label>
      <label class="field" style="margin:0">${esc(T('subDate'))}<input name="date" type="date" required></label>
      <label class="field" style="margin:0">${esc(T('subHowOften'))}<select name="cadence"><option value="monthly">${esc(T('subEveryMonth'))}</option><option value="yearly">${esc(T('subEveryYear'))}</option></select></label>
    </div><button class="btn" type="submit" style="margin-top:6px">${esc(T('save'))}</button></form></section>`;
}

/** How a finished month went: last month's from the current month, or the one shown. */
function monthCard(d) {
  return `<section class="card"><h2>📊 ${esc(T('monthSummary'))}</h2>
    <button class="btn ghost" type="button" id="month-summary">${esc(T(d.back === 0 ? 'howLastMonth' : 'howThisMonth'))}</button><pre class="status" id="month-out"></pre></section>`;
}

/** One loan's form: add (no loan) or edit. Owed left empty keeps the saved balance. */
function loanForm(l) {
  return `<form class="loan-form" ${l ? `data-loan="${esc(l.name)}"` : ''} hidden style="margin-top:8px">
    ${l ? '' : `<label class="field">${esc(T('loanName'))}<input name="name" required maxlength="60" placeholder="${esc(T('loanNameHint'))}"></label>`}
    <div class="row" style="gap:6px;flex-wrap:wrap">
      <label class="field" style="margin:0">${esc(T('instalment'))}<input name="payment" type="number" min="1" step="0.01" required value="${l?.payment ?? ''}"></label>
      <label class="field" style="margin:0">${esc(T('dueDay'))}<input name="dueDay" type="number" min="1" max="31" required value="${l?.dueDay ?? ''}"></label>
      <label class="field" style="margin:0">${esc(T('owedNow'))}<input name="balance" type="number" min="0" step="0.01" placeholder="${esc(l?.owed !== null && l?.owed !== undefined ? String(l.owed) : T('optional'))}"></label>
      <label class="field" style="margin:0">${esc(T('lastMonth'))}<input name="end" type="month" value="${esc(l?.end ?? '')}"></label>
      <label class="field" style="margin:0">${esc(T('interestRate'))}<input name="rate" type="number" min="0" max="100" step="0.01" inputmode="decimal" placeholder="${esc(T('optional'))}" value="${l?.rate ?? ''}"></label>
      <label class="field" style="margin:0;flex-direction:row;align-items:center;gap:6px"><input name="revolving" type="checkbox" ${l?.revolving ? 'checked' : ''}> ${esc(T('revolving'))}</label>
      <label class="field" style="margin:0">${esc(T('remindDays'))}<input name="remindDays" type="number" min="0" max="14" value="${l?.remindDays ?? 3}"></label>
    </div>
    <div class="row" style="gap:6px;margin-top:6px"><button class="btn" type="submit">${esc(T('save'))}</button>${l ? `<button class="btn ghost" type="button" data-forgetloan="${esc(l.name)}">${esc(T('forgetLoan'))}</button>` : ''}</div></form>`;
}

function loanStatusHtml(l, today) {
  const left = daysUntil(today, l.due);
  if (l.done) return `<span class="status" style="color:var(--good-text)">✓ ${esc(T('loanDone'))}</span>`;
  if (l.paid > 0) return `<span class="status" style="color:var(--good-text)">✓ ${esc(T('billPaid', { n: baht(l.paid) }))}</span>`;
  if (left < 0) return `<span class="status" style="color:var(--critical)">▲ ${esc(T('billOverdue', { d: short(l.due) }))}</span>`;
  if (left <= l.remindDays) return `<span class="status" style="color:var(--serious)">! ${esc(left === 0 ? T('billToday') : T('billSoon', { n: left, d: short(l.due) }))}</span>`;
  return `<span class="muted small">${esc(T('billDue', { d: short(l.due) }))}</span>`;
}

/** Loans: this month's instalment (paid, due soon, overdue) and what's still owed. Current month only. */
function loansCard(d, today) {
  if (d.back !== 0) return '';
  const rows = d.loans.map((l) => {
    const owed = l.owed !== null && !l.done ? T('loanOwed', { n: baht(l.owed) }) : '';
    const left = l.plan ? '' : l.left !== null && !l.done ? (l.leftEstimated ? T('loanLeftAbout', { n: l.left }) : T('loanLeft', { n: l.left })) : '';
    const plan = !l.plan || l.done ? '' : l.plan.months === null
      ? `<br><span class="small" style="color:var(--critical)">▲ ${esc(T('planNever', { n: baht(l.payment), i: baht(l.plan.monthInterest) }))}</span>`
      : `<br><span class="small">${esc(T('planOff', { d: monthYear(l.plan.lastDue), m: l.plan.months, i: baht(Math.round(l.plan.interest)) }))}</span>`;
    return `<li style="flex-wrap:wrap"><span class="grow"><strong>🏛️ ${esc(l.name)}</strong>${l.lender ? ` <span class="muted small">${esc(l.lender)}</span>` : ''}<br>
      ${loanStatusHtml(l, today)}${owed || left || l.rate !== null ? `<br><span class="muted small">${esc([owed, l.rate !== null && !l.done ? T('ratePerYear', { n: l.rate }) : '', left].filter(Boolean).join(' · '))}</span>` : ''}${plan}<br>
      <button class="chip" type="button" data-editloan="${esc(l.name)}">✏️ ${esc(T('edit'))}</button></span>
      <span class="time">${baht(l.payment)}</span>${loanForm(l)}</li>`;
  });
  return `<section class="card"><h2>🏛️ ${esc(T('loans'))}</h2>
    ${rows.length ? `<ul class="list">${rows.join('')}</ul>` : `<p class="small muted" style="margin:0">${esc(T('loansHint'))}</p>`}
    <button class="chip" type="button" id="add-loan" style="margin-top:8px">＋ ${esc(T('addLoan'))}</button>${loanForm(null)}</section>`;
}

function filterName(d, filter) {
  if (filter.startsWith('m:')) return d.methods.find((m) => m.key === filter.slice(2))?.label ?? d.unsetLabel;
  return d.allCategories.find((c) => c.key === filter)?.label ?? filter;
}

/** Shows a kept slip (a photo) or statement (a PDF) over the screen; a tap outside closes it. */
function showDoc(blob) {
  const url = URL.createObjectURL(blob);
  const v = document.createElement('div');
  v.className = 'viewer';
  v.innerHTML =
    blob.type === 'application/pdf'
      ? `<div class="doc-frame"><iframe title="${esc(T('viewSlip'))}" src="${esc(url)}"></iframe><p><a class="btn" href="${esc(url)}" target="_blank" rel="noopener">${esc(T('openFile'))}</a> <button class="btn" type="button" data-close>${esc(T('close'))}</button></p></div>`
      : `<img alt="${esc(T('viewSlip'))}" src="${esc(url)}">`;
  const close = () => (v.remove(), URL.revokeObjectURL(url));
  v.addEventListener('click', (e) => (e.target === v || e.target.tagName === 'IMG' || e.target.dataset.close !== undefined) && close());
  document.body.append(v);
}

function txnList(d, filter) {
  const options = (sel) => d.allCategories.map((c) => `<option value="${esc(c.key)}" ${c.key === sel ? 'selected' : ''}>${esc(c.label)}</option>`).join('');
  // How it was paid: only for spending. "Not set" shows until it's picked.
  const methods = (x) =>
    `<select data-method="${x.id}" aria-label="${esc(T('paidWith'))}">${x.method ? '' : `<option value="" selected disabled>${esc(d.unsetLabel)}</option>`}${d.allMethods.map((m) => `<option value="${esc(m.key)}" ${m.key === x.method ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</select>`;
  const rows = d.txns.map(
    (x) => `<li class="txn" data-row="${x.id}"><span class="grow"><strong>${esc(x.payee || x.label)}</strong><br>
      <span class="muted small">${esc(dayLabel(x.day))} · </span><select data-cat="${x.id}" aria-label="${esc(T('category'))}">${options(x.category)}</select>
      ${x.flow === 'out' && !x.currency ? ` ${methods(x)}${x.method === 'card' && x.card ? ` <span class="muted small">${esc(x.card)}</span>` : ''}` : ''}
      ${x.category === 'card_payment' && x.card ? `<br><span class="muted small">${esc(T('paysOff', { c: x.card }))}</span>` : ''}
      ${x.category === 'loan' && d.loanNames.length ? `<br><select data-loanof="${x.id}" aria-label="${esc(T('whichLoan'))}">${x.loan ? '' : `<option value="" selected disabled>${esc(T('whichLoan'))}</option>`}${d.loanNames.map((n) => `<option ${x.loan && n.toLowerCase() === x.loan.toLowerCase() ? 'selected' : ''}>${esc(n)}</option>`).join('')}${x.loan && !d.loanNames.some((n) => n.toLowerCase() === x.loan.toLowerCase()) ? `<option selected>${esc(x.loan)}</option>` : ''}</select>` : x.category === 'loan' && x.loan ? `<br><span class="muted small">→ ${esc(x.loan)}</span>` : ''}${x.interest ? ` <span class="muted small">${esc(T('interestPart', { n: baht(x.interest) }))}</span>` : ''}${x.note ? `<br><span class="muted small">${esc(x.note)}</span>` : ''}</span>
      <span class="time" style="color:${x.flow === 'in' ? 'var(--good-text)' : 'var(--ink)'}">${x.flow === 'in' ? '+' : ''}${esc(amount(x))}</span>
      ${x.doc ? `<button class="icon-del" type="button" data-doc="${x.id}" aria-label="${esc(T('viewSlip'))}" title="${esc(T('viewSlip'))}">📎</button>` : ''}
      <button class="icon-del" type="button" data-del="${x.id}" aria-label="${esc(T('delete'))}">🗑</button></li>`,
  );
  return `<section class="card"><h2>🧾 ${esc(T('transactions'))}${filter ? ` · ${esc(filterName(d, filter))} <button class="chip" type="button" id="clear-filter">✕ ${esc(T('all'))}</button>` : ''}</h2>
    ${rows.length ? `<ul class="list">${rows.join('')}</ul>` : `<p class="empty">${esc(T('noMoney'))}</p>`}</section>`;
}

export async function render(el, ctx, back = 0, filter = '') {
  const q = !filter ? '' : filter.startsWith('m:') ? `&method=${encodeURIComponent(filter.slice(2))}` : `&category=${encodeURIComponent(filter)}`;
  const d = await api(`/money?back=${back}${q}`);
  el.innerHTML = `<h1>${esc(T('money'))}</h1>
    <div class="daynav"><button class="icon-btn" type="button" id="prev" aria-label="${esc(T('prevMonth'))}">‹</button><strong>${esc(d.label)}</strong>
      <button class="icon-btn" type="button" id="next" aria-label="${esc(T('nextMonth'))}" ${back === 0 ? 'disabled' : ''}>›</button></div>
    ${summaryCard(d)}
    ${cardsCard(d, d.today)}
    ${accountsCard(d)}
    ${loansCard(d, d.today)}
    <section class="card"><h2>📊 ${esc(T('byDay'))}</h2><div id="daily"></div></section>
    <section class="card"><h2>🏷️ ${esc(T('byCategory'))}</h2>${d.categories.some((c) => c.spent > 0) ? '<div id="cats"></div>' : `<p class="empty">${esc(T('noMoney'))}</p>`}</section>
    ${d.methods.some((m) => m.spent > 0) ? `<section class="card"><h2>💳 ${esc(T('byMethod'))}</h2><div id="methods"></div></section>` : ''}
    ${d.categories.some((c) => c.budget) ? `<section class="card"><h2>🎯 ${esc(T('categoryBudgets'))}</h2><div id="budgets"></div></section>` : ''}
    ${payeesCard(d)}
    ${subscriptionsCard(d)}
    ${monthCard(d)}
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
  // How it was paid: ranked bars on one scale, the card row naming each card when there are several. Tap to filter.
  const methodsEl = el.querySelector('#methods');
  if (methodsEl) {
    meterList(
      methodsEl,
      d.methods
        .filter((m) => m.spent > 0)
        .map((m) => ({ key: `m:${m.key}`, label: m.cards.length > 1 ? `${m.label} · ${m.cards.map((c) => `${c.name} ${baht(c.spent)}`).join(', ')}` : m.cards.length ? `${m.label} · ${m.cards[0].name}` : m.label, value: m.spent, valueText: baht(m.spent) })),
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
  const accountForms = [...el.querySelectorAll('form.account-form')];
  el.querySelectorAll('[data-editaccount]').forEach((b) =>
    b.addEventListener('click', () => {
      const f = accountForms.find((x) => x.dataset.account === b.dataset.editaccount);
      f.hidden = !f.hidden;
      if (!f.hidden) f.balance.select();
    }),
  );
  el.querySelector('#add-account')?.addEventListener('click', () => {
    const f = accountForms.find((x) => !x.dataset.account);
    f.hidden = !f.hidden;
    if (!f.hidden) f.name.focus();
  });
  accountForms.forEach((f) =>
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const r = await api('/accounts', { method: 'PUT', body: { name: f.dataset.account ?? f.name.value, balance: f.balance.value } });
        toast(r.note || T('saved'));
        await render(el, ctx, back, filter);
      } catch (err) {
        toast(err.message);
      }
    }),
  );
  el.querySelectorAll('[data-stopaccount]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(T('confirmStopTracking'))) return;
      await api('/accounts', { method: 'PUT', body: { name: b.dataset.stopaccount, balance: null } });
      toast(T('saved'));
      await render(el, ctx, back, filter);
    }),
  );
  el.querySelectorAll('[data-delpayee]').forEach((b) =>
    b.addEventListener('click', async () => {
      await api('/payee-limits', { method: 'PUT', body: { name: b.dataset.delpayee, limit: null } });
      toast(T('saved'));
      await render(el, ctx, back, filter);
    }),
  );
  el.querySelector('#add-payee')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const words = e.target.words.value.trim();
    try {
      await api('/payee-limits', { method: 'PUT', body: { name: words.split(',')[0].trim(), words, limit: Number(e.target.limit.value) } });
      toast(T('saved'));
      await render(el, ctx, back, filter);
    } catch (err) {
      toast(err.message);
    }
  });
  el.querySelector('#add-sub')?.addEventListener('click', () => {
    const f = el.querySelector('#sub-form');
    f.hidden = !f.hidden;
  });
  el.querySelector('#sub-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await api('/subscriptions', { method: 'PUT', body: { name: f.name.value.trim(), amount: Number(f.amount.value), date: f.date.value, cadence: f.cadence.value } });
      toast(T('saved'));
      await render(el, ctx, back, filter);
    } catch (err) {
      toast(err.message);
    }
  });
  el.querySelectorAll('[data-delsub]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (b.textContent === '✕' && !confirm(T('confirmNotSubscription'))) return;
      await api('/subscriptions', { method: 'PUT', body: { name: b.dataset.delsub, remove: true } });
      toast(T('saved'));
      await render(el, ctx, back, filter);
    }),
  );
  el.querySelector('#month-summary')?.addEventListener('click', async (e) => {
    const out = el.querySelector('#month-out');
    e.target.disabled = true;
    out.textContent = '…';
    try {
      out.textContent = (await api(`/money/summary?back=${Math.max(1, back)}`)).text;
    } catch (err) {
      out.textContent = err.message;
    }
    e.target.disabled = false;
  });
  const loanForms = [...el.querySelectorAll('form.loan-form')];
  el.querySelectorAll('[data-editloan]').forEach((b) =>
    b.addEventListener('click', () => {
      const f = loanForms.find((x) => x.dataset.loan === b.dataset.editloan);
      f.hidden = !f.hidden;
    }),
  );
  el.querySelector('#add-loan')?.addEventListener('click', () => {
    const f = loanForms.find((x) => !x.dataset.loan);
    f.hidden = !f.hidden;
    if (!f.hidden) f.name.focus();
  });
  loanForms.forEach((f) =>
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const num = (v) => (v === '' ? undefined : Number(v));
      try {
        await api('/loans', { method: 'PUT', body: { name: f.dataset.loan ?? f.name.value, payment: num(f.payment.value), dueDay: num(f.dueDay.value), balance: num(f.balance.value), end: f.end.value, remindDays: num(f.remindDays.value), rate: f.rate.value === '' ? 'off' : f.rate.value, revolving: f.revolving.checked } });
        toast(T('saved'));
        await render(el, ctx, back, filter);
      } catch (err) {
        toast(err.message);
      }
    }),
  );
  el.querySelectorAll('[data-forgetloan]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(T('confirmForgetLoan'))) return;
      await api('/loans', { method: 'PUT', body: { name: b.dataset.forgetloan, payment: null } });
      toast(T('saved'));
      await render(el, ctx, back, filter);
    }),
  );
  el.querySelectorAll('[data-loanof]').forEach((s) =>
    s.addEventListener('change', async () => {
      await api(`/money/${s.dataset.loanof}`, { method: 'PUT', body: { loan: s.value } });
      toast(T('saved'));
      await render(el, ctx, back, filter);
    }),
  );
  el.querySelectorAll('[data-cardlist]').forEach((b) =>
    b.addEventListener('click', () => {
      const list = [...el.querySelectorAll('.card-entries')].find((x) => x.dataset.entries === b.dataset.cardlist);
      list.hidden = !list.hidden;
      b.setAttribute('aria-expanded', String(!list.hidden));
      b.querySelector('[aria-hidden]').textContent = list.hidden ? '▾' : '▴';
    }),
  );
  el.querySelectorAll('[data-dates]').forEach((b) =>
    b.addEventListener('click', () => {
      const f = [...el.querySelectorAll('form.card-dates')].find((x) => x.dataset.card === b.dataset.dates);
      f.hidden = !f.hidden;
      if (!f.hidden) f.statementDay.focus();
    }),
  );
  el.querySelectorAll('form.card-dates').forEach((f) =>
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/cards', { method: 'PUT', body: { name: f.dataset.card, statementDay: Number(f.statementDay.value), dueDay: Number(f.dueDay.value), remindDays: f.remindDays.value === '' ? undefined : Number(f.remindDays.value) } });
        toast(T('saved'));
        await render(el, ctx, back, filter);
      } catch (err) {
        toast(err.message);
      }
    }),
  );
  el.querySelectorAll('[data-forget]').forEach((b) =>
    b.addEventListener('click', async () => {
      await api('/cards', { method: 'PUT', body: { name: b.dataset.forget, statementDay: null } });
      toast(T('saved'));
      await render(el, ctx, back, filter);
    }),
  );
  el.querySelectorAll('[data-method]').forEach((s) =>
    s.addEventListener('change', async () => {
      const body = { method: s.value };
      if (s.value === 'card') {
        const card = prompt(T('whichCard'));
        if (card === null) return void (await render(el, ctx, back, filter));
        if (card.trim()) body.card = card.trim();
      }
      await api(`/money/${s.dataset.method}`, { method: 'PUT', body });
      toast(T('saved'));
      await render(el, ctx, back, filter);
    }),
  );
  el.querySelectorAll('[data-doc]').forEach((b) =>
    b.addEventListener('click', async () => {
      try {
        showDoc(await api(`/money/${b.dataset.doc}/doc`));
      } catch (err) {
        toast(err.message);
      }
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
