// Settings: the app (install, this device, signed-in devices), the AI (model, effort, daily limits, costs), news and
// city, the daily schedule, connections, Hermes tasks, and downloading your data.
import { api, canInstall, esc, fmtDate, install, isTelegram, num, toast } from '../app.js';
import { columns, showTick } from '../charts.js';
import { T } from '../i18n.js';

const usd = (n) => (n === null || n === undefined ? T('off') : `$${Number(n).toFixed(2)}`);

function appCard(d) {
  const devices = d.sessions
    .map((s) => `<li><span class="grow small">${esc(s.device || '?')}<br><span class="muted">${esc(T('lastSeen', { d: fmtDate(s.lastSeen, { day: 'numeric', month: 'short' }) }))}</span></span><button class="btn ghost" type="button" data-signout="${esc(s.id)}">${esc(T('signOut'))}</button></li>`)
    .join('');
  return `<section class="card"><h2>📱 ${esc(T('theApp'))}</h2>
    ${canInstall() ? `<button class="btn" type="button" id="install">${esc(T('install'))}</button>` : `<p class="muted small" style="margin:0">${esc(T('installHint'))}</p>`}
    ${d.appChatCopies === null ? '' : `<label class="check-row" style="margin-top:12px"><input type="checkbox" id="app-copies" ${d.appChatCopies ? 'checked' : ''}> ${esc(T('appChatCopies'))}</label>`}
    ${devices ? `<p class="small muted" style="margin:12px 0 0">${esc(T('devices'))}</p><ul class="list">${devices}</ul>` : ''}
    ${isTelegram() ? '' : `<button class="btn ghost" type="button" id="logout" style="margin-top:10px">${esc(T('signOutHere'))}</button>`}</section>`;
}

function aiCard(d) {
  const models = d.models.map((m) => `<option value="${esc(m.id)}" ${m.id === d.model ? 'selected' : ''} ${m.available ? '' : 'disabled'}>${esc(m.label)} · ${esc(m.note)}</option>`).join('');
  const efforts = d.efforts.map((e) => `<button type="button" data-effort="${e}" aria-pressed="${e === d.effort}">${esc(T(`effort_${e}`))}</button>`).join('');
  const limits = d.limits
    .map(
      (l) => `<li style="flex-wrap:wrap"><span class="grow"><strong>${esc(T(`scope_${l.scope}`))}</strong><br><span class="muted small">${esc(T('spentToday', { n: `$${l.spent.toFixed(2)}` }))}</span></span>
      <form class="row" data-limit="${l.scope}" style="gap:6px">
        <label class="field" style="min-width:86px;margin:0">${esc(T('warnAt'))}<input name="warnUsd" inputmode="decimal" value="${l.warnUsd ?? ''}" placeholder="${esc(T('off'))}"></label>
        <label class="field" style="min-width:86px;margin:0">${esc(T('capAt'))}<input name="capUsd" inputmode="decimal" value="${l.capUsd ?? ''}" placeholder="${esc(T('off'))}"></label>
        <button class="btn ghost" type="submit">${esc(T('save'))}</button></form></li>`,
    )
    .join('');
  return `<section class="card"><h2>🤖 ${esc(T('ai'))}</h2>
    <label class="field">${esc(T('model'))}<select id="model">${models}</select></label>
    <p class="small muted" style="margin:0 0 4px">${esc(T('effort'))}</p><div class="pill-row" style="margin-bottom:12px">${efforts}</div>
    <p class="small muted" style="margin:0">${esc(T('limitsHint'))}</p><ul class="list">${limits}</ul></section>`;
}

function costCard(d) {
  const total = d.usage.days.reduce((n, x) => n + x.cost, 0);
  const kinds = d.usage.byKind.map((k) => `<li><span class="grow">${esc(k.kind)}</span><span class="time">${num(k.count)}×</span><span class="time">$${k.cost.toFixed(2)}</span></li>`).join('');
  const r = d.usage.routes;
  return `<section class="card"><h2>💸 ${esc(T('costs30'))}</h2><div class="value">$${total.toFixed(2)} <small>${esc(T('last30'))}</small></div>
    <div id="cost-chart" style="margin-top:8px"></div>${kinds ? `<ul class="list small">${kinds}</ul>` : ''}
    ${r ? `<p class="small muted" style="margin:8px 0 0">${esc(T('geminiRoutes', { v: `$${r.vertex.toFixed(2)}`, k: `$${r.key.toFixed(2)}` }))}</p>` : ''}
    ${d.usage.bill ? `<button class="btn ghost" type="button" id="bill" style="margin-top:10px">🧾 ${esc(T('cloudBill'))}</button><pre class="status" id="bill-out"></pre>` : ''}
    <p class="small muted" style="margin:8px 0 0">${esc(T('costsEstimate'))}</p></section>`;
}

function newsCard(d) {
  return `<section class="card"><h2>📰 ${esc(T('newsCity'))}</h2>
    <ul class="list">${d.topics.map((x, i) => `<li><span class="grow">${esc(x)}</span><button class="icon-del" type="button" data-deltopic="${i}" aria-label="${esc(T('delete'))}">✕</button></li>`).join('')}</ul>
    <form class="inline" id="addtopic"><input name="topic" maxlength="80" placeholder="${esc(T('addTopic'))}" aria-label="${esc(T('addTopic'))}"><button class="btn ghost" type="submit">＋</button></form>
    <form class="inline" id="city"><input name="name" maxlength="80" value="${esc(d.city ?? '')}" placeholder="${esc(T('cityHint'))}" aria-label="${esc(T('city'))}"><button class="btn ghost" type="submit">${esc(T('save'))}</button></form></section>`;
}

function scheduleCard(d) {
  const s = d.schedule;
  const rows = [
    ['briefing', s.briefing],
    ['weatherTime', s.weather],
    ['japaneseTime', s.japanese],
    ['moneyTime', s.money],
    ['quizTimeLabel', d.quizTime],
  ].filter(([, v]) => v);
  return `<section class="card"><h2>🕗 ${esc(T('schedule'))}</h2><ul class="list">${rows.map(([k, v]) => `<li><span class="grow">${esc(T(k))}</span><span class="time">${esc(v)}</span></li>`).join('')}</ul></section>`;
}

/** Birth date and passwords that open locked bank statements. Values never come back from the server, only hints. */
function pdfCard(d) {
  const p = d.pdf;
  const saved = p.passwords.map((x) => `<li><span class="grow">${esc(x.label)} <span class="muted small">${esc(x.hint)}</span></span><button class="icon-del" type="button" data-delpass="${esc(x.label)}" aria-label="${esc(T('delete'))}">🗑</button></li>`).join('');
  return `<section class="card"><h2>🔒 ${esc(T('pdfPasswords'))}</h2>
    <p class="muted small" style="margin:0 0 10px">${esc(T('pdfPasswordsHint'))}</p>
    ${p.available ? '' : `<p class="small" style="margin:0 0 10px">! ${esc(T('pdfNoQpdf'))}</p>`}
    <p class="small" style="margin:0">${esc(T('birthDate'))}: ${p.birthDate ? `<span style="color:var(--good-text)">✓ ${esc(T('savedWord'))}</span> <button class="chip" type="button" id="pdf-forget">✕ ${esc(T('forget'))}</button>` : `<span class="muted">${esc(T('notSaved'))}</span>`}</p>
    <form class="inline" id="pdf-birth"><input type="date" name="birthDate" required aria-label="${esc(T('birthDate'))}"><button class="btn ghost" type="submit">${esc(T('save'))}</button></form>
    ${saved ? `<ul class="list">${saved}</ul>` : ''}
    <form class="inline" id="pdf-add" autocomplete="off"><input name="label" placeholder="${esc(T('pdfBank'))}" aria-label="${esc(T('pdfBank'))}" maxlength="40">
      <input name="value" type="password" placeholder="${esc(T('password'))}" aria-label="${esc(T('password'))}" required maxlength="100" autocomplete="new-password">
      <button class="btn ghost" type="submit">＋</button></form>
    ${p.learned.length ? `<p class="small muted" style="margin:12px 0 4px">${esc(T('pdfLearned'))}</p><ul class="list">${p.learned.map((l) => `<li><span class="grow small"><strong>${esc(l.sender)}…</strong> → ${esc(l.label)}</span></li>`).join('')}</ul>` : ''}</section>`;
}

function moreCard(d) {
  return `<section class="card"><h2>🔌 ${esc(T('connections'))}</h2><button class="btn ghost" type="button" id="status">${esc(T('checkStatus'))}</button><pre class="status" id="status-out"></pre>
    ${d.hermes.length ? `<p class="small muted" style="margin:12px 0 0">${esc(T('hermesRunning'))}</p><ul class="list">${d.hermes.map((h) => `<li><span class="grow">${h.deep ? '🔬 ' : ''}${esc(h.task)}</span><span class="time">${esc(fmtDate(h.started, { day: 'numeric', month: 'short' }))}</span></li>`).join('')}</ul>` : ''}
    ${d.export ? `<p class="small muted" style="margin:12px 0 6px">${esc(T('exportHint'))}</p><button class="btn ghost" type="button" id="export">⬇️ ${esc(T('export'))}</button>` : ''}</section>`;
}

export async function render(el) {
  const d = await api('/settings');
  el.innerHTML = `<h1>${esc(T('settings'))}</h1>${appCard(d)}${aiCard(d)}${costCard(d)}${newsCard(d)}${scheduleCard(d)}${pdfCard(d)}${moreCard(d)}`;
  const again = () => render(el);
  const on = (sel, ev, fn) => el.querySelectorAll(sel).forEach((x) => x.addEventListener(ev, (e) => fn(e, x)));

  const chart = el.querySelector('#cost-chart');
  if (!d.usage.days.some((x) => x.cost > 0)) chart.innerHTML = `<p class="empty">${esc(T('noCosts'))}</p>`;
  else columns(
    chart,
    d.usage.days.map((x, i) => ({ label: fmtDate(`${x.day}T12:00:00Z`, { weekday: 'short', day: 'numeric', month: 'short' }), tick: showTick(i, d.usage.days.length, 7) ? fmtDate(`${x.day}T12:00:00Z`, { day: 'numeric' }) : '', value: x.cost, valueText: `$${x.cost.toFixed(4)}` })),
    { name: T('costs30'), xName: T('date'), height: 120 },
  );

  on('#app-copies', 'change', async (e) => {
    await api('/app-chat-copies', { method: 'PUT', body: { on: e.target.checked } });
    toast(T('saved'));
  });
  const pdf = async (body) => {
    try {
      await api('/pdf-secrets', { method: 'PUT', body });
      toast(T('saved'));
      await again();
    } catch (err) {
      toast(err.message);
    }
  };
  on('#pdf-birth', 'submit', (e) => (e.preventDefault(), pdf({ birthDate: e.target.birthDate.value })));
  on('#pdf-forget', 'click', () => confirm(T('confirmDelete')) && pdf({ birthDate: null }));
  on('#pdf-add', 'submit', (e) => (e.preventDefault(), pdf({ add: { label: e.target.label.value, value: e.target.value.value } })));
  on('[data-delpass]', 'click', (_e, b) => confirm(T('confirmDelete')) && pdf({ remove: b.dataset.delpass }));
  on('#install', 'click', async () => (await install()) && toast(T('installed')));
  on('#logout', 'click', async () => {
    await api('/logout', { method: 'POST' });
    location.reload();
  });
  on('[data-signout]', 'click', async (_e, b) => {
    await api(`/sessions/${b.dataset.signout}`, { method: 'DELETE' });
    await again();
  });
  on('#model', 'change', async (e) => {
    try {
      await api('/model', { method: 'PUT', body: { model: e.target.value } });
      toast(T('saved'));
    } catch (err) {
      toast(err.message);
    }
  });
  on('[data-effort]', 'click', async (_e, b) => {
    await api('/effort', { method: 'PUT', body: { effort: b.dataset.effort } });
    await again();
  });
  on('form[data-limit]', 'submit', async (e, f) => {
    e.preventDefault();
    const val = (v) => (v.trim() === '' ? null : Number(v));
    try {
      await api(`/limits/${f.dataset.limit}`, { method: 'PUT', body: { warnUsd: val(f.warnUsd.value), capUsd: val(f.capUsd.value) } });
      toast(T('saved'));
      await again();
    } catch (err) {
      toast(err.message);
    }
  });
  on('[data-deltopic]', 'click', async (_e, b) => {
    await api(`/topics/${b.dataset.deltopic}`, { method: 'DELETE' });
    await again();
  });
  on('#addtopic', 'submit', async (e) => {
    e.preventDefault();
    await api('/topics', { method: 'POST', body: { topic: e.target.topic.value } });
    await again();
  });
  on('#city', 'submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('/city', { method: 'PUT', body: { name: e.target.name.value } });
      e.target.name.value = r.city;
      toast(T('saved'));
    } catch (err) {
      toast(err.message);
    }
  });
  on('#bill', 'click', async (e) => {
    const out = el.querySelector('#bill-out');
    e.target.disabled = true;
    out.textContent = '…';
    try {
      out.textContent = (await api('/bill')).text;
    } catch (err) {
      out.textContent = err.message;
    }
    e.target.disabled = false;
  });
  on('#status', 'click', async (e) => {
    e.target.disabled = true;
    el.querySelector('#status-out').textContent = '…';
    try {
      el.querySelector('#status-out').textContent = (await api('/status')).text;
    } catch (err) {
      el.querySelector('#status-out').textContent = err.message;
    }
    e.target.disabled = false;
  });
  on('#export', 'click', async () => {
    const blob = await api('/export');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `runa-export-${new Date().toISOString().slice(0, 10)}.zip`;
    a.click();
  });
}
