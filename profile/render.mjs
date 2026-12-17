// Draws every profile card twice (light and dark) into profile/cards/ and writes README.md.
// Each card is a self-contained SVG: CSS keyframes only, fonts embedded, no scripts.
import { readFile, writeFile, mkdir, rm, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(import.meta.url);
const config = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));

// ---------------------------------------------------------------- theme
const THEMES = {
  light: {
    bg: '#FBF3EC', border: '#EAD3CC', text: '#1E0B0C', sub: '#7A5E5A',
    sq: ['#F1E2DD', '#F7C6BF', '#F08A80', '#E1141A', '#9A0B10'],
    hi: '#E1141A',
    // face: dark hair reads as the strongest red on a light card
    face: ['#F7C6BF', '#F3A89F', '#F08A80', '#E84F4D', '#E1141A', '#BD1015', '#9A0B10'],
    lang: ['#9A0B10', '#E1141A', '#F08A80', '#F7C6BF', '#C4383C', '#B8A09B'],
  },
  dark: {
    bg: '#140A0B', border: '#2E1A1C', text: '#FBF3EC', sub: '#A98F8B',
    sq: ['#24100F', '#5A0D12', '#9A1218', '#E1141A', '#FF5A5E'],
    hi: '#FF5A5E',
    // face: flipped, so skin is bright and hair is dim on a dark card
    face: ['#5A0D12', '#7A1015', '#9A1218', '#BE1319', '#E1141A', '#F0373C', '#FF5A5E'],
    lang: ['#FF5A5E', '#E1141A', '#9A1218', '#5A0D12', '#F59A9C', '#6E5A57'],
  },
};
const FULL = 1280;
const HALF = 630;

// ---------------------------------------------------------------- helpers
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r2 = (n) => Math.round(n * 100) / 100;
const CHAR = 0.6; // JetBrains Mono advance width, in em
const textWidth = (s, size) => s.length * size * CHAR;

function rng(seed) {
  let a = typeof seed === 'number' ? seed : [...String(seed)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wrap(str, maxChars) {
  const lines = [];
  let line = '';
  for (const word of str.split(/\s+/)) {
    if (!line) line = word;
    else if ((line + ' ' + word).length <= maxChars) line += ' ' + word;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines;
}

const fmtNum = (n) => (n >= 10000 ? `${r2(n / 1000)}k` : n.toLocaleString('en-US'));
const fmtDate = (iso, withYear = false) =>
  new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC',
  });

// ---------------------------------------------------------------- fonts
const fontDir = dirname(require.resolve('@fontsource/jetbrains-mono/package.json'));
const FONT_FILES = {
  400: await readFile(join(fontDir, 'files', 'jetbrains-mono-latin-400-normal.woff2')),
  700: await readFile(join(fontDir, 'files', 'jetbrains-mono-latin-700-normal.woff2')),
};

// ---------------------------------------------------------------- animation
// Every card loops: build, hold, clear, build again. Resting state (no animation) is the finished card.
function keyframes(period) {
  const hold = 86; // % of the loop at which the clear starts
  return `
.p{animation:pop ${period}s both infinite;transform-box:fill-box;transform-origin:center}
.f{animation:fade ${period}s both infinite}
.d{animation:drop ${period}s both infinite;transform-box:fill-box;transform-origin:center bottom}
.x{animation:flip ${period}s both infinite;transform-box:fill-box;transform-origin:center}
.g{animation:grow ${period}s both infinite;transform-box:fill-box;transform-origin:center top}
.l{animation:lit ${period}s both infinite}
.s{opacity:0;animation:sweep ${period}s both infinite}
@keyframes pop{0%{opacity:0;transform:scale(.25)}4%{opacity:1;transform:scale(1.12)}6%{transform:scale(1)}${hold}%{opacity:1;transform:scale(1)}92%,100%{opacity:0;transform:scale(.25)}}
@keyframes fade{0%{opacity:0}5%{opacity:1}${hold}%{opacity:1}92%,100%{opacity:0}}
@keyframes drop{0%{opacity:0;transform:translateY(-70px)}5%{opacity:1;transform:translateY(0)}6%{transform:translateY(-3px)}7%{transform:translateY(0)}${hold}%{opacity:1;transform:translateY(0)}92%,100%{opacity:0;transform:translateY(0)}}
@keyframes flip{0%{opacity:0;transform:scaleX(0)}5%{opacity:1;transform:scaleX(1)}${hold}%{opacity:1;transform:scaleX(1)}92%,100%{opacity:0;transform:scaleX(0)}}
@keyframes grow{0%{transform:scaleY(0)}28%{transform:scaleY(1)}${hold}%{opacity:1;transform:scaleY(1)}92%,100%{opacity:0;transform:scaleY(1)}}
@keyframes lit{0%{opacity:0}3%{opacity:1}55%{opacity:1}60%,100%{opacity:0}}
@keyframes sweep{0%{opacity:0;transform:translateX(0)}1%{opacity:1}16%{opacity:1;transform:translateX(900px)}17%,100%{opacity:0;transform:translateX(900px)}}
@media (prefers-reduced-motion:reduce){.p,.f,.d,.x,.g,.l{animation:none}.s{animation:none;opacity:0}}`;
}
const delay = (s) => ` style="animation-delay:${r2(s)}s"`;

// ---------------------------------------------------------------- card builder
class Card {
  constructor(name, w, h, theme, { period = 12, label, sample = false } = {}) {
    Object.assign(this, { name, w, h, theme, period, label, sample });
    this.parts = [];
    this.chars = { 400: new Set(), 700: new Set() };
  }
  add(s) { this.parts.push(s); return this; }
  text(x, y, str, { size = 18, weight = 400, fill = this.theme.text, anchor = 'start', cls = '', d = null, extra = '' } = {}) {
    for (const c of String(str)) this.chars[weight].add(c);
    const c = cls ? ` class="${cls}"` : '';
    const a = anchor !== 'start' ? ` text-anchor="${anchor}"` : '';
    this.parts.push(
      `<text x="${r2(x)}" y="${r2(y)}" font-size="${size}"${weight === 700 ? ' font-weight="700"' : ''} fill="${fill}"${a}${c}${d !== null ? delay(d) : ''}${extra}>${esc(str)}</text>`,
    );
    return this;
  }
  sq(x, y, s, fill, { cls = '', d = null, rx = Math.max(1.5, s * 0.18), extra = '' } = {}) {
    const c = cls ? ` class="${cls}"` : '';
    this.parts.push(`<rect x="${r2(x)}" y="${r2(y)}" width="${r2(s)}" height="${r2(s)}" rx="${r2(rx)}" fill="${fill}"${c}${d !== null ? delay(d) : ''}${extra}/>`);
    return this;
  }
  async svg() {
    const t = this.theme;
    // frame + label are drawn first so the content sits on top
    const frame = [
      `<rect x=".5" y=".5" width="${this.w - 1}" height="${this.h - 1}" rx="14" fill="${t.bg}" stroke="${t.border}"/>`,
    ];
    if (this.label) {
      for (const c of this.label) this.chars[400].add(c);
      frame.push(
        `<rect x="28" y="26" width="10" height="10" rx="2" fill="${t.hi}"/>`,
        `<text x="46" y="36" font-size="15" fill="${t.sub}">${esc(this.label)}</text>`,
      );
    }
    if (this.sample) {
      const s = 'Sample data';
      for (const c of s) this.chars[400].add(c);
      const w = textWidth(s, 13) + 26;
      frame.push(
        `<rect x="${this.w - w - 20}" y="20" width="${r2(w)}" height="24" rx="6" fill="none" stroke="${t.sub}" stroke-dasharray="3 3"/>`,
        `<text x="${r2(this.w - 20 - w / 2)}" y="36.5" font-size="13" fill="${t.sub}" text-anchor="middle">${s}</text>`,
      );
    }
    const faces = [];
    for (const weight of [400, 700]) {
      const chars = [...this.chars[weight]].join('');
      if (!chars) continue;
      const buf = await subsetFont(FONT_FILES[weight], chars, { targetFormat: 'woff2' });
      faces.push(`@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${buf.toString('base64')}) format("woff2")}`);
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${this.w}" height="${this.h}" viewBox="0 0 ${this.w} ${this.h}" role="img" aria-label="${esc(this.alt ?? this.name)}">
<style>${faces.join('')}text{font-family:JBM,ui-monospace,Menlo,Consolas,monospace}${keyframes(this.period)}</style>
${frame.join('\n')}
${this.parts.join('\n')}
</svg>
`;
  }
}

// ---------------------------------------------------------------- icons
function iconPath(key) {
  const fallback = {
    linkedin: 'M4.5 3.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM3 9h3v12H3zM9 9h2.9v1.7h.04C12.5 9.7 13.8 8.8 15.8 8.8 19.4 8.8 21 11 21 14.6V21h-3v-5.7c0-1.7-.4-3.4-2.5-3.4s-2.6 1.6-2.6 3.3V21H9z',
    mail: 'M2 5h20v14H2zM2 5l10 8 10-8',
    code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16',
  };
  const icon = simpleIcons[key];
  if (icon) return { d: icon.path, stroke: false };
  return { d: fallback[key] ?? fallback.code, stroke: key === 'mail' || !fallback[key] };
}
function icon(card, key, x, y, size, fill, { cls = '', d = null } = {}) {
  const p = iconPath(key);
  const paint = p.stroke
    ? `fill="none" stroke="${fill}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"`
    : `fill="${fill}"`;
  card.add(
    `<g${cls ? ` class="${cls}"` : ''}${d !== null ? delay(d) : ''}><svg x="${r2(x)}" y="${r2(y)}" width="${size}" height="${size}" viewBox="0 0 24 24"><path d="${p.d}" ${paint}/></svg></g>`,
  );
}

// ---------------------------------------------------------------- 5x7 pixel font
const GLYPHS = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10011', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '10101', '01010'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  ' ': ['000', '000', '000', '000', '000', '000', '000'],
};
function pixelName(name) {
  const cells = new Set();
  let col = 0;
  for (const ch of name.toUpperCase().slice(0, 8)) {
    const g = GLYPHS[ch] ?? GLYPHS[' '];
    g.forEach((row, y) => [...row].forEach((bit, x) => bit === '1' && cells.add(`${col + x},${y}`)));
    col += g[0].length + 1;
  }
  return { cells, width: col - 1 };
}

// ---------------------------------------------------------------- data
async function exists(p) { try { await access(p); return true; } catch { return false; } }

async function loadData() {
  const file = join(here, 'data', 'github.json');
  if (await exists(file)) {
    const data = JSON.parse(await readFile(file, 'utf8'));
    if (data.fetchedFor?.toLowerCase() === config.username.toLowerCase()) return { ...data, sample: false };
  }
  // Sample data, clearly labelled on every card that uses it.
  const rand = rng('sample');
  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 364 - start.getUTCDay());
  const calendar = [];
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const r = rand();
    calendar.push({ date: d.toISOString().slice(0, 10), count: r < 0.35 ? 0 : Math.floor(r * r * 14) });
  }
  return {
    sample: true,
    stats: { commits: 640, prs: 38, issues: 12, stars: 9, repos: 48, followers: 20 },
    calendar,
    totalContributions: calendar.reduce((s, d) => s + d.count, 0),
    languages: {
      TypeScript: { size: 52, color: '#3178c6' }, JavaScript: { size: 28, color: '#f1e05a' },
      Python: { size: 8, color: '#3572A5' }, CSS: { size: 6, color: '#563d7c' }, 'C++': { size: 4, color: '#f34b7d' }, HTML: { size: 2, color: '#e34c26' },
    },
    repos: {},
  };
}

function streaks(calendar) {
  const days = [...calendar].sort((a, b) => a.date.localeCompare(b.date));
  let longest = { len: 0, start: null, end: null };
  let run = 0, runStart = null;
  days.forEach((d) => {
    if (d.count > 0) {
      if (run === 0) runStart = d.date;
      run++;
      if (run > longest.len) longest = { len: run, start: runStart, end: d.date };
    } else run = 0;
  });
  // current streak: today may still be empty, so allow it to start from yesterday
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i--;
  let current = { len: 0, start: null, end: null };
  if (i >= 0 && days[i].count > 0) {
    const end = days[i].date;
    let j = i;
    while (j >= 0 && days[j].count > 0) j--;
    current = { len: i - j, start: days[j + 1].date, end };
  }
  return { longest, current, first: days[0]?.date, last: days.at(-1)?.date };
}

function languageShares(languages, max = 6) {
  const entries = Object.entries(languages).sort((a, b) => b[1].size - a[1].size);
  const total = entries.reduce((s, [, v]) => s + v.size, 0) || 1;
  let top = entries.slice(0, max - 1);
  const restSize = entries.slice(max - 1).reduce((s, [, v]) => s + v.size, 0);
  if (entries.length === max) top = entries;
  else if (restSize > 0) top.push(['Other', { size: restSize }]);
  // largest-remainder rounding so the squares add up to exactly 100
  const raw = top.map(([name, v]) => ({ name, exact: (v.size / total) * 100 }));
  raw.forEach((r) => (r.pct = Math.floor(r.exact)));
  let left = 100 - raw.reduce((s, r) => s + r.pct, 0);
  [...raw].sort((a, b) => (b.exact - b.pct) - (a.exact - a.pct)).forEach((r) => { if (left > 0) { r.pct++; left--; } });
  return raw.filter((r) => r.pct > 0);
}

async function faceGrid() {
  const file = join(root, config.avatar ?? 'profile/avatar.jpg');
  if (!(await exists(file))) return null;
  const img = sharp(file).rotate();
  const { width, height } = await img.metadata();
  const crop = config.avatarCrop ?? { left: 0.2, top: 0.04, size: 0.6 };
  const side = Math.round(Math.min(width, height) * crop.size);
  const { data } = await img
    .extract({ left: Math.round(width * crop.left), top: Math.round(height * crop.top), width: side, height: Math.min(side, height - Math.round(height * crop.top)) })
    .resize(40, 40, { fit: 'cover' })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const lum = [...data];
  const bgCut = config.avatarBackgroundCutoff ?? 228;
  const fg = lum.filter((v) => v < bgCut).sort((a, b) => a - b);
  // rank-based levels so the face keeps contrast whatever the lighting
  const level = (v) => {
    let lo = 0, hi = fg.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (fg[m] < v) lo = m + 1; else hi = m; }
    return Math.min(6, Math.floor((lo / fg.length) * 7));
  };
  return lum.map((v) => (v >= bgCut ? -1 : level(v))); // -1 = background, 0 = darkest .. 6 = lightest
}

// ---------------------------------------------------------------- cards
function header(t, face) {
  const c = new Card('header', FULL, 420, t, { period: 12 });
  c.alt = `${config.fullName}: ${config.role}. ${config.location}.`;
  const rand = rng(config.username);
  // left: the photo as a 40x40 grid of squares
  const fx = 40, fy = 30, cell = 9;
  if (face) {
    face.forEach((lv, i) => {
      const x = i % 40, y = Math.floor(i / 40);
      const fill = lv < 0 ? t.sq[0] : (t === THEMES.dark ? t.face[lv] : t.face[6 - lv]);
      c.sq(fx + x * cell, fy + y * cell, cell - 1, fill, { cls: 'p', d: (x + y) * 0.022 + rand() * 0.08, rx: 1.6 });
    });
  } else {
    const { cells, width } = pixelName(config.headerName.slice(0, 2));
    const ox = Math.floor((40 - width) / 2), oy = 16;
    for (let i = 0; i < 1600; i++) {
      const x = i % 40, y = Math.floor(i / 40);
      const on = cells.has(`${x - ox},${y - oy}`);
      c.sq(fx + x * cell, fy + y * cell, cell - 1, on ? t.hi : t.sq[rand() < 0.2 ? 1 : 0], { cls: 'p', d: (x + y) * 0.022, rx: 1.6 });
    }
  }
  // right: the name, lit out of a random contribution graph
  const { cells, width } = pixelName(config.headerName);
  const cols = Math.max(width + 4, 44), rows = 9;
  const area = FULL - 470 - 40;
  const step = Math.min(16, Math.floor(area / cols));
  const gx = 470, gy = 96, s = step - 3;
  const lit = [];
  for (let x = 0; x < cols; x++) {
    for (let y = 0; y < rows; y++) {
      const r = rand();
      const lv = r < 0.62 ? 0 : 1;
      c.sq(gx + x * step, gy + y * step, s, t.sq[lv], { cls: 'p', d: x * 0.025 + rand() * 0.15, rx: 2.5 });
      if (cells.has(`${x - 2},${y - 1}`)) lit.push([x, y]);
    }
  }
  c.add(`<clipPath id="name">${lit.map(([x, y]) => `<rect x="${gx + x * step}" y="${gy + y * step}" width="${s}" height="${s}" rx="2.5"/>`).join('')}</clipPath>`);
  lit.forEach(([x, y]) => c.sq(gx + x * step, gy + y * step, s, t.hi, { cls: 'l', d: 1.7 + x * 0.05, rx: 2.5 }));
  c.add(
    `<defs><linearGradient id="sw" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>`,
    `<g clip-path="url(#name)"><rect x="${gx - 140}" y="${gy}" width="120" height="${rows * step}" fill="url(#sw)" class="s"${delay(4.3)}/></g>`,
  );
  // role + location
  const ty = gy + rows * step + 46;
  const roleLines = wrap(config.role, Math.floor((cols * step) / (22 * CHAR)));
  roleLines.forEach((line, i) => c.text(gx, ty + i * 32, line, { size: 22, weight: 700, cls: 'f', d: 3.6 + i * 0.2 }));
  const ly = ty + roleLines.length * 32 + 8;
  c.sq(gx, ly - 13, 12, t.hi, { cls: 'p', d: 4.1 });
  c.text(gx + 22, ly, `${config.location}  ·  github.com/${config.username}`, { size: 18, fill: t.sub, cls: 'f', d: 4.2 });
  return c;
}

function about(t) {
  const n = config.about.length;
  const c = new Card('about', FULL, 92 + (n - 1) * 52 + 52, t, { period: 12, label: '~/about' });
  c.alt = `About ${config.fullName}, as a git log: ` + config.about.map((a) => `${a.message} (${a.date})`).join('; ');
  c.text(1252, 36, '$ git log --graph --oneline', { size: 15, fill: t.sub, anchor: 'end' });
  const x = 58, y0 = 92;
  c.add(`<rect x="${x - 1.5}" y="${y0}" width="3" height="${(n - 1) * 52}" fill="${t.sq[2]}" class="g"/>`);
  config.about.forEach((a, i) => {
    const y = y0 + i * 52;
    const d = 0.25 + i * 0.6;
    const hash = createHash('sha1').update(a.message).digest('hex').slice(0, 7);
    c.sq(x - 8, y - 8, 16, i === 0 ? t.hi : t.sq[3], { cls: 'p', d, rx: 3 });
    let tx = 92;
    c.text(tx, y + 7, hash, { size: 19, weight: 700, fill: t.hi, cls: 'f', d: d + 0.05 });
    tx += textWidth(hash + ' ', 19);
    if (i === 0) {
      c.text(tx, y + 7, '(HEAD -> main)', { size: 19, weight: 700, fill: t.sq[4] === t.hi ? t.sq[3] : t.sq[4], cls: 'f', d: d + 0.1 });
      tx += textWidth('(HEAD -> main) ', 19);
    }
    c.text(tx, y + 7, a.message, { size: 19, cls: 'f', d: d + 0.15 });
    c.text(1252, y + 7, a.date, { size: 16, fill: t.sub, anchor: 'end', cls: 'f', d: d + 0.2 });
  });
  return c;
}

function stack(t) {
  const items = config.stack.slice(0, 16);
  const per = 8, tile = 132, gap = 18;
  const rows = Math.ceil(items.length / per);
  const c = new Card('stack', FULL, 80 + rows * (tile + gap) + 20, t, { period: 12, label: '~/stack' });
  c.alt = `Tech stack: ${items.map((i) => i.name).join(', ')}.`;
  const x0 = (FULL - (per * tile + (per - 1) * gap)) / 2;
  items.forEach((it, i) => {
    const x = x0 + (i % per) * (tile + gap), y = 70 + Math.floor(i / per) * (tile + gap);
    const d = 0.2 + i * 0.16;
    c.add(`<g class="x"${delay(d)}><rect x="${x}" y="${y}" width="${tile}" height="${tile}" rx="12" fill="${t.sq[0]}" stroke="${t.border}"/>`);
    icon(c, it.icon, x + tile / 2 - 22, y + 26, 44, t.text);
    c.text(x + tile / 2, y + tile - 24, it.name, { size: it.name.length > 11 ? 14 : 16, anchor: 'middle' });
    c.add('</g>');
  });
  return c;
}

function stats(t, data) {
  const c = new Card('stats', HALF, 400, t, { period: 12, label: '~/stats', sample: data.sample });
  const s = data.stats;
  const towers = [
    ['commits', s.commits, 'last year'],
    ['PRs', s.prs, 'all time'],
    ['issues', s.issues, 'all time'],
    ['stars', s.stars, 'earned'],
    ['repos', s.repos, 'public'],
  ];
  c.alt = `GitHub stats${data.sample ? ' (sample data)' : ''}: ` + towers.map(([l, v, w]) => `${v} ${l} ${w}`).join(', ') + '.';
  const colW = (HALF - 60) / towers.length, base = 316, bw = 62, bh = 16, bg = 4;
  towers.forEach(([label, v, when], i) => {
    const cx = 30 + colW * i + colW / 2;
    const blocks = v <= 0 ? 0 : Math.min(11, Math.max(1, Math.round(1 + Math.log10(v) * 3)));
    c.add(`<rect x="${r2(cx - bw / 2)}" y="${base + 2}" width="${bw}" height="2" fill="${t.border}"/>`);
    for (let k = 0; k < blocks; k++) {
      const lv = Math.min(4, 1 + Math.floor((k / 11) * 4));
      const fill = k === blocks - 1 ? t.hi : t.sq[lv];
      c.add(`<rect x="${r2(cx - bw / 2)}" y="${base - (k + 1) * (bh + bg) + bg}" width="${bw}" height="${bh}" rx="3" fill="${fill}" class="d"${delay(0.3 + i * 0.35 + k * 0.11)}/>`);
    }
    const top = base - blocks * (bh + bg) - 10;
    c.text(cx, top, fmtNum(v), { size: 24, weight: 700, anchor: 'middle', cls: 'f', d: 0.4 + i * 0.35 + blocks * 0.11 });
    c.text(cx, base + 32, label, { size: 17, anchor: 'middle' });
    c.text(cx, base + 54, when, { size: 13, fill: t.sub, anchor: 'middle' });
  });
  return c;
}

function languages(t, data) {
  const c = new Card('languages', HALF, 400, t, { period: 12, label: '~/languages', sample: data.sample });
  const shares = languageShares(data.languages);
  c.alt = `Languages by code size${data.sample ? ' (sample data)' : ''}: ` + shares.map((s) => `${s.name} ${s.pct}%`).join(', ') + '.';
  const gx = 36, gy = 72, step = 27, s = 23;
  let idx = 0;
  shares.forEach((sh, li) => {
    for (let k = 0; k < sh.pct; k++, idx++) {
      const x = idx % 10, y = Math.floor(idx / 10);
      c.sq(gx + x * step, gy + y * step, s, t.lang[li], { cls: 'p', d: 0.2 + idx * 0.03, rx: 4 });
    }
  });
  const lx = 340;
  shares.forEach((sh, li) => {
    const y = 96 + li * 46;
    const d = 0.3 + li * 0.3;
    c.sq(lx, y - 15, 18, t.lang[li], { cls: 'p', d, rx: 4 });
    c.text(lx + 30, y, sh.name, { size: 18, cls: 'f', d });
    c.text(HALF - 34, y, `${sh.pct}%`, { size: 18, weight: 700, anchor: 'end', cls: 'f', d });
  });
  c.text(lx, 366, '1 square = 1% of code', { size: 13, fill: t.sub });
  return c;
}

function streak(t, data) {
  const c = new Card('streak', FULL, 310, t, { period: 13, label: '~/streak', sample: data.sample });
  const st = streaks(data.calendar);
  c.alt =
    `Contribution graph${data.sample ? ' (sample data)' : ''}: ${data.totalContributions} contributions in the last year. ` +
    `Current streak ${st.current.len} days, longest streak ${st.longest.len} days.`;
  const days = [...data.calendar].sort((a, b) => a.date.localeCompare(b.date));
  const nz = days.map((d) => d.count).filter((n) => n > 0).sort((a, b) => a - b);
  const q = (p) => nz[Math.min(nz.length - 1, Math.floor(p * nz.length))] ?? 1;
  const [q1, q2, q3] = [q(0.25), q(0.5), q(0.75)];
  const lvl = (n) => (n <= 0 ? 0 : n <= q1 ? 1 : n <= q2 ? 2 : n <= q3 ? 3 : 4);
  const gx = 40, gy = 96, step = 15, s = 12;
  const firstDow = new Date(days[0].date + 'T00:00:00Z').getUTCDay();
  const pos = new Map();
  let lastMonth = -1;
  days.forEach((d, i) => {
    const k = i + firstDow;
    const w = Math.floor(k / 7), dow = k % 7;
    pos.set(d.date, [w, dow]);
    const m = new Date(d.date + 'T00:00:00Z').getUTCMonth();
    if (dow === 0 && m !== lastMonth) {
      if (w < 52) c.text(gx + w * step, gy - 12, fmtDate(d.date).split(' ')[0], { size: 14, fill: t.sub });
      lastMonth = m;
    }
    c.sq(gx + w * step, gy + dow * step, s, t.sq[lvl(d.count)], { cls: 'p', d: w * 0.03, rx: 2.5 });
  });
  if (st.longest.len > 0) {
    const sd = days.filter((d) => d.date >= st.longest.start && d.date <= st.longest.end);
    const stepD = Math.min(0.12, 3.2 / sd.length);
    sd.forEach((d, j) => {
      const [w, dow] = pos.get(d.date);
      c.sq(gx + w * step - 1.5, gy + dow * step - 1.5, s + 3, t.hi, { cls: 'l', d: 1.9 + j * stepD, rx: 3, extra: ` stroke="${t.bg}" stroke-width="1"` });
    });
  }
  // legend
  const ly = gy + 7 * step + 34;
  c.text(gx, ly, 'less', { size: 15, fill: t.sub });
  [0, 1, 2, 3, 4].forEach((l) => c.sq(gx + 50 + l * 17, ly - 12, 13, t.sq[l], { rx: 2.5 }));
  c.text(gx + 50 + 5 * 17 + 6, ly, 'more', { size: 15, fill: t.sub });
  c.sq(gx + 230, ly - 12, 13, t.hi, { rx: 2.5 });
  c.text(gx + 252, ly, 'longest streak', { size: 15, fill: t.sub });
  // side panel
  const px = 880;
  c.add(`<rect x="${px - 30}" y="70" width="1" height="${320 - 100}" fill="${t.border}"/>`);
  const range = (a, b) => (a ? `${fmtDate(a, a.slice(0, 4) !== b.slice(0, 4))} - ${fmtDate(b, true)}` : 'no streak yet');
  const rows = [
    ['contributions, last year', fmtNum(data.totalContributions), st.first ? range(st.first, st.last) : ''],
    ['current streak', `${st.current.len} day${st.current.len === 1 ? '' : 's'}`, range(st.current.start, st.current.end)],
    ['longest streak', `${st.longest.len} day${st.longest.len === 1 ? '' : 's'}`, range(st.longest.start, st.longest.end)],
  ];
  rows.forEach(([label, value, dates], i) => {
    const y = 100 + i * 72;
    const d = 0.6 + i * 0.4;
    c.text(px, y, value, { size: 32, weight: 700, fill: i === 2 ? t.hi : t.text, cls: 'f', d });
    c.text(px, y + 24, label, { size: 16, cls: 'f', d });
    c.text(px, y + 44, dates, { size: 14, fill: t.sub, cls: 'f', d });
  });
  return c;
}

function projectsHeading(t) {
  const c = new Card('projects', FULL, 110, t, { period: 12, label: '~/projects' });
  c.alt = 'Projects';
  c.text(40, 84, 'Projects', { size: 30, weight: 700, cls: 'f', d: 0.2 });
  c.text(220, 84, `$ ls ~/projects --pinned   ${config.projects.length} repos`, { size: 16, fill: t.sub, cls: 'f', d: 0.5 });
  const rand = rng('projects');
  for (let i = 0; i < 26; i++) {
    for (let j = 0; j < 3; j++) c.sq(FULL - 40 - (26 - i) * 15, 54 + j * 15, 12, t.sq[Math.floor(rand() * 5)], { cls: 'p', d: i * 0.04, rx: 2.5 });
  }
  return c;
}

function project(t, p, data, i) {
  const c = new Card(`project-${i + 1}`, HALF, 230, t, { period: 12 });
  const live = data.repos?.[p.repo.split('/')[1].toLowerCase()];
  const lang = live?.language ?? p.language;
  c.alt = `${p.name}: ${p.description} ${lang ? `Written in ${lang}.` : ''}`.trim();
  c.sq(32, 34, 18, t.hi, { cls: 'p', d: 0.1, rx: 3 });
  c.text(62, 50, p.name, { size: 26, weight: 700, cls: 'f', d: 0.2 });
  c.text(HALF - 32, 49, p.repo, { size: 13, fill: t.sub, anchor: 'end', cls: 'f', d: 0.3 });
  wrap(p.description, 50).slice(0, 2).forEach((line, k) => c.text(32, 98 + k * 28, line, { size: 18, cls: 'f', d: 0.4 + k * 0.15 }));
  const by = 186;
  let x = 32;
  if (lang) {
    c.sq(x, by - 13, 14, live?.color ?? t.hi, { cls: 'p', d: 0.8, rx: 3 });
    c.text(x + 22, by, lang, { size: 15, fill: t.sub, cls: 'f', d: 0.8 });
    x += 22 + textWidth(lang, 15) + 22;
  }
  (p.tags ?? []).slice(0, 3).forEach((tag, k) => {
    const w = textWidth(tag, 14) + 20;
    c.add(`<g class="p"${delay(1 + k * 0.15)}><rect x="${r2(x)}" y="${by - 19}" width="${r2(w)}" height="27" rx="6" fill="${t.sq[0]}" stroke="${t.border}"/>`);
    c.text(x + 10, by, tag, { size: 14 });
    c.add('</g>');
    x += w + 10;
  });
  if (live && live.stars > 0) c.text(HALF - 32, by, `${live.stars} star${live.stars === 1 ? '' : 's'}`, { size: 15, fill: t.sub, anchor: 'end', cls: 'f', d: 1.2 });
  return c;
}

function linkButton(t, l, i) {
  const c = new Card(`link-${i + 1}`, 300, 90, t, { period: 12 });
  c.alt = l.name;
  c.sq(24, 21, 48, t.sq[0], { cls: 'p', d: 0.2 + i * 0.2, rx: 10 });
  icon(c, l.icon, 34, 31, 28, t.hi, { cls: 'p', d: 0.3 + i * 0.2 });
  c.text(90, 54, l.name, { size: 22, weight: 700, cls: 'f', d: 0.4 + i * 0.2 });
  c.text(276, 54, '->', { size: 18, fill: t.sub, anchor: 'end', cls: 'f', d: 0.5 + i * 0.2 });
  return c;
}

function footer(t) {
  const c = new Card('footer', FULL, 210, t, { period: 12 });
  c.alt = 'git push origin main: Everything up-to-date';
  const cmd = 'git push origin main';
  c.text(40, 62, '$', { size: 20, weight: 700, fill: t.hi });
  [...cmd].forEach((ch, i) => ch !== ' ' && c.text(66 + i * 12, 62, ch, { size: 20, cls: 'f', d: 0.2 + i * 0.045 }));
  c.text(40, 112, 'Writing objects:', { size: 17, fill: t.sub, cls: 'f', d: 1.2 });
  const bx = 236, n = 48;
  for (let i = 0; i < n; i++) {
    c.sq(bx + i * 17, 97, 14, t.sq[0], { rx: 3 });
    c.sq(bx + i * 17, 97, 14, i < n - 1 ? t.sq[3] : t.hi, { cls: 'p', d: 1.3 + i * 0.045, rx: 3 });
  }
  c.text(bx + n * 17 + 14, 112, '100%', { size: 17, weight: 700, cls: 'f', d: 1.3 + n * 0.045 });
  c.sq(40, 150, 14, t.hi, { cls: 'p', d: 3.8, rx: 3 });
  c.text(66, 163, 'Everything up-to-date', { size: 19, weight: 700, cls: 'f', d: 3.9 });
  c.text(FULL - 40, 163, `github.com/${config.username}`, { size: 14, fill: t.sub, anchor: 'end', cls: 'f', d: 4.1 });
  return c;
}

// ---------------------------------------------------------------- build
const data = await loadData();
const face = await faceGrid();
const outDir = join(here, 'cards');
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const cards = {};
for (const mode of ['light', 'dark']) {
  const t = THEMES[mode];
  const list = [
    header(t, face), about(t), stack(t), stats(t, data), languages(t, data), streak(t, data), projectsHeading(t),
    ...config.projects.slice(0, 4).map((p, i) => project(t, p, data, i)),
    ...config.links.slice(0, 4).map((l, i) => linkButton(t, l, i)),
    footer(t),
  ];
  for (const card of list) {
    await writeFile(join(outDir, `${card.name}-${mode}.svg`), await card.svg());
    cards[card.name] = card;
  }
}

const pic = (name, width) => {
  const alt = esc(cards[name].alt ?? name);
  return `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" width="${width}" alt="${alt}"></picture>`;
};
const linked = (href, inner) => `<a href="${esc(href)}">${inner}</a>`;

const readme = `<!-- Generated by profile/render.mjs. Edit profile/config.json, not this file. -->
<div align="center">

${pic('header', '100%')}

${pic('about', '100%')}

${pic('stack', '100%')}

${pic('stats', '49%')} ${pic('languages', '49%')}

${pic('streak', '100%')}

${pic('projects', '100%')}

${config.projects.slice(0, 4).map((p, i) => linked(p.link, pic(`project-${i + 1}`, '49%'))).reduce((acc, s, i) => acc + s + (i % 2 ? '\n\n' : ' '), '')}${config.links.slice(0, 4).map((l, i) => linked(l.url, pic(`link-${i + 1}`, '23%'))).join(' ')}

${pic('footer', '100%')}

</div>
`;
await writeFile(join(root, 'README.md'), readme);
console.log(`render: ${Object.keys(cards).length} cards x 2 themes${data.sample ? ' (sample data)' : ''}${face ? '' : ' (no avatar yet)'}`);
