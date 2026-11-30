// Chat: talk to Runa in the app. The same conversation as in Telegram (history included); photos work too, e.g. food.
import { api, esc } from '../app.js';
import { chatPanel } from '../chat.js';
import { T } from '../i18n.js';

export async function render(el) {
  const { turns } = await api('/chat/history');
  el.innerHTML = `<h1>${esc(T('chat'))}</h1><p class="sub">${esc(T('chatSub'))}</p><section class="card chat-card"></section>`;
  chatPanel(el.querySelector('.chat-card'), { history: turns, photos: true, placeholder: T('chatPlaceholder') });
}
