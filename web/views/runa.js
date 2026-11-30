// Runa: her character sheet, personality, pictures (draw, gallery, "use as my look"), voice, your standing
// preferences and what she remembers about you.
import { api, esc, fmtDate, loadImages, toast } from '../app.js';
import { T } from '../i18n.js';

const SECTION_ICON = { looks: '👀', birthday: '🎂', likes: '💖', dislikes: '💢', quirks: '✨', habits: '🔁', speech: '💬', backstory: '📖', other: '📝' };

function characterCard(d) {
  const rows = d.sections
    .map((sec) => {
      const items = d.character[sec] ?? [];
      const shown = (it) => (sec === 'birthday' && /^\d{2}-\d{2}$/.test(it) ? fmtDate(`2000-${it}T12:00:00Z`, { day: 'numeric', month: 'long' }) : it);
      const list = items.map((it, i) => `<li><span class="grow">${esc(shown(it))}</span><button class="icon-del" type="button" data-rm="${sec}:${i + 1}" aria-label="${esc(T('delete'))}">✕</button></li>`).join('');
      const add =
        sec === 'birthday'
          ? `<form class="inline" data-add="${sec}" data-action="set"><input name="text" placeholder="3 March" value="" aria-label="${esc(T('sec_birthday'))}"><button class="btn ghost" type="submit">${esc(T('save'))}</button></form>`
          : `<form class="inline" data-add="${sec}" data-action="add"><input name="text" maxlength="400" placeholder="${esc(T('addItem'))}" aria-label="${esc(T(`sec_${sec}`))}"><button class="btn ghost" type="submit">＋</button></form>`;
      return `<details ${items.length ? 'open' : ''}><summary class="small"><strong>${SECTION_ICON[sec] ?? ''} ${esc(T(`sec_${sec}`))}</strong> <span class="muted">(${items.length})</span></summary>
        ${list ? `<ul class="list section-items">${list}</ul>` : ''}${add}</details>`;
    })
    .join('<div style="height:8px"></div>');
  return `<section class="card"><h2>🎭 ${esc(T('characterSheet'))}</h2><p class="muted small" style="margin:0 0 10px">${esc(T('characterHint'))}</p>${rows}</section>`;
}

function personaCard(d) {
  const pills = d.personas.map((p) => `<button type="button" data-persona="${esc(p.key)}" aria-pressed="${d.personaKey === p.key}">${esc(p.label)}</button>`).join('');
  return `<section class="card"><h2>🧠 ${esc(T('personality'))}</h2>
    <div class="pill-row">${pills}<button type="button" data-persona-reset aria-pressed="${!d.personaKey}">${esc(T('defaultPersona'))}</button></div>
    <form id="persona-custom" style="margin-top:12px"><label class="field">${esc(T('ownPersona'))}<textarea class="field-area" name="custom" maxlength="1000">${esc(d.personaKey === 'custom' ? d.persona : '')}</textarea></label>
      <button class="btn ghost" type="submit">${esc(T('save'))}</button></form></section>`;
}

function picturesCard(p) {
  if (!p.available) return '';
  const items = p.gallery
    .map(
      (g) => `<figure><img alt="${esc(g.scene)}" data-src="/pictures/${esc(g.id)}" data-view="${esc(g.id)}" loading="lazy">
      <figcaption><button type="button" data-ref="${esc(g.id)}" title="${esc(T('useAsLook'))}">⭐</button><button type="button" data-delpic="${esc(g.id)}" title="${esc(T('delete'))}">🗑</button></figcaption></figure>`,
    )
    .join('');
  return `<section class="card"><h2>🎨 ${esc(T('pictures'))} ${p.reference ? `<span class="badge">⭐ ${esc(T('hasLook'))}</span>` : ''}</h2>
    <form class="inline" id="draw"><input name="scene" maxlength="500" placeholder="${esc(T('drawHint'))}" aria-label="${esc(T('drawHint'))}"><button class="btn" type="submit">${esc(T('draw'))}</button></form>
    <form class="inline" id="style"><input name="style" maxlength="300" value="${esc(p.style)}" placeholder="${esc(T('styleHint'))}" aria-label="${esc(T('style'))}"><button class="btn ghost" type="submit">${esc(T('save'))}</button></form>
    <p class="muted small" id="draw-out" style="margin:8px 0"></p>
    ${items ? `<div class="gallery">${items}</div>` : `<p class="empty">${esc(T('noPictures'))}</p>`}</section>`;
}

function voiceCard(v) {
  const opts = (sel, withNone) => (withNone ? `<option value="">${esc(T('sameVoice'))}</option>` : '') + v.voices.map((n) => `<option ${n === sel ? 'selected' : ''}>${esc(n)}</option>`).join('');
  return `<section class="card"><h2>🔊 ${esc(T('voice'))}</h2>
    <form id="voice">
      <label class="field">${esc(T('voiceReplies'))}<select name="replies">${['off', 'voice-notes', 'always'].map((m) => `<option value="${m}" ${v.replies === m ? 'selected' : ''}>${esc(T(`vr_${m}`))}</option>`).join('')}</select></label>
      <div class="row"><label class="field">${esc(T('voiceAll'))}<select name="voice">${opts(v.voice)}</select></label>
        <label class="field">${esc(T('voiceTh'))}<select name="th">${opts(v.th, true)}</select></label>
        <label class="field">${esc(T('voiceJa'))}<select name="ja">${opts(v.ja, true)}</select></label></div>
      <label class="field">${esc(T('speakingStyle'))}<input name="style" maxlength="300" value="${esc(v.style)}" placeholder="${esc(T('speakingStyleHint'))}"></label>
      <button class="btn ghost" type="submit">${esc(T('save'))}</button></form></section>`;
}

function listCard(title, items, del, addForm) {
  return `<section class="card"><h2>${title}</h2>${items.length ? `<ul class="list">${items.map((x) => `<li><span class="grow">${esc(x.text)}</span>${x.sub ? `<span class="time">${esc(x.sub)}</span>` : ''}<button class="icon-del" type="button" data-${del}="${esc(x.id)}" aria-label="${esc(T('delete'))}">✕</button></li>`).join('')}</ul>` : `<p class="empty">${esc(T('nothingHere'))}</p>`}${addForm ?? ''}</section>`;
}

export async function render(el) {
  const d = await api('/runa');
  el.innerHTML = `<div class="hero"><span class="avatar">${d.pictures.reference ? '<img alt="" data-src="/avatar">' : '🐾'}</span>
      <form id="name" class="grow" style="flex:1"><label class="sr" for="bn">${esc(T('name'))}</label><input id="bn" name="name" value="${esc(d.botName)}" maxlength="40" style="font:600 22px var(--font);border:0;background:none;color:var(--ink);width:100%"></form></div>
    ${characterCard(d)}${picturesCard(d.pictures)}${personaCard(d)}${voiceCard(d.voice)}
    ${listCard(`📌 ${esc(T('preferences'))}`, d.preferences.map((p, i) => ({ id: i, text: p })), 'delpref', `<form class="inline" id="addpref"><input name="text" maxlength="200" placeholder="${esc(T('prefHint'))}" aria-label="${esc(T('preferences'))}"><button class="btn ghost" type="submit">＋</button></form>`)}
    ${listCard(`🧠 ${esc(T('memories'))}`, d.memories.map((m) => ({ id: m.id, text: m.text, sub: fmtDate(m.createdAt, { day: 'numeric', month: 'short' }) })), 'delmem')}`;
  void loadImages(el);
  const again = () => render(el);
  const on = (sel, ev, fn) => el.querySelectorAll(sel).forEach((x) => x.addEventListener(ev, (e) => fn(e, x)));

  on('#name', 'submit', async (e) => {
    e.preventDefault();
    await api('/name', { method: 'PUT', body: { name: e.target.name.value } });
    document.getElementById('bot-name').textContent = e.target.name.value;
    toast(T('saved'));
  });
  on('form[data-add]', 'submit', async (e, f) => {
    e.preventDefault();
    try {
      await api('/character', { method: 'PUT', body: { section: f.dataset.add, action: f.dataset.action, text: f.text.value } });
      toast(T('saved'));
      await again();
    } catch (err) {
      toast(err.message);
    }
  });
  on('[data-rm]', 'click', async (_e, b) => {
    const [section, number] = b.dataset.rm.split(':');
    await api('/character', { method: 'PUT', body: { section, action: 'remove', number: Number(number) } });
    await again();
  });
  on('[data-persona]', 'click', async (_e, b) => {
    await api('/persona', { method: 'PUT', body: { key: b.dataset.persona } });
    toast(T('saved'));
    await again();
  });
  on('[data-persona-reset]', 'click', async () => {
    await api('/persona', { method: 'PUT', body: { reset: true } });
    await again();
  });
  on('#persona-custom', 'submit', async (e) => {
    e.preventDefault();
    try {
      await api('/persona', { method: 'PUT', body: { custom: e.target.custom.value } });
      toast(T('saved'));
      await again();
    } catch (err) {
      toast(err.message);
    }
  });
  on('#draw', 'submit', async (e) => {
    e.preventDefault();
    const out = el.querySelector('#draw-out');
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    out.textContent = T('drawing');
    try {
      await api('/pictures', { method: 'POST', body: { scene: e.target.scene.value } });
      await again();
    } catch (err) {
      out.textContent = err.message;
      btn.disabled = false;
    }
  });
  on('#style', 'submit', async (e) => {
    e.preventDefault();
    await api('/picture-style', { method: 'PUT', body: { style: e.target.style.value } });
    toast(T('saved'));
  });
  on('[data-ref]', 'click', async (_e, b) => {
    await api(`/pictures/${b.dataset.ref}/reference`, { method: 'POST' });
    toast(T('lookSaved'));
    await again();
  });
  on('[data-delpic]', 'click', async (_e, b) => {
    if (!confirm(T('confirmDelete'))) return;
    await api(`/pictures/${b.dataset.delpic}`, { method: 'DELETE' });
    b.closest('figure').remove();
  });
  on('[data-view]', 'click', (_e, img) => {
    const v = document.createElement('div');
    v.className = 'viewer';
    v.innerHTML = `<img alt="" src="${esc(img.src)}">`;
    v.addEventListener('click', () => v.remove());
    document.body.append(v);
  });
  on('#voice', 'submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    await api('/voice', { method: 'PUT', body: { replies: f.replies.value, voice: f.voice.value, th: f.th.value || null, ja: f.ja.value || null, style: f.style.value } });
    toast(T('saved'));
  });
  on('#addpref', 'submit', async (e) => {
    e.preventDefault();
    await api('/preferences', { method: 'POST', body: { text: e.target.text.value } });
    await again();
  });
  on('[data-delpref]', 'click', async (_e, b) => {
    await api(`/preferences/${b.dataset.delpref}`, { method: 'DELETE' });
    await again();
  });
  on('[data-delmem]', 'click', async (_e, b) => {
    if (!confirm(T('confirmDelete'))) return;
    await api(`/memories/${b.dataset.delmem}`, { method: 'DELETE' });
    b.closest('li').remove();
  });
}
