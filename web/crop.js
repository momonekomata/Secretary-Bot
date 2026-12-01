// Crop a photo to a square for Runa's profile picture: drag to move, pinch / scroll / the slider to zoom, arrow keys
// and +/- too. The circle shows what the round avatar will show. Resolves with a 1024 px JPEG, or null if cancelled.
import { esc } from './app.js';
import { T } from './i18n.js';

const OUT = 1024;

export function cropImage(blob) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.onload = () => open(img, (r) => {
      URL.revokeObjectURL(url);
      resolve(r);
    });
    img.src = url;
  });
}

function open(img, done) {
  const sheet = document.createElement('div');
  sheet.className = 'sheet';
  sheet.innerHTML = `<div role="dialog" aria-label="${esc(T('cropTitle'))}" class="crop">
      <h2 style="margin:0 0 4px;font-size:17px">${esc(T('cropTitle'))}</h2>
      <p class="muted small" style="margin:0 0 10px">${esc(T('cropHint'))}</p>
      <div class="crop-stage"><canvas tabindex="0" aria-label="${esc(T('cropTitle'))}"></canvas></div>
      <label class="field" style="margin-top:10px">${esc(T('zoom'))}<input type="range" min="1" max="4" step="0.01" value="1"></label>
      <div class="row" style="justify-content:flex-end"><button class="btn ghost" type="button" data-cancel>${esc(T('cancel'))}</button><button class="btn" type="button" data-ok>${esc(T('usePhoto'))}</button></div>
    </div>`;
  document.body.append(sheet);
  const canvas = sheet.querySelector('canvas');
  const slider = sheet.querySelector('input[type=range]');
  const ctx = canvas.getContext('2d');
  const size = Math.min(360, sheet.querySelector('.crop-stage').clientWidth || 320);
  const dpr = window.devicePixelRatio || 1;
  canvas.width = canvas.height = Math.round(size * dpr);
  canvas.style.width = canvas.style.height = `${size}px`;

  // The image is drawn at `base * zoom` scale so it always covers the square; (x, y) is its top-left in CSS px.
  const base = size / Math.min(img.naturalWidth, img.naturalHeight);
  let zoom = 1;
  let x = (size - img.naturalWidth * base) / 2;
  let y = (size - img.naturalHeight * base) / 2;
  const scale = () => base * zoom;
  const clamp = () => {
    const w = img.naturalWidth * scale();
    const h = img.naturalHeight * scale();
    x = Math.min(0, Math.max(size - w, x));
    y = Math.min(0, Math.max(size - h, y));
  };
  const draw = () => {
    clamp();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(img, x, y, img.naturalWidth * scale(), img.naturalHeight * scale());
    // Darken outside the circle: that's what the round avatar leaves out.
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.rect(0, 0, size, size);
    ctx.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2, true);
    ctx.fill('evenodd');
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  };
  /** Zooms around a point of the square (cx, cy), keeping that point still. */
  const zoomTo = (z, cx = size / 2, cy = size / 2) => {
    const nz = Math.min(4, Math.max(1, z));
    const ix = (cx - x) / scale();
    const iy = (cy - y) / scale();
    zoom = nz;
    x = cx - ix * scale();
    y = cy - iy * scale();
    slider.value = String(zoom);
    draw();
  };

  // Drag with one pointer, pinch with two.
  const pointers = new Map();
  let pinch = null;
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom };
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, cur);
    if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const box = canvas.getBoundingClientRect();
      zoomTo(pinch.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.dist), (a.x + b.x) / 2 - box.left, (a.y + b.y) / 2 - box.top);
    } else if (pointers.size === 1) {
      x += cur.x - prev.x;
      y += cur.y - prev.y;
      draw();
    }
  });
  const up = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const box = canvas.getBoundingClientRect();
      zoomTo(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX - box.left, e.clientY - box.top);
    },
    { passive: false },
  );
  canvas.addEventListener('keydown', (e) => {
    const step = 10;
    if (e.key === 'ArrowLeft') x += step;
    else if (e.key === 'ArrowRight') x -= step;
    else if (e.key === 'ArrowUp') y += step;
    else if (e.key === 'ArrowDown') y -= step;
    else if (e.key === '+' || e.key === '=') return zoomTo(zoom * 1.1);
    else if (e.key === '-') return zoomTo(zoom / 1.1);
    else return;
    e.preventDefault();
    draw();
  });
  slider.addEventListener('input', () => zoomTo(Number(slider.value)));

  const close = (result) => {
    sheet.remove();
    done(result);
  };
  sheet.querySelector('[data-cancel]').addEventListener('click', () => close(null));
  sheet.addEventListener('click', (e) => e.target === sheet && close(null));
  sheet.querySelector('[data-ok]').addEventListener('click', () => {
    // The square as shown, at 1024 px.
    const out = document.createElement('canvas');
    out.width = out.height = OUT;
    const k = OUT / size;
    out.getContext('2d').drawImage(img, x * k, y * k, img.naturalWidth * scale() * k, img.naturalHeight * scale() * k);
    const dataUrl = out.toDataURL('image/jpeg', 0.9);
    close({ url: dataUrl, image: { mediaType: 'image/jpeg', data: dataUrl.split(',')[1] } });
  });
  draw();
  canvas.focus();
}
