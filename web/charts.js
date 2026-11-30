// Small SVG charts for the app, following the data-viz rules: thin marks (bars ≤ 24px, 4px rounded data end, square at
// the baseline), solid hairline grid, 2px surface gaps between stacked segments, one hue per single series, a legend
// only for two or more series, a tooltip on hover AND keyboard focus (values lead, names follow), and a table view
// for every chart so no value is only in a tooltip. Labels are inserted with textContent (they may come from data).
import { T } from './i18n.js';

const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};
const htmlEl = (tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

// --- tooltip: one for the page ---
let tip = null;
function showTip(target, rows, title) {
  if (!tip) {
    tip = htmlEl('div', 'viz-tip');
    tip.setAttribute('role', 'tooltip');
    document.body.append(tip);
  }
  tip.replaceChildren();
  if (title) tip.append(htmlEl('div', 'viz-tip-title', title));
  for (const r of rows) {
    const row = htmlEl('div', 'viz-tip-row');
    if (r.color) {
      const key = htmlEl('span', 'viz-key');
      key.style.background = r.color;
      row.append(key);
    }
    row.append(htmlEl('strong', '', r.value));
    if (r.label) row.append(htmlEl('span', 'viz-tip-label', r.label));
    tip.append(row);
  }
  const box = target.getBoundingClientRect();
  tip.style.display = 'block';
  const w = tip.offsetWidth;
  const left = Math.min(window.innerWidth - w - 8, Math.max(8, box.left + box.width / 2 - w / 2));
  tip.style.left = `${left + window.scrollX}px`;
  tip.style.top = `${box.top + window.scrollY - tip.offsetHeight - 8}px`;
}
const hideTip = () => tip && (tip.style.display = 'none');
document.addEventListener('scroll', hideTip, { passive: true });

/** Rounded data end (top), square at the baseline. */
function barPath(x, y, w, h, r = 4) {
  if (h <= 0) return '';
  const rr = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

/** Clean axis maximum and 2 gridline steps. */
function niceMax(max) {
  if (!(max > 0)) return 1;
  if (max < 1) return Math.ceil(max * 100) / 100 || 0.01;
  const pow = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * pow >= max) return m * pow;
  return 10 * pow;
}

const compact = (n) =>
  Math.abs(n) >= 10000 ? `${Math.round(n / 1000)}K` : Math.abs(n) >= 10 || n === 0 ? Math.round(n).toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 2 });

/** Whether to label the i-th of n x positions: every `step`-th, plus the last, never two labels crowding each other. */
export const showTick = (i, n, step) => i === n - 1 || (i % step === 0 && n - 1 - i >= Math.ceil(step / 2));

/** The table view twin: every value without hovering. */
function tableView(headers, rows) {
  const det = htmlEl('details', 'table-view');
  det.append(htmlEl('summary', '', T('tableView')));
  const table = htmlEl('table');
  const head = htmlEl('tr');
  for (const h of headers) head.append(htmlEl('th', '', h));
  table.append(head);
  for (const r of rows) {
    const tr = htmlEl('tr');
    for (const c of r) tr.append(htmlEl('td', '', c));
    table.append(tr);
  }
  det.append(table);
  return det;
}

function frame(container, height) {
  container.replaceChildren();
  const width = Math.max(260, container.clientWidth || 320);
  const svg = svgEl('svg', { width, height, viewBox: `0 0 ${width} ${height}`, class: 'viz', role: 'group' });
  container.append(svg);
  return { svg, width };
}

/**
 * Columns, one series. data: [{ label, value, valueText, tick? }] (tick: the x label to show, sparse).
 * opts: { height, name, unit, target? (a reference line value), targetLabel? }
 */
export function columns(container, data, opts = {}) {
  const height = opts.height ?? 150;
  const { svg, width } = frame(container, height);
  svg.setAttribute('aria-label', opts.name ?? '');
  const pad = { l: 36, r: 6, t: 8, b: 22 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const max = niceMax(Math.max(...data.map((d) => d.value), opts.target ?? 0));
  const y = (v) => pad.t + plotH - (v / max) * plotH;
  for (const v of [0, max / 2, max]) {
    svg.append(svgEl('line', { x1: pad.l, x2: width - pad.r, y1: y(v), y2: y(v), class: v === 0 ? 'viz-base' : 'viz-grid' }));
    const t = svgEl('text', { x: pad.l - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'viz-tick' });
    t.textContent = compact(v);
    svg.append(t);
  }
  const band = plotW / Math.max(1, data.length);
  const bw = Math.min(24, Math.max(3, band - 4));
  data.forEach((d, i) => {
    const x = pad.l + i * band + (band - bw) / 2;
    const g = svgEl('g', { class: 'viz-mark', tabindex: 0, role: 'img', 'aria-label': `${d.label}: ${d.valueText ?? d.value}` });
    g.append(svgEl('rect', { x: pad.l + i * band, y: pad.t, width: band, height: plotH, class: 'viz-hit' }));
    g.append(svgEl('path', { d: barPath(x, y(d.value), bw, y(0) - y(d.value)), class: 'viz-bar' }));
    const show = () => showTip(g, [{ value: d.valueText ?? String(d.value) }], d.label);
    g.addEventListener('pointerenter', show);
    g.addEventListener('focus', show);
    g.addEventListener('pointerleave', hideTip);
    g.addEventListener('blur', hideTip);
    svg.append(g);
    if (d.tick) {
      const t = svgEl('text', { x: x + bw / 2, y: height - 6, 'text-anchor': 'middle', class: 'viz-tick' });
      t.textContent = d.tick;
      svg.append(t);
    }
  });
  if (opts.target) {
    svg.append(svgEl('line', { x1: pad.l, x2: width - pad.r, y1: y(opts.target), y2: y(opts.target), class: 'viz-target' }));
    const t = svgEl('text', { x: width - pad.r, y: y(opts.target) - 4, 'text-anchor': 'end', class: 'viz-tick' });
    t.textContent = opts.targetLabel ?? compact(opts.target);
    svg.append(t);
  }
  container.append(tableView([opts.xName ?? '', opts.name ?? ''], data.map((d) => [d.label, d.valueText ?? String(d.value)])));
}

/**
 * Stacked columns. series: [{ key, label, color }] in stack order (bottom first); data: [{ label, tick?, values: {key: n},
 * format: (n) => text }]. A legend names the series; the tooltip lists every series of the hovered column.
 */
export function stacked(container, data, series, opts = {}) {
  const height = opts.height ?? 160;
  container.replaceChildren();
  const legend = htmlEl('div', 'viz-legend');
  for (const s of series) {
    const item = htmlEl('span', 'viz-legend-item');
    const sw = htmlEl('span', 'viz-swatch');
    sw.style.background = s.color;
    item.append(sw, document.createTextNode(s.label));
    legend.append(item);
  }
  container.append(legend);
  const holder = htmlEl('div');
  container.append(holder);
  const { svg, width } = frame(holder, height);
  svg.setAttribute('aria-label', opts.name ?? '');
  const pad = { l: 36, r: 6, t: 8, b: 22 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const totals = data.map((d) => series.reduce((n, s) => n + (d.values?.[s.key] ?? 0), 0));
  const max = niceMax(Math.max(...totals));
  const y = (v) => pad.t + plotH - (v / max) * plotH;
  const fmt = opts.format ?? ((n) => String(n));
  for (const v of [0, max / 2, max]) {
    svg.append(svgEl('line', { x1: pad.l, x2: width - pad.r, y1: y(v), y2: y(v), class: v === 0 ? 'viz-base' : 'viz-grid' }));
    const t = svgEl('text', { x: pad.l - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'viz-tick' });
    t.textContent = opts.tickFormat ? opts.tickFormat(v) : compact(v);
    svg.append(t);
  }
  const band = plotW / Math.max(1, data.length);
  const bw = Math.min(24, Math.max(3, band - 4));
  data.forEach((d, i) => {
    const x = pad.l + i * band + (band - bw) / 2;
    const g = svgEl('g', { class: 'viz-mark', tabindex: 0, role: 'img', 'aria-label': `${d.label}: ${series.map((s) => `${s.label} ${fmt(d.values?.[s.key] ?? 0)}`).join(', ')}` });
    g.append(svgEl('rect', { x: pad.l + i * band, y: pad.t, width: band, height: plotH, class: 'viz-hit' }));
    let acc = 0;
    const present = series.filter((s) => (d.values?.[s.key] ?? 0) > 0);
    present.forEach((s, k) => {
      const v = d.values[s.key];
      const top = y(acc + v);
      const bottom = y(acc);
      const gap = k > 0 ? 2 : 0; // 2px surface gap between segments
      const h = Math.max(0, bottom - top - gap);
      const isTop = k === present.length - 1;
      const path = isTop ? barPath(x, top, bw, h) : `M${x},${top}H${x + bw}V${top + h}H${x}Z`;
      const seg = svgEl('path', { d: path });
      seg.style.fill = s.color;
      g.append(seg);
      acc += v;
    });
    const show = () => showTip(g, series.slice().reverse().map((s) => ({ color: s.color, value: fmt(d.values?.[s.key] ?? 0), label: s.label })), d.label);
    g.addEventListener('pointerenter', show);
    g.addEventListener('focus', show);
    g.addEventListener('pointerleave', hideTip);
    g.addEventListener('blur', hideTip);
    svg.append(g);
    if (d.tick) {
      const t = svgEl('text', { x: x + bw / 2, y: height - 6, 'text-anchor': 'middle', class: 'viz-tick' });
      t.textContent = d.tick;
      svg.append(t);
    }
  });
  container.append(tableView([opts.xName ?? '', ...series.map((s) => s.label)], data.map((d) => [d.label, ...series.map((s) => fmt(d.values?.[s.key] ?? 0))])));
}

/**
 * A line, one series, with a 10 % area wash, an end dot (2px surface ring) labelled with its value, and a crosshair
 * that snaps to the nearest point. points: [{ x: ms, label, value, valueText }].
 */
export function line(container, points, opts = {}) {
  const height = opts.height ?? 150;
  const { svg, width } = frame(container, height);
  svg.setAttribute('aria-label', opts.name ?? '');
  if (points.length < 2) {
    container.replaceChildren(htmlEl('p', 'empty', opts.emptyText ?? ''));
    return;
  }
  const pad = { l: 36, r: 44, t: 10, b: 22 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const vs = points.map((p) => p.value);
  let lo = Math.min(...vs);
  let hi = Math.max(...vs);
  const span = Math.max(hi - lo, 1);
  lo = Math.floor(lo - span * 0.2);
  hi = Math.ceil(hi + span * 0.2);
  const x0 = points[0].x;
  const x1 = points.at(-1).x;
  const x = (v) => pad.l + ((v - x0) / Math.max(1, x1 - x0)) * plotW;
  const y = (v) => pad.t + plotH - ((v - lo) / (hi - lo)) * plotH;
  for (const v of [lo, (lo + hi) / 2, hi]) {
    svg.append(svgEl('line', { x1: pad.l, x2: width - pad.r, y1: y(v), y2: y(v), class: v === lo ? 'viz-base' : 'viz-grid' }));
    const t = svgEl('text', { x: pad.l - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'viz-tick' });
    t.textContent = (Math.round(v * 10) / 10).toLocaleString();
    svg.append(t);
  }
  for (const p of [points[0], points.at(-1)]) {
    const t = svgEl('text', { x: x(p.x), y: height - 6, 'text-anchor': p === points[0] ? 'start' : 'end', class: 'viz-tick' });
    t.textContent = p.tick ?? p.label;
    svg.append(t);
  }
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.x).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
  svg.append(svgEl('path', { d: `${d}L${x(x1)},${y(lo)}L${x(x0)},${y(lo)}Z`, class: 'viz-area' }));
  svg.append(svgEl('path', { d, class: 'viz-line' }));
  const last = points.at(-1);
  svg.append(svgEl('circle', { cx: x(last.x), cy: y(last.value), r: 4, class: 'viz-dot' }));
  const endLabel = svgEl('text', { x: x(last.x) + 8, y: y(last.value) + 4, class: 'viz-end' });
  endLabel.textContent = last.valueText ?? String(last.value);
  svg.append(endLabel);
  // Crosshair: the whole plot is the hit target; it snaps to the nearest point. Arrow keys move it.
  const cross = svgEl('line', { y1: pad.t, y2: pad.t + plotH, class: 'viz-cross', visibility: 'hidden' });
  const ring = svgEl('circle', { r: 4, class: 'viz-dot', visibility: 'hidden' });
  svg.append(cross, ring);
  const hit = svgEl('rect', { x: pad.l, y: pad.t, width: plotW, height: plotH, class: 'viz-hit', tabindex: 0, role: 'img', 'aria-label': `${opts.name ?? ''}: ${points.length} points, latest ${last.valueText ?? last.value}` });
  svg.append(hit);
  let idx = points.length - 1;
  const at = (i) => {
    idx = Math.max(0, Math.min(points.length - 1, i));
    const p = points[idx];
    cross.setAttribute('x1', x(p.x));
    cross.setAttribute('x2', x(p.x));
    ring.setAttribute('cx', x(p.x));
    ring.setAttribute('cy', y(p.value));
    cross.setAttribute('visibility', 'visible');
    ring.setAttribute('visibility', 'visible');
    showTip(ring, [{ value: p.valueText ?? String(p.value) }], p.label);
  };
  hit.addEventListener('pointermove', (e) => {
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * width;
    let best = 0;
    points.forEach((p, i) => Math.abs(x(p.x) - px) < Math.abs(x(points[best].x) - px) && (best = i));
    at(best);
  });
  hit.addEventListener('focus', () => at(idx));
  hit.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') at(idx - 1);
    if (e.key === 'ArrowRight') at(idx + 1);
  });
  const off = () => {
    cross.setAttribute('visibility', 'hidden');
    ring.setAttribute('visibility', 'hidden');
    hideTip();
  };
  hit.addEventListener('pointerleave', off);
  hit.addEventListener('blur', off);
  container.append(tableView([opts.xName ?? '', opts.name ?? ''], points.map((p) => [p.label, p.valueText ?? String(p.value)])));
}

/**
 * Meter list: one row per name with a bar and a figure. Rows with their own limit show a meter against it (near and
 * over switch to a status colour with an icon and a label); others are ranked bars against the largest row.
 * rows: [{ label, value, valueText, limit?, limitText? }]
 */
export function meterList(container, rows, opts = {}) {
  container.replaceChildren();
  const max = Math.max(1, ...rows.map((r) => r.value));
  const list = htmlEl('ul', 'meter-list');
  for (const r of rows) {
    const li = htmlEl('li');
    const head = htmlEl('div', 'ml-head');
    head.append(htmlEl('span', 'ml-name', r.label));
    const fig = htmlEl('span', 'ml-fig', r.limit ? `${r.valueText} / ${r.limitText}` : r.valueText);
    head.append(fig);
    li.append(head);
    const ratio = r.limit ? r.value / r.limit : r.value / max;
    const m = htmlEl('div', `meter${r.limit && ratio > 1 ? ' over' : r.limit && ratio >= 0.9 ? ' near' : ''}`);
    m.setAttribute('role', 'meter');
    m.setAttribute('aria-label', r.label);
    m.setAttribute('aria-valuenow', String(r.value));
    m.setAttribute('aria-valuemax', String(r.limit ?? max));
    const fill = htmlEl('i');
    fill.style.width = `${Math.min(100, Math.max(0, ratio * 100)).toFixed(1)}%`;
    m.append(fill);
    li.append(m);
    if (r.limit && ratio > 1) li.append(htmlEl('span', 'status over-text', `▲ ${opts.overText ?? ''}`));
    else if (r.limit && ratio >= 0.9) li.append(htmlEl('span', 'status near-text', `! ${opts.nearText ?? ''}`));
    if (opts.onClick) {
      li.tabIndex = 0;
      li.classList.add('clickable');
      li.addEventListener('click', () => opts.onClick(r));
      li.addEventListener('keydown', (e) => e.key === 'Enter' && opts.onClick(r));
    }
    list.append(li);
  }
  container.append(list);
}
