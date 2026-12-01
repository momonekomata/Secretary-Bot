// Health: the food diary by day, fasting, body and weight, watch data (steps, sleep), and the personal food database.
import { api, esc, fmtDate, fmtTime, meter, num, toast } from '../app.js';
import { columns, line, meterList, showTick, stacked } from '../charts.js';
import { T } from '../i18n.js';
import { bindWater, fmtMl, waterCard } from '../water.js';

const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
const MEAL_ICON = { breakfast: '🍳', lunch: '🍜', dinner: '🍲', snack: '🍪' };
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const dayLabel = (day, opts = { weekday: 'short', day: 'numeric', month: 'short' }) => fmtDate(`${day}T12:00:00Z`, opts);
const hm = (min) => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, '0')}`;

function foodCard(d) {
  const f = d.food;
  const target = d.body.target ?? null;
  const groups = MEALS.map((m) => [m, f.entries.filter((e) => e.meal === m)]).filter(([, es]) => es.length);
  const rows = groups
    .map(
      ([m, es]) =>
        `<p class="small muted" style="margin:10px 0 2px">${MEAL_ICON[m]} ${esc(T(`meal_${m}`))}</p><ul class="list">${es
          .map((e) => `<li data-row="${e.id}"><span class="grow">${esc(e.name)} <span class="muted small">${esc(e.portion)}</span></span><span class="time">${num(e.kcal)} kcal</span><button class="icon-del" type="button" data-del-food="${e.id}" aria-label="${esc(T('delete'))}">🗑</button></li>`)
          .join('')}</ul>`,
    )
    .join('');
  return `<section class="card"><h2>🍽️ ${esc(T('foodDiary'))}</h2>
    <div class="daynav"><button class="icon-btn" type="button" data-day="${addDays(d.day, -1)}" aria-label="${esc(T('prevDay'))}">‹</button>
      <strong>${esc(d.day === d.today ? T('today') : dayLabel(d.day))}</strong>
      <button class="icon-btn" type="button" data-day="${addDays(d.day, 1)}" aria-label="${esc(T('nextDay'))}" ${d.day >= d.today ? 'disabled' : ''}>›</button></div>
    <div class="value">${num(f.kcal)} <small>${target ? esc(T('ofTarget', { n: num(target) })) : 'kcal'}</small></div>
    ${target ? meter(f.kcal, target, T('food')) : ''}
    ${target && f.kcal > target ? `<span class="status" style="color:var(--critical)">▲ ${esc(T('over', { n: num(f.kcal - target) }))}</span>` : ''}
    <p class="muted small" style="margin:4px 0 0">${esc(T('macros', { p: f.protein, c: f.carbs, f: f.fat }))}</p>
    ${rows || `<p class="empty" style="margin-top:10px">${esc(T('nothingEatenDay'))}</p>`}</section>`;
}

/** Water: today's card (quick add) on today's page, the day's drinks (delete), 14 days against the goal, and the sizes. */
function waterSection(w, isToday) {
  const drinks = w.drinks.map((x) => `<li><span class="time">${esc(fmtTime(x.ts))}</span><span class="grow">${esc(x.label ?? '')}</span><span class="time">${esc(fmtMl(x.ml))}</span><button class="icon-del" type="button" data-delwater="${x.id}" aria-label="${esc(T('delete'))}">🗑</button></li>`).join('');
  const sizes = w.presets
    .map((p, i) => `<div class="row preset" data-i="${i}"><input name="icon" value="${esc(p.icon ?? '')}" maxlength="4" aria-label="${esc(T('icon'))}" style="width:52px;flex:none"><input name="label" value="${esc(p.label)}" maxlength="30" aria-label="${esc(T('sizeName'))}" style="flex:2"><input name="ml" type="number" min="1" max="3000" value="${p.ml}" aria-label="ml" style="flex:1;min-width:80px"><button class="icon-del" type="button" data-rmpreset="${i}" aria-label="${esc(T('delete'))}">✕</button></div>`)
    .join('');
  return `${isToday ? waterCard(w) : `<section class="card"><h2>💧 ${esc(T('water'))}</h2><div class="value">${esc(fmtMl(w.ml))} <small>${esc(T('ofGoal', { n: fmtMl(w.goal) }))}</small></div>${meter(Math.min(w.ml, w.goal), w.goal, T('water'), { goal: true })}</section>`}
    <section class="card"><h2>💧 ${esc(T('waterDay'))}</h2>${drinks ? `<ul class="list">${drinks}</ul>` : `<p class="empty">${esc(T('noDrinks'))}</p>`}
      <p class="small muted" style="margin:12px 0 4px">${esc(T('water14'))}</p><div id="water-chart"></div>
      <details id="water-sizes" style="margin-top:10px"><summary class="small"><strong>${esc(T('waterSizes'))}</strong></summary>
        <form id="water-settings" style="margin-top:8px"><label class="field">${esc(T('dailyGoal'))}<input name="goal" type="number" min="500" max="6000" step="50" value="${w.goal}"></label>
          <div id="presets" class="presets">${sizes}</div>
          <div class="row" style="margin-top:8px"><button class="btn ghost" type="button" id="addpreset">＋ ${esc(T('addSize'))}</button><button class="btn" type="submit">${esc(T('save'))}</button></div></form></details></section>`;
}

function bindWaterSection(el, w, redraw) {
  bindWater(el, redraw);
  const n = w.days.length;
  columns(
    el.querySelector('#water-chart'),
    w.days.map((x, i) => ({ label: dayLabel(x.day), tick: showTick(i, n, 3) ? dayLabel(x.day, { day: 'numeric' }) : '', value: x.ml, valueText: fmtMl(x.ml) })),
    { name: T('water'), xName: T('date'), target: w.goal, targetLabel: fmtMl(w.goal), height: 130 },
  );
  el.querySelectorAll('[data-delwater]').forEach((b) =>
    b.addEventListener('click', async () => {
      await api(`/water/${b.dataset.delwater}`, { method: 'DELETE' });
      toast(T('deleted'));
      redraw();
    }),
  );
  const presets = el.querySelector('#presets');
  el.querySelector('#addpreset').addEventListener('click', () => {
    presets.insertAdjacentHTML('beforeend', `<div class="row preset"><input name="icon" value="💧" maxlength="4" style="width:52px;flex:none" aria-label="${esc(T('icon'))}"><input name="label" maxlength="30" placeholder="${esc(T('sizeName'))}" style="flex:2" aria-label="${esc(T('sizeName'))}"><input name="ml" type="number" min="1" max="3000" placeholder="ml" style="flex:1;min-width:80px" aria-label="ml"><button class="icon-del" type="button" data-rmpreset aria-label="${esc(T('delete'))}">✕</button></div>`);
  });
  presets.addEventListener('click', (e) => e.target.closest('[data-rmpreset]')?.closest('.preset').remove());
  el.querySelector('#water-settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    const list = [...presets.querySelectorAll('.preset')]
      .map((r) => ({ icon: r.querySelector('[name=icon]').value, label: r.querySelector('[name=label]').value, ml: Number(r.querySelector('[name=ml]').value) }))
      .filter((p) => p.label.trim() && p.ml > 0);
    try {
      await api('/water/settings', { method: 'PUT', body: { goalMl: Number(e.target.goal.value), presets: list } });
      toast(T('saved'));
      redraw();
    } catch (err) {
      toast(err.message);
    }
  });
}

function bodyCard(d) {
  const b = d.body;
  const stats = b.missing
    ? `<p class="empty">${esc(T('bodyMissing', { m: b.missing.join(', ') }))}</p>`
    : `<div class="stats" style="grid-template-columns:repeat(4,1fr)"><div><b>${num(b.bmi, { maximumFractionDigits: 1 })}</b><span>BMI · ${esc(b.category)}</span></div><div><b>${num(b.bmr)}</b><span>BMR</span></div><div><b>${num(b.tdee)}</b><span>${esc(T('tdee'))}</span></div><div><b>${num(b.target)}</b><span>${esc(T('target'))}</span></div></div>`;
  return `<section class="card"><h2>⚖️ ${esc(T('bodyWeight'))}</h2>${stats}<div id="weight-chart" style="margin-top:12px"></div></section>`;
}

function fastingCard(fs) {
  if (!fs.active) return '';
  const now =
    fs.state === 'fasting'
      ? `<div class="value">${esc(T('fastingFor', { h: num(fs.hours, { maximumFractionDigits: 1 }) }))}</div>${meter(Math.min(fs.hours, fs.goal), fs.goal, T('fasting'), { goal: true })}`
      : fs.state === 'eating'
        ? `<div class="value" style="font-size:19px">${esc(T('eatingSince', { t: fmtTime(fs.since) }))}</div>`
        : `<p class="empty">${esc(T('fastingUnknown'))}</p>`;
  // The stages of a fast: reached ✓, the current one highlighted, the rest with when they start.
  const stages = fs.state === 'fasting'
    ? `<ol class="stages">${fs.stages
        .map((st) => `<li class="${st.current ? 'current' : st.reached ? 'reached' : ''}"><span class="st-icon" aria-hidden="true">${esc(st.icon)}</span><span class="grow"><strong>${esc(st.title)}</strong> <span class="muted small">${esc(T('fromHours', { h: st.hours }))}</span>${st.current ? `<br><span class="small">${esc(st.detail)}</span>` : ''}</span>${st.current ? `<span class="badge">${esc(T('now'))}</span>` : st.reached ? '<span class="done-mark">✓</span>' : ''}</li>`)
        .join('')}</ol><p class="muted small" style="margin:6px 0 0">${esc(fs.stagesNote)}</p>`
    : '';
  return `<section class="card"><h2>⏳ ${esc(T('fasting'))} · ${esc(T('goal', { h: fs.goal }))}</h2>${now}${stages}
    ${fs.streak ? `<p class="small" style="margin:6px 0 0">${esc(T('streak', { n: fs.streak }))}</p>` : ''}
    ${fs.recent.length ? `<p class="small muted" style="margin:12px 0 0">${esc(T('recentFasts'))}</p><div id="fasts"></div>` : ''}</section>`;
}

function watchCard(watch) {
  if (!watch.length) return '';
  return `<section class="card"><h2>⌚ ${esc(T('watch14'))}</h2>
    <p class="small muted" style="margin:0 0 4px">${esc(T('steps'))}</p><div id="steps-chart"></div>
    <p class="small muted" style="margin:14px 0 4px">${esc(T('sleep'))}</p><div id="sleep-chart"></div></section>`;
}

function foodDbCard(count) {
  return `<details class="card" id="fooddb"><summary><strong>🗂️ ${esc(T('foodDb'))}</strong> <span class="muted small">(${num(count)})</span></summary>
    <form class="inline" id="fooddb-search" style="margin-top:10px"><input name="q" placeholder="${esc(T('searchFood'))}" aria-label="${esc(T('searchFood'))}"><button class="btn ghost" type="submit">🔍</button></form>
    <ul class="list" id="fooddb-list" style="margin-top:8px"></ul></details>`;
}

async function loadFoodDb(el, q = '') {
  const { items } = await api(`/fooddb${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  const list = el.querySelector('#fooddb-list');
  list.innerHTML = items.length
    ? items
        .map(
          (f) =>
            `<li><span class="grow">${esc(f.name)}${f.brand ? ` <span class="muted small">${esc(f.brand)}</span>` : ''}<br><span class="muted small">${esc(f.serving)} · ${num(f.kcal)} kcal · ${esc(T(`src_${f.source}`))}${f.timesLogged ? ` · ${esc(T('loggedTimes', { n: f.timesLogged }))}` : ''}</span></span><button class="icon-del" type="button" data-del-db="${f.id}" aria-label="${esc(T('delete'))}">🗑</button></li>`,
        )
        .join('')
    : `<li class="empty">${esc(T('nothingHere'))}</li>`;
  list.querySelectorAll('[data-del-db]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(T('confirmDelete'))) return;
      await api(`/fooddb/${b.dataset.delDb}`, { method: 'DELETE' });
      b.closest('li').remove();
      toast(T('deleted'));
    }),
  );
}

export async function render(el, _ctx, day = '') {
  const d = await api(`/health${day ? `?day=${day}` : ''}`);
  const w = await api(`/water${day ? `?day=${day}` : ''}`);
  el.innerHTML = `<h1>${esc(T('health'))}</h1>${foodCard(d)}<div id="water">${waterSection(w, d.day === d.today)}</div>${fastingCard(d.fasting)}${bodyCard(d)}${watchCard(d.watch)}${foodDbCard(d.foodDbCount)}`;

  el.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => render(el, _ctx, b.dataset.day)));
  bindWaterSection(el, w, () => render(el, _ctx, d.day));
  el.querySelectorAll('[data-del-food]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(T('confirmDelete'))) return;
      await api(`/food/${b.dataset.delFood}`, { method: 'DELETE' });
      toast(T('deleted'));
      await render(el, _ctx, d.day);
    }),
  );

  // Fasts: one row per fast against the goal (a meter list; reaching the goal is good, so no "over" warning).
  const fasts = el.querySelector('#fasts');
  if (fasts) meterList(fasts, d.fasting.recent.map((f) => ({ label: dayLabel(f.end.slice(0, 10)), value: Math.min(f.hours, d.fasting.goal), valueText: `${num(f.hours, { maximumFractionDigits: 1 })} h` })));

  const weights = d.weights.map((w) => ({ x: Date.parse(`${w.day}T12:00:00Z`), label: dayLabel(w.day), tick: dayLabel(w.day, { day: 'numeric', month: 'short' }), value: w.kg, valueText: `${num(w.kg, { maximumFractionDigits: 1 })} kg` }));
  line(el.querySelector('#weight-chart'), weights, { name: T('weightKg'), xName: T('date'), emptyText: T('noWeights') });

  if (d.watch.length) {
    const tick = (w, i) => (showTick(i, d.watch.length, 3) ? dayLabel(w.day, { day: 'numeric' }) : '');
    columns(
      el.querySelector('#steps-chart'),
      d.watch.map((w, i) => ({ label: dayLabel(w.day), tick: tick(w, i), value: w.steps ?? 0, valueText: w.steps === null ? '–' : `${num(w.steps)} ${T('stepsUnit')}` })),
      { name: T('steps'), xName: T('date'), target: 8000, targetLabel: '8K' },
    );
    // Sleep stages are ordered (deep → awake), so they share one hue: a validated ordinal ramp.
    stacked(
      el.querySelector('#sleep-chart'),
      d.watch.map((w, i) => ({ label: dayLabel(w.day), tick: tick(w, i), values: w.sleep ? { deep: w.sleep.deep, rem: w.sleep.rem, light: w.sleep.light, awake: w.sleep.awake } : {} })),
      [
        { key: 'deep', label: T('deep'), color: 'var(--sleep-deep)' },
        { key: 'rem', label: 'REM', color: 'var(--sleep-rem)' },
        { key: 'light', label: T('lightSleep'), color: 'var(--sleep-light)' },
        { key: 'awake', label: T('awake'), color: 'var(--sleep-awake)' },
      ],
      { name: T('sleep'), xName: T('date'), format: hm, tickFormat: (v) => `${Math.round(v / 60)}h` },
    );
  }

  const db = el.querySelector('#fooddb');
  db.addEventListener('toggle', () => db.open && !db.dataset.loaded && ((db.dataset.loaded = '1'), loadFoodDb(el)));
  el.querySelector('#fooddb-search').addEventListener('submit', (e) => {
    e.preventDefault();
    void loadFoodDb(el, e.target.q.value.trim());
  });
}
