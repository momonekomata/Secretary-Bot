// A chat panel: messages and a box to answer, optionally with photos. Used for quizzes (Learn) and the Chat screen.
// The conversation is the same one as in Telegram.
import { api, esc, hasAvatar, haptic, loadImages, toast } from './app.js';
import { T } from './i18n.js';

/** Turns the AI's text into safe HTML: escaped, with line breaks and **bold**. */
export function formatText(text) {
  return esc(text)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}

function bubble(role, text, pictures = [], photos = [], mood = null, galleryIds = []) {
  const pics =
    [...pictures.map((p) => `data:${p.mimeType};base64,${p.data}`), ...photos].map((src) => `<img class="pic" alt="" src="${esc(src)}">`).join('') +
    galleryIds.map((id) => `<img class="pic" alt="" data-src="/pictures/${esc(id)}">`).join('');
  const body = `${pics}${text ? `<div class="bubble">${formatText(text)}</div>` : ''}`;
  // Her replies show her face beside them: the reply's mood picture when it has one, else her profile picture.
  const face = role === 'bot' ? (mood?.pictureId ? `/pictures/${mood.pictureId}` : hasAvatar() ? '/avatar' : '') : '';
  if (face) return `<div class="msg ${role} with-mood"><img class="mood-face" alt="${esc(mood?.name ?? '')}" data-src="${esc(face)}"><div>${body}</div></div>`;
  return `<div class="msg ${role}">${body}</div>`;
}

/** Shrinks a photo to at most `max` px (JPEG) before sending: smaller uploads, same reading for the AI. */
export async function shrink(file, max = 1600) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/jpeg', 0.85);
  return { url, image: { mediaType: 'image/jpeg', data: url.split(',')[1] } };
}

/**
 * Draws a chat panel in `el`. first: an opening reply already fetched (e.g. the first quiz question);
 * history: earlier turns to show; photos: allow attaching photos. Returns { add }.
 */
export function chatPanel(el, { first = null, history = [], photos = false, placeholder = '' } = {}) {
  el.innerHTML = `<div class="chat">
      <div class="msgs" aria-live="polite">${history.map((h) => bubble(h.role === 'user' ? 'me' : 'bot', h.text, [], [], h.mood, h.pictures ?? [])).join('')}${first ? bubble('bot', first.text, first.pictures, [], first.mood) : ''}</div>
      <div class="attached" hidden></div>
      <form class="composer">
        ${photos ? `<label class="icon-btn" title="${esc(T('addPhoto'))}"><input type="file" accept="image/*" multiple hidden><span aria-hidden="true">📷</span><span class="sr">${esc(T('addPhoto'))}</span></label>` : ''}
        <textarea rows="1" name="text" placeholder="${esc(placeholder || T('typeMessage'))}" aria-label="${esc(T('typeMessage'))}"></textarea>
        <button class="btn" type="submit" aria-label="${esc(T('send'))}">➤</button>
      </form>
    </div>`;
  const msgs = el.querySelector('.msgs');
  const form = el.querySelector('form');
  const box = form.querySelector('textarea');
  const attached = el.querySelector('.attached');
  let pending = [];
  const add = (role, text, pictures, shown, mood) => {
    msgs.insertAdjacentHTML('beforeend', bubble(role, text, pictures, shown, mood));
    void loadImages(msgs);
    msgs.lastElementChild?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  };
  void loadImages(msgs);
  msgs.lastElementChild?.scrollIntoView({ block: 'end' });
  const drawAttached = () => {
    attached.hidden = !pending.length;
    attached.innerHTML = pending.map((p, i) => `<span class="thumb"><img alt="" src="${esc(p.url)}"><button type="button" data-rm="${i}" aria-label="${esc(T('delete'))}">✕</button></span>`).join('');
    attached.querySelectorAll('[data-rm]').forEach((b) =>
      b.addEventListener('click', () => {
        pending.splice(Number(b.dataset.rm), 1);
        drawAttached();
      }),
    );
  };
  form.querySelector('input[type=file]')?.addEventListener('change', async (e) => {
    for (const f of [...e.target.files].slice(0, 4 - pending.length)) {
      try {
        pending.push(await shrink(f));
      } catch {
        toast(T('badPhoto'));
      }
    }
    e.target.value = '';
    drawAttached();
  });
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
    const sending = pending;
    if (!text && !sending.length) return;
    box.value = '';
    box.style.height = 'auto';
    pending = [];
    drawAttached();
    add('me', text, [], sending.map((p) => p.url));
    msgs.insertAdjacentHTML('beforeend', bubble('bot', '…'));
    const typing = msgs.lastElementChild;
    typing.classList.add('typing');
    void loadImages(msgs);
    try {
      const r = sending.length
        ? await api('/chat/photo', { method: 'POST', body: { text, images: sending.map((p) => p.image) } })
        : await api('/chat', { method: 'POST', body: { text } });
      typing.remove();
      add('bot', r.text, r.pictures, [], r.mood);
      haptic('success');
    } catch (err) {
      typing.remove();
      add('bot', err.message);
    }
  });
  return { add };
}
