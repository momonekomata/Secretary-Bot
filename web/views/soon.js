// Placeholder for screens that aren't built yet.
import { esc } from '../app.js';
import { T } from '../i18n.js';

export async function render(el, { name }) {
  el.innerHTML = `<h1>${esc(T(name || 'today'))}</h1><section class="card"><h2>🚧 ${esc(T('soonTitle'))}</h2><p>${esc(T('soonText'))}</p></section>`;
}
