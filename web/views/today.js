// Today: the day at a glance. Meters (one hue on a lighter track of the same ramp; near/over a limit switch to a
// status colour with an icon and a label), stat tiles, and the reminders checklist with working Done buttons.
import { api, baht, esc, fmtDate, fmtTime, haptic, meter, num, toast } from '../app.js';
import { T } from '../i18n.js';
import { bindWater, waterCard } from '../water.js';

function greeting(hour) {
  if (hour >= 5 && hour < 12) return T('goodMorning');
  if (hour >= 12 && hour < 18) return T('goodAfternoon');
  if (hour >= 18 && hour < 23) return T('goodEvening');
  return T('goodNight');
}

function remindersCard(rs) {
  const rows = rs.map((r) => {
    const right = r.untilDone
      ? r.doneToday
        ? `<span class="done-mark">${esc(T('doneToday'))}</span>`
        : `<button class="check" type="button" data-done="${r.id}">${esc(T('done'))}</button>`
      : `<span class="time">${esc(fmtTime(r.dueAt))}</span>`;
    return `<li class="${r.doneToday ? 'done' : ''}" data-row="${r.id}"><span class="grow">${esc(r.text)}</span>${right}</li>`;
  });
  return `<section class="card"><h2>⏰ ${esc(T('reminders'))}<a class="more" href="/app/plan" data-link>›</a></h2>${
    rows.length ? `<ul class="list">${rows.join('')}</ul>` : `<p class="empty">${esc(T('noReminders'))}</p>`
  }</section>`;
}

function foodCard(f) {
  if (!f.items) return `<section class="card"><h2>🍽️ ${esc(T('food'))}</h2><p class="empty">${esc(T('nothingEaten'))}</p></section>`;
  let status = '';
  if (f.target) {
    const diff = f.target - f.kcal;
    status =
      diff < 0
        ? `<span class="status" style="color:var(--critical)">▲ ${esc(T('over', { n: num(-diff) }))}</span>`
        : `<span class="muted small">${esc(T('left', { n: num(diff) }))}</span>`;
  }
  return `<section class="card"><h2>🍽️ ${esc(T('food'))}<a class="more" href="/app/health" data-link>›</a></h2>
    <div class="value">${num(f.kcal)} <small>${f.target ? esc(T('ofTarget', { n: num(f.target) })) : 'kcal'}</small></div>
    ${f.target ? meter(f.kcal, f.target, T('food')) : `<p class="muted small">${esc(T('noTarget'))}</p>`}
    ${status}
    <p class="muted small" style="margin:4px 0 0">${esc(T('macros', { p: f.protein, c: f.carbs, f: f.fat }))}</p></section>`;
}

function fastingCard(fs) {
  if (!fs) return '';
  let body;
  if (fs.state === 'fasting') {
    const reached = fs.hours >= fs.goal;
    body = `<div class="value">${esc(T('fastingFor', { h: num(fs.hours, { maximumFractionDigits: 1 }) }))}</div>
      ${meter(Math.min(fs.hours, fs.goal), fs.goal, T('fasting'), { goal: true })}
      ${reached ? `<span class="status" style="color:var(--good-text)">✓ ${esc(T('reached'))}</span>` : `<span class="muted small">${esc(T('goal', { h: fs.goal }))}</span>`}
      ${fs.stage ? `<p class="stage-now"><strong>${esc(fs.stage.icon)} ${esc(fs.stage.title)}</strong>${fs.stage.next ? `<br><span class="muted small">${esc(T('nextStage', { s: `${fs.stage.next.icon} ${fs.stage.next.title}`, h: num(fs.stage.next.inHours, { maximumFractionDigits: 1 }) }))}</span>` : ''}</p>` : ''}`;
  } else if (fs.state === 'eating') {
    body = `<div class="value" style="font-size:19px">${esc(T('eatingSince', { t: fmtTime(fs.since) }))}</div>`;
  } else body = `<p class="empty">${esc(T('fastingUnknown'))}</p>`;
  return `<section class="card"><h2>⏳ ${esc(T('fasting'))}</h2>${body}${fs.streak ? `<p class="small" style="margin:6px 0 0">${esc(T('streak', { n: fs.streak }))}</p>` : ''}</section>`;
}

function moneyCard(m) {
  if (!m.any) return `<section class="card"><h2>💰 ${esc(T('spending'))}</h2><p class="empty">${esc(T('noMoney'))}</p></section>`;
  let budget = '';
  if (m.budget) {
    const ratio = m.month / m.budget;
    const status =
      ratio > 1
        ? `<span class="status" style="color:var(--critical)">▲ ${esc(T('overBudget'))}</span>`
        : ratio >= 0.9
          ? `<span class="status" style="color:var(--serious)">! ${esc(T('nearBudget'))}</span>`
          : '';
    budget = `${meter(m.month, m.budget, T('spending'))}<span class="muted small">${esc(m.label)}: ${baht(m.month)} ${esc(T('ofBudget', { n: baht(m.budget) }))}</span> ${status}`;
  } else budget = `<p class="muted small" style="margin:6px 0 0">${esc(T('thisMonth', { label: m.label, n: baht(m.month) }))}</p>`;
  return `<section class="card"><h2>💰 ${esc(T('spending'))}<a class="more" href="/app/money" data-link>›</a></h2>
    <div class="value">${baht(m.today)} <small>${esc(T('todaySpent'))}</small></div>${budget}</section>`;
}

function learnCard(q, wk) {
  const lessons = q.total
    ? q.due
      ? `<div class="value">${num(q.due)} <small>${esc(T('dueLabel'))}</small></div><ul class="list small">${q.topics.map((x) => `<li>${esc(x.topic)}</li>`).join('')}</ul>`
      : `<p class="empty">${esc(T('noQuiz'))}</p>`
    : `<p class="empty">${esc(T('noLessons'))}</p>`;
  const wani = wk
    ? `<p style="margin:8px 0 0"><strong>${num(wk.reviews)}</strong> ${esc(T('reviews'))} <span class="muted small">· ${esc(T('lessonsWk', { n: wk.lessons, l: wk.level }))}</span></p>`
    : '';
  return `<section class="card"><h2>📚 ${esc(T('lessons'))}<a class="more" href="/app/learn" data-link>›</a></h2>${lessons}${wani}</section>`;
}

function aqiLabel(aqi) {
  // Status colours always come with an icon and a label.
  if (aqi <= 50) return ['var(--good)', '●', T('aqiGood')];
  if (aqi <= 100) return ['var(--warning)', '▲', T('aqiModerate')];
  if (aqi <= 150) return ['var(--serious)', '▲', T('aqiSensitive')];
  return ['var(--critical)', '■', T('aqiUnhealthy')];
}

function weatherCard(w) {
  if (!w) return '';
  const aq = w.aqi === null ? '' : (() => {
    const [color, icon, label] = aqiLabel(w.aqi);
    return `<span class="chip"><span style="color:${color}" aria-hidden="true">${icon}</span>${esc(T('aqi', { n: w.aqi }))} · ${esc(label)}</span>`;
  })();
  return `<section class="card"><h2>🌤️ ${esc(T('weather'))} · ${esc(w.city)}</h2>
    <div class="value">${num(w.temp)}° <small>${esc(w.desc)}</small></div>
    <p class="muted small" style="margin:4px 0 8px">${num(w.min)}° – ${num(w.max)}° · ${esc(T('rain', { n: w.rain }))}</p>${aq}</section>`;
}

function calendarCard(events) {
  if (events === null) return '';
  const rows = events.map((e) => {
    const allDay = /^\d{4}-\d{2}-\d{2}$/.test(e.start);
    return `<li><span class="time">${allDay ? esc(T('allDay')) : esc(fmtTime(e.start))}</span><span class="grow">${esc(e.summary)}</span></li>`;
  });
  return `<section class="card"><h2>📅 ${esc(T('calendar'))}</h2>${rows.length ? `<ul class="list">${rows.join('')}</ul>` : `<p class="empty">${esc(T('noEvents'))}</p>`}</section>`;
}

export async function render(el) {
  const d = await api('/today');
  document.getElementById('subtitle').textContent = fmtDate(d.now);
  el.innerHTML = `<h1 style="margin-bottom:12px">${esc(greeting(d.hour))} 🐾</h1>
    ${remindersCard(d.reminders)}
    ${waterCard(d.water, { link: true })}
    <div class="grid">${foodCard(d.food)}${fastingCard(d.fasting)}${moneyCard(d.money)}${learnCard(d.quiz, d.wanikani)}</div>
    ${weatherCard(d.weather)}${calendarCard(d.calendar)}`;

  bindWater(el);
  el.querySelectorAll('[data-done]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api(`/reminders/${btn.dataset.done}/done`, { method: 'POST' });
        const row = el.querySelector(`[data-row="${btn.dataset.done}"]`);
        row.classList.add('done');
        btn.outerHTML = `<span class="done-mark">${esc(T('doneToday'))}</span>`;
        haptic('success');
        toast(T('marked'));
      } catch (e) {
        btn.disabled = false;
        toast(e.message);
      }
    }),
  );
}
