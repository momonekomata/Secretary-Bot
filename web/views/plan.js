// Plan: reminders (with their 14-day done records), a form for new ones, to-dos, Google Tasks and the week ahead.
import { api, esc, fmtDate, fmtTime, haptic, num, toast } from '../app.js';
import { T } from '../i18n.js';

/** 14 squares, one per day, filled when done (one hue on its own track); the count is the text alternative. */
function strip(record) {
  if (!record) return '';
  const n = record.filter((r) => r.done).length;
  return `<div class="strip" role="img" aria-label="${esc(T('doneOf14', { n }))}">${record.map((r) => `<i class="${r.done ? 'on' : ''}" title="${esc(r.day)}"></i>`).join('')}</div>
    <span class="muted small">${esc(T('doneOf14', { n }))}</span>`;
}

const repeatLabel = (r) => (r ? T(`rep_${r}`) : T('rep_none'));

function reminderItem(r) {
  const how = [repeatLabel(r.repeat), r.untilDone ? T('untilDoneInfo', { m: r.everyMin, t: r.stopAt }) : ''].filter(Boolean).join(' · ');
  const action = r.untilDone
    ? r.doneToday
      ? `<span class="done-mark">${esc(T('doneToday'))}</span>`
      : `<button class="check" type="button" data-done="${r.id}">${esc(T('done'))}</button>`
    : '';
  return `<li data-row="${r.id}" style="flex-wrap:wrap">
    <span class="grow"><strong>${esc(r.text)}</strong><br><span class="muted small">${esc(T('nextAt', { t: `${fmtDate(r.dueAt, { day: 'numeric', month: 'short' })} ${fmtTime(r.dueAt)}` }))} · ${esc(how)}</span>
      ${strip(r.record)}</span>
    ${action}<button class="icon-del" type="button" data-del="${r.id}" aria-label="${esc(T('delete'))}">🗑</button></li>`;
}

function newReminderForm(day) {
  return `<details class="card" id="new-rem"><summary><strong>＋ ${esc(T('newReminder'))}</strong></summary>
    <form id="rem-form" style="margin-top:12px">
      <label class="field">${esc(T('what'))}<input name="text" required maxlength="1000" placeholder="${esc(T('whatHint'))}"></label>
      <div class="row">
        <label class="field">${esc(T('when'))}<input name="at" type="datetime-local" required min="${esc(day)}T00:00"></label>
        <label class="field">${esc(T('repeat'))}<select name="repeat">${['none', 'daily', 'weekdays', 'weekly', 'monthly'].map((r) => `<option value="${r}">${esc(T(`rep_${r}`))}</option>`).join('')}</select></label>
      </div>
      <label class="check-row"><input type="checkbox" name="untilDone"> ${esc(T('untilDoneLabel'))}</label>
      <div class="row" id="nag" hidden>
        <label class="field">${esc(T('everyMin'))}<input name="everyMin" type="number" min="15" max="360" step="15" value="60"></label>
        <label class="field">${esc(T('stopAt'))}<input name="stopAt" type="time" value="21:00"></label>
      </div>
      <button class="btn" type="submit">${esc(T('add'))}</button>
    </form></details>`;
}

function listCard(title, items, kind, addable) {
  const rows = (items ?? []).map(
    (x) => `<li data-row="${esc(x.id)}"><button class="check round" type="button" data-${kind}="${esc(x.id)}" aria-label="${esc(T('done'))}">✓</button><span class="grow">${esc(x.title)}</span>${x.due ? `<span class="time">${esc(fmtDate(x.due, { day: 'numeric', month: 'short' }))}</span>` : ''}</li>`,
  );
  return `<section class="card"><h2>${title}</h2>${rows.length ? `<ul class="list">${rows.join('')}</ul>` : `<p class="empty">${esc(T('nothingHere'))}</p>`}
    ${addable ? `<form class="inline" data-add="${kind}"><input name="title" maxlength="300" placeholder="${esc(T('addItem'))}" aria-label="${esc(T('addItem'))}"><button class="btn ghost" type="submit">＋</button></form>` : ''}</section>`;
}

function weekCard(events) {
  if (events === null) return '';
  const byDay = new Map();
  for (const e of events) {
    const key = fmtDate(e.start.length === 10 ? `${e.start}T12:00:00Z` : e.start, { weekday: 'short', day: 'numeric', month: 'short' });
    byDay.set(key, [...(byDay.get(key) ?? []), e]);
  }
  const body = [...byDay]
    .map(([day, es]) => `<p class="small muted" style="margin:10px 0 2px">${esc(day)}</p><ul class="list">${es.map((e) => `<li><span class="time">${e.start.length === 10 ? esc(T('allDay')) : esc(fmtTime(e.start))}</span><span class="grow">${esc(e.summary)}</span></li>`).join('')}</ul>`)
    .join('');
  return `<section class="card"><h2>📅 ${esc(T('thisWeek'))}</h2>${body || `<p class="empty">${esc(T('noEvents'))}</p>`}</section>`;
}

export async function render(el) {
  const d = await api('/plan');
  el.innerHTML = `<h1>${esc(T('plan'))}</h1>
    ${newReminderForm(d.day)}
    <section class="card"><h2>⏰ ${esc(T('reminders'))} (${num(d.reminders.length)})</h2>
      ${d.reminders.length ? `<ul class="list">${d.reminders.map(reminderItem).join('')}</ul>` : `<p class="empty">${esc(T('noRemindersAtAll'))}</p>`}</section>
    ${d.ended.length ? `<details class="card"><summary><strong>${esc(T('endedRecords'))}</strong></summary><ul class="list" style="margin-top:8px">${d.ended.map((r) => `<li style="flex-wrap:wrap"><span class="grow">${esc(r.text)}${strip(r.record)}</span></li>`).join('')}</ul></details>` : ''}
    ${listCard(`📋 ${esc(T('todos'))}`, d.todos, 'todo', true)}
    ${d.tasks !== null ? listCard(`✅ ${esc(T('googleTasks'))}`, d.tasks, 'task', true) : ''}
    ${weekCard(d.events)}`;

  const form = el.querySelector('#rem-form');
  form.untilDone.addEventListener('change', () => (el.querySelector('#nag').hidden = !form.untilDone.checked));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    try {
      await api('/reminders', {
        method: 'POST',
        body: { text: f.get('text'), at: f.get('at'), repeat: f.get('repeat'), untilDone: form.untilDone.checked, everyMin: Number(f.get('everyMin')), stopAt: f.get('stopAt') },
      });
      toast(T('saved'));
      await render(el);
    } catch (err) {
      toast(err.message);
    }
  });
  el.querySelectorAll('[data-done]').forEach((b) =>
    b.addEventListener('click', async () => {
      b.disabled = true;
      await api(`/reminders/${b.dataset.done}/done`, { method: 'POST' });
      haptic('success');
      toast(T('marked'));
      await render(el);
    }),
  );
  el.querySelectorAll('[data-del]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(T('confirmDelete'))) return;
      await api(`/reminders/${b.dataset.del}`, { method: 'DELETE' });
      b.closest('li').remove();
      toast(T('deleted'));
    }),
  );
  for (const kind of ['todo', 'task']) {
    el.querySelectorAll(`[data-${kind}]`).forEach((b) =>
      b.addEventListener('click', async () => {
        b.disabled = true;
        await api(`/${kind}s/${encodeURIComponent(b.dataset[kind])}/done`, { method: 'POST' });
        b.closest('li').remove();
        haptic('success');
      }),
    );
    el.querySelector(`[data-add="${kind}"]`)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = e.target.title.value.trim();
      if (!title) return;
      await api(`/${kind}s`, { method: 'POST', body: { title } });
      await render(el);
    });
  }
}
