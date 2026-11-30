// A chat panel: messages and a box to answer. Used for quizzes (Learn) and the Chat screen.
// The conversation is the same one as in Telegram.
import { api, esc, haptic } from './app.js';
import { T } from './i18n.js';

/** Turns the AI's text into safe HTML: escaped, with line breaks and **bold**. */
export function formatText(text) {
  return esc(text)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}

function bubble(role, text, pictures = []) {
  const pics = pictures.map((p) => `<img class="pic" alt="" src="data:${esc(p.mimeType)};base64,${esc(p.data)}">`).join('');
  return `<div class="msg ${role}">${pics}${text ? `<div class="bubble">${formatText(text)}</div>` : ''}</div>`;
}

/**
 * Draws a chat panel in `el`. `first` is an optional opening exchange ({ text, pictures }) already fetched, e.g. the
 * first quiz question. Returns { add } to add messages from outside.
 */
export function chatPanel(el, { first = null, placeholder = '' } = {}) {
  el.innerHTML = `<div class="chat">
      <div class="msgs" aria-live="polite">${first ? bubble('bot', first.text, first.pictures) : ''}</div>
      <form class="composer">
        <textarea rows="1" name="text" placeholder="${esc(placeholder || T('typeMessage'))}" aria-label="${esc(T('typeMessage'))}"></textarea>
        <button class="btn" type="submit" aria-label="${esc(T('send'))}">➤</button>
      </form>
    </div>`;
  const msgs = el.querySelector('.msgs');
  const form = el.querySelector('form');
  const box = form.querySelector('textarea');
  const add = (role, text, pictures) => {
    msgs.insertAdjacentHTML('beforeend', bubble(role, text, pictures));
    msgs.lastElementChild?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  };
  box.addEventListener('input', () => {
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, 140)}px`;
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = box.value.trim();
    if (!text) return;
    box.value = '';
    box.style.height = 'auto';
    add('me', text);
    msgs.insertAdjacentHTML('beforeend', `<div class="msg bot typing"><div class="bubble">…</div></div>`);
    const typing = msgs.lastElementChild;
    try {
      const r = await api('/chat', { method: 'POST', body: { text } });
      typing.remove();
      add('bot', r.text, r.pictures);
      haptic('success');
    } catch (err) {
      typing.remove();
      add('bot', err.message);
    }
  });
  return { add };
}
