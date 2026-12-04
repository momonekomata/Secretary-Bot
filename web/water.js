// The water card: today against the goal (a meter), quick-add buttons for the user's sizes, and a custom amount.
// Used on Today and Health.
import { api, esc, haptic, meter, num, toast } from './app.js';
import { T } from './i18n.js';

export const fmtMl = (ml) => (ml >= 1000 ? `${num(ml / 1000, { maximumFractionDigits: 2 })} L` : `${num(ml)} ml`);

function status(w) {
  const left = w.goal - w.ml;
  return left <= 0 ? `<span class="status" style="color:var(--good-text)">✓ ${esc(T('waterDone'))}</span>` : `<span class="muted small">${esc(T('waterLeft', { n: fmtMl(left) }))}</span>`;
}

/** The card's HTML; `link` adds a › to the Health screen. */
export function waterCard(w, { link = false } = {}) {
  const buttons = w.presets
    .map((p) => `<button type="button" class="btn ghost water-add" data-ml="${p.ml}" data-label="${esc(p.label)}">${esc(p.icon ?? '💧')} ${esc(p.label)} <span class="muted small">${num(p.ml)}</span></button>`)
    .join('');
  return `<section class="card water"><h2>💧 ${esc(T('water'))}${link ? '<a class="more" href="/app/health#water" data-link>›</a>' : ''}</h2>
    <div class="value"><span class="water-ml">${esc(fmtMl(w.ml))}</span> <small>${esc(T('ofGoal', { n: fmtMl(w.goal) }))}</small></div>
    <div class="water-meter">${meter(Math.min(w.ml, w.goal), w.goal, T('water'), { goal: true })}</div><div class="water-status">${status(w)}</div>
    <div class="water-buttons">${buttons}</div>
    <form class="inline water-custom"><input name="ml" type="number" inputmode="numeric" min="1" max="3000" step="1" placeholder="${esc(T('customMl'))}" aria-label="${esc(T('customMl'))}"><button class="btn ghost" type="submit">＋ ml</button></form></section>`;
}

/** Wires the card's buttons. `onChange` runs after each logged drink (e.g. to redraw a chart). */
export function bindWater(root, onChange) {
  const card = root.querySelector('.card.water');
  if (!card) return;
  // One drink at a time: a second tap while the first is being saved doesn't log it twice.
  let busy = false;
  const add = async (ml, label) => {
    if (busy) return;
    busy = true;
    try {
      const w = await api('/water', { method: 'POST', body: { ml, label } });
      card.querySelector('.water-ml').textContent = fmtMl(w.ml);
      card.querySelector('.water-meter').innerHTML = meter(Math.min(w.ml, w.goal), w.goal, T('water'), { goal: true });
      card.querySelector('.water-status').innerHTML = status(w);
      haptic('success');
      toast(`💧 +${fmtMl(ml)}`);
      onChange?.();
    } catch (e) {
      toast(e.message);
    } finally {
      busy = false;
    }
  };
  card.querySelectorAll('.water-add').forEach((b) => b.addEventListener('click', () => add(Number(b.dataset.ml), b.dataset.label)));
  card.querySelector('.water-custom').addEventListener('submit', (e) => {
    e.preventDefault();
    const ml = Number(e.target.ml.value);
    if (ml > 0) void add(ml);
    e.target.ml.value = '';
  });
}
