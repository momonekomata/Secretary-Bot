// Learn: lessons Runa taught (with quizzes in place), the daily quiz time, WaniKani, and past kanji and words of the day.
import { api, esc, fmtDate, num, toast } from '../app.js';
import { chatPanel } from '../chat.js';
import { T } from '../i18n.js';

const shortDate = (day) => fmtDate(`${day}T12:00:00Z`, { day: 'numeric', month: 'short' });

function lessonCard(l) {
  const due = l.isDue ? `<span class="badge">🔔 ${esc(T('dueNow'))}</span>` : `<span class="muted small">${esc(T('nextQuiz', { d: shortDate(l.due) }))}</span>`;
  const score = l.quizzes.length ? `<span class="badge">${esc(T('score', { r: l.right, n: l.quizzes.length }))}</span>` : '';
  return `<details class="card" data-lesson="${l.id}">
    <summary><strong>${esc(l.topic)}</strong><div class="row small" style="margin-top:4px"><span class="muted">${esc(l.subject)} · ${esc(shortDate(l.taught[0]))}</span>${due}${score}</div></summary>
    <div class="lesson-body">
      <p class="muted small" style="margin:10px 0 4px">${esc(T('youAsked'))}: “${esc(l.asked)}”</p>
      <p>${esc(l.summary)}</p>
      ${l.points.length ? `<ul>${l.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
      ${l.examples.map((e) => `<div class="ex">${esc(e)}</div>`).join('')}
      <div class="row" style="margin-top:10px">
        <button class="btn" type="button" data-quiz="${l.id}">📝 ${esc(T('quizMe'))}</button>
        <button class="btn ghost" type="button" data-forget="${l.id}">${esc(T('delete'))}</button>
      </div>
      <div class="quiz-area" style="margin-top:12px"></div>
    </div></details>`;
}

function wanikaniCard(wk) {
  if (!wk) return '';
  const names = ['apprentice', 'guru', 'master', 'enlightened', 'burned'];
  const groups = wk.groups
    ? `<div class="stats" style="margin-top:10px">${wk.groups.map((n, i) => `<div><b>${num(n)}</b><span>${esc(T(names[i]))}</span></div>`).join('')}</div>`
    : '';
  return `<section class="card"><h2>🦀 WaniKani · ${esc(T('level', { n: wk.level }))}</h2>
    <div class="value">${num(wk.reviews)} <small>${esc(T('reviews'))} · ${num(wk.lessons)} ${esc(T('lessonsWord'))}</small></div>${groups}</section>`;
}

export async function render(el) {
  const d = await api('/learn');
  const due = d.lessons.filter((l) => l.isDue).length;
  el.innerHTML = `<h1>${esc(T('learn'))}</h1>
    <section class="card"><h2>📝 ${esc(T('quizzes'))}</h2>
      <p style="margin:0 0 10px">${due ? esc(T('quizDue', { n: due })) : esc(T('noQuiz'))}</p>
      ${due && d.chat ? `<button class="btn" type="button" id="quiz-due">${esc(T('quizDueBtn'))}</button><div id="quiz-due-area" style="margin-top:12px"></div>` : ''}
      <form class="inline" id="quiz-time"><label class="sr" for="qt">${esc(T('dailyQuiz'))}</label>
        <span class="muted small" style="align-self:center">${esc(T('dailyQuiz'))}</span>
        <input id="qt" type="time" value="${esc(d.quizTime ?? '')}">
        <button class="btn ghost" type="submit">${esc(T('save'))}</button></form>
      <p class="muted small" style="margin:6px 0 0">${esc(d.quizTime ? T('dailyQuizOn', { t: d.quizTime }) : T('dailyQuizOff'))}</p>
    </section>
    <h2 class="muted small" style="margin:18px 2px 8px">📚 ${esc(T('lessons'))} (${num(d.lessons.length)})</h2>
    ${d.lessons.length ? d.lessons.map(lessonCard).join('') : `<section class="card"><p class="empty">${esc(T('noLessons'))}</p></section>`}
    ${wanikaniCard(d.wanikani)}
    ${d.kanji.length || d.words.length ? `<section class="card"><h2>🈁 ${esc(T('ofTheDay'))}</h2><div class="kana">${[...d.kanji, ...d.words].slice(0, 40).map((k) => `<span lang="ja">${esc(k)}</span>`).join('')}</div></section>` : ''}`;

  el.querySelector('#quiz-due')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    const area = el.querySelector('#quiz-due-area');
    area.innerHTML = `<p class="muted">…</p>`;
    try {
      chatPanel(area, { first: await api('/quiz', { method: 'POST', body: {} }) });
    } catch (err) {
      area.innerHTML = `<p>${esc(err.message)}</p>`;
      e.target.disabled = false;
    }
  });
  el.querySelectorAll('[data-quiz]').forEach((b) =>
    b.addEventListener('click', async () => {
      const area = b.closest('.lesson-body').querySelector('.quiz-area');
      b.disabled = true;
      area.innerHTML = `<p class="muted">…</p>`;
      try {
        chatPanel(area, { first: await api('/quiz', { method: 'POST', body: { lessonId: Number(b.dataset.quiz) } }) });
      } catch (err) {
        area.innerHTML = `<p>${esc(err.message)}</p>`;
        b.disabled = false;
      }
    }),
  );
  el.querySelectorAll('[data-forget]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(T('confirmDelete'))) return;
      await api(`/lessons/${b.dataset.forget}`, { method: 'DELETE' });
      b.closest('details').remove();
      toast(T('deleted'));
    }),
  );
  el.querySelector('#quiz-time').addEventListener('submit', async (e) => {
    e.preventDefault();
    const time = el.querySelector('#qt').value;
    const r = await api('/quiz-time', { method: 'PUT', body: { time: time || null } });
    e.target.nextElementSibling.textContent = r.quizTime ? T('dailyQuizOn', { t: r.quizTime }) : T('dailyQuizOff');
    toast(T('saved'));
  });
}
