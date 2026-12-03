'use strict';
/**
 * Hanwha Vision (Wisenet) catalog fetcher.
 *
 * Source: the global Hanwha Vision site (https://www.hanwhavision.com/global/...), which is the
 * regional site that applies to Vietnam. It is a Next.js app; every page carries its data as a
 * React Server Components (RSC) payload. We read that structured data instead of scraping text:
 *   1. Category listing pages (/global/products/network-camera?page=N, /global/products/recorder-server?page=N)
 *      give the current (non-discontinued) model list.
 *   2. Each product page (/global/products/product-details/<MODEL>) carries `productDetailData`
 *      (title, feature bullets, images, filter tags such as "Camera Type", assets incl. the datasheet)
 *      and the full spec tree (the same data as the "Specifications" tab).
 * We ask for the RSC payload directly (header `RSC: 1`, what the site's own client navigation does),
 * which is about half the size of the HTML page; if that fails we fall back to the HTML page and read
 * the payload embedded in it.
 *
 * robots.txt (checked at run time) allows /global/products/*; /api/ is disallowed and is not used.
 *
 * Usage: NODE_USE_ENV_PROXY=1 node catalog/fetchers/hanwha.js [--limit N]
 */

const { parse } = require('node-html-parser');

const BRAND = 'hanwha';
const BRAND_NAME = 'Hanwha Vision (Wisenet)';
const ORIGIN = 'https://www.hanwhavision.com';
const REGION = 'global';
const UA = 'CCTVStoragePlanner/1.0 (product catalog)';
const LISTS = [
  { slug: 'network-camera', kind: 'camera' },
  { slug: 'recorder-server', kind: 'recorder' },
];
const CONCURRENCY = 2;
const MAX_STR = 120;

// ---------------------------------------------------------------------------------------------
// Brand-level warranty / support info. Everything here was read on Hanwha Vision's own global
// site (www.hanwhavision.com/global, checked 2026-12-03); see the URLs.
// ---------------------------------------------------------------------------------------------
const INFO = {
  warranty: {
    summary: '5 năm cho sản phẩm network (phần cứng) theo chính sách bảo hành toàn cầu; linh kiện tiêu hao 6 tháng–3 năm',
    details:
      'Global limited warranty: network products (hardware) 5 years from purchase (products shipped from 1 Jul 2023 and ' +
      'produced from Jan 2022). Repair/replacement of defective parts only, no site service or reinstallation. ' +
      'Consumables shorter: lens parts and power supplies 2 yrs; pan/tilt parts 3 yrs (1 yr in continuous operation); ' +
      'IR LED, fans, recorder HDD/SSD 3 yrs; pre-installed microSD 1 yr. Excludes misuse, environment/impact damage, ' +
      'altered labels, repair at non-approved centers. Regional sites (US, UK...) have their own warranty pages.',
    url: `${ORIGIN}/${REGION}/support/warranty-repair`,
  },
  support: {
    portal: 'https://supportportal.hanwhavision.com/global',
    rma: `${ORIGIN}/${REGION}/support/warranty-repair`,
    firmware: 'https://supportportal.hanwhavision.com/global',
    contact: `${ORIGIN}/${REGION}/company/contact-us`,
    phone: null,
    notes:
      'Support Portal ("Product Resources & downloads") hosts firmware and release notes; each product page also lists ' +
      'its firmware, datasheet and manuals under "Downloads". The global site has no separate RMA page: technical support ' +
      'and warranty/service requests go through the Contact Us form (inquiry types "Technical Support", ' +
      `"Warranty/Service"). Warranty check: ${ORIGIN}/${REGION}/warranty-check. Authorized distributors by region: ` +
      `${ORIGIN}/${REGION}/partners/our-distributor. Partner portal: https://step.hanwhavision.com/en. ` +
      'Hanwha Vision lists Vietnam among its subsidiaries and manufactures in Bac Ninh, Vietnam.',
  },
};

// ---------------------------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeHttp(fetchImpl, delayMs, log) {
  let chain = Promise.resolve();
  let last = 0;
  let count = 0;
  // Spacing: requests start at least `delayMs / CONCURRENCY` apart and each worker waits `delayMs`
  // between its own requests, so at most CONCURRENCY requests are in flight.
  async function slot() {
    const p = chain.then(async () => {
      const wait = last + delayMs / CONCURRENCY - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
    });
    chain = p.catch(() => {});
    return p;
  }
  async function get(url, headers = {}) {
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await slot();
      count++;
      try {
        const res = await fetchImpl(url, { headers: { 'User-Agent': UA, ...headers } });
        if (res.ok) {
          const text = await res.text();
          await sleep(delayMs);
          return { status: res.status, text, contentType: res.headers && res.headers.get ? res.headers.get('content-type') : null };
        }
        lastErr = new Error(`HTTP ${res.status}`);
        lastErr.status = res.status;
        // 4xx (except 429) will not get better by retrying. 403 may be bot protection: do not retry.
        if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
      } catch (e) {
        lastErr = e;
      }
      await sleep(delayMs * attempt * 3);
      log(`  retry ${attempt} ${url} (${lastErr && lastErr.message})`);
    }
    throw lastErr;
  }
  return { get, count: () => count };
}

async function checkRobots(http, paths, log) {
  try {
    const { text } = await http.get(`${ORIGIN}/robots.txt`);
    const rules = [];
    let applies = false;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/#.*/, '').trim();
      const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
      if (!m) continue;
      const k = m[1].toLowerCase();
      const v = m[2].trim();
      if (k === 'user-agent') applies = v === '*' || /cctvstorageplanner/i.test(v);
      else if (applies && (k === 'disallow' || k === 'allow') && v) rules.push({ allow: k === 'allow', v });
    }
    const toRe = (v) => new RegExp('^' + v.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*'));
    for (const p of paths) {
      // longest matching rule wins
      let best = null;
      for (const r of rules) if (toRe(r.v).test(p) && (!best || r.v.length > best.v.length)) best = r;
      if (best && !best.allow) throw new Error(`robots.txt disallows ${p} (rule "${best.v}")`);
    }
    log('robots.txt: product pages allowed');
  } catch (e) {
    if (/robots\.txt disallows/.test(e.message)) throw e;
    log(`robots.txt could not be read (${e.message}); continuing with product pages only`);
  }
}

// ---------------------------------------------------------------------------------------------
// RSC payload parsing
// ---------------------------------------------------------------------------------------------
/** Split a React Server Components payload into rows: { id: { t: 'T'|'J', v: string } } */
function parseRscRows(payload) {
  const buf = Buffer.from(payload, 'utf8');
  const rows = {};
  let i = 0;
  while (i < buf.length) {
    let j = i;
    while (j < buf.length && buf[j] !== 0x3a && buf[j] !== 0x0a) j++; // ':' or '\n'
    if (j >= buf.length) break;
    if (buf[j] !== 0x3a) { i = j + 1; continue; }
    const id = buf.slice(i, j).toString('utf8');
    j++;
    if (buf[j] === 0x54 /* T */ && /^[0-9a-f]+$/.test(id)) {
      let k = j + 1;
      while (k < buf.length && buf[k] !== 0x2c) k++; // ','
      const len = parseInt(buf.slice(j + 1, k).toString('utf8'), 16);
      if (!Number.isFinite(len)) { i = k + 1; continue; }
      rows[id] = { t: 'T', v: buf.slice(k + 1, k + 1 + len).toString('utf8') };
      i = k + 1 + len;
    } else {
      let k = j;
      while (k < buf.length && buf[k] !== 0x0a) k++;
      rows[id] = { t: 'J', v: buf.slice(j, k).toString('utf8') };
      i = k + 1;
    }
  }
  return rows;
}

/** Extract the RSC payload that Next.js embeds in an HTML page (self.__next_f.push([1,"..."])). */
function rscFromHtml(html) {
  const re = /self\.__next_f\.push\((\[[\s\S]*?\])\)<\/script>/g;
  let m;
  let out = '';
  while ((m = re.exec(html))) {
    try {
      const a = JSON.parse(m[1]);
      if (a[0] === 1 && typeof a[1] === 'string') out += a[1];
    } catch (_) { /* ignore */ }
  }
  return out;
}

function deepFind(obj, pred, maxDepth = 200) {
  const stack = [[obj, 0]];
  while (stack.length) {
    const [o, d] = stack.pop();
    if (!o || typeof o !== 'object' || d > maxDepth) continue;
    if (pred(o)) return o;
    const vals = Array.isArray(o) ? o : Object.values(o);
    for (let i = vals.length - 1; i >= 0; i--) stack.push([vals[i], d + 1]);
  }
  return null;
}

class RscDoc {
  constructor(rows) { this.rows = rows; this.cache = {}; }
  json(id) {
    if (id in this.cache) return this.cache[id];
    const r = this.rows[id];
    let v = null;
    if (r) { try { v = JSON.parse(r.v); } catch (_) { v = null; } }
    this.cache[id] = v;
    return v;
  }
  /** Resolve "$<hex>" references to other rows. */
  ref(v) {
    if (typeof v === 'string' && /^\$[0-9a-f]+$/.test(v)) {
      const r = this.rows[v.slice(1)];
      if (!r) return null;
      return r.t === 'T' ? r.v : this.json(v.slice(1));
    }
    return v;
  }
  /** Find the first object (in any JSON row) whose key `key` exists. */
  findKey(key) {
    const needle = `"${key}"`;
    for (const [id, r] of Object.entries(this.rows)) {
      if (r.t !== 'J' || !r.v.includes(needle)) continue;
      const hit = deepFind(this.json(id), (o) => !Array.isArray(o) && Object.prototype.hasOwnProperty.call(o, key));
      if (hit) return hit;
    }
    return null;
  }
  /** Rows that are JSON-LD of a given @type (stored as text rows). */
  jsonLd(type) {
    for (const r of Object.values(this.rows)) {
      if (!r.v.includes('"@type":"' + type + '"')) continue;
      try {
        const j = JSON.parse(r.v);
        if (j && j['@type'] === type) return j;
      } catch (_) { /* not plain JSON */ }
    }
    return null;
  }
}

async function getRsc(http, url) {
  // 1) RSC payload directly
  try {
    const r = await http.get(url, { RSC: '1', Accept: 'text/x-component' });
    if (/^\s*[0-9a-f]+:/.test(r.text.slice(0, 50))) return new RscDoc(parseRscRows(r.text));
  } catch (e) {
    if (e.status === 404) throw e;
  }
  // 2) HTML page with the embedded payload
  const r = await http.get(url, { Accept: 'text/html' });
  const payload = rscFromHtml(r.text);
  if (!payload) throw new Error('no embedded data found in page');
  return new RscDoc(parseRscRows(payload));
}

// ---------------------------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------------------------
const decodeEntities = (s) => parse(`<p>${s}</p>`).text;

function clean(s) {
  if (s == null) return null;
  let t = String(s)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  if (/&[a-z#0-9]+;/i.test(t)) t = decodeEntities(t);
  t = t
    .replace(/[\u200b\u00ad]/g, '')
    .replace(/\s*[\r\n\u2028]+\s*/g, ', ')
    .replace(/([,:;(\[])\s*,\s*/g, '$1 ')
    .replace(/,\s*[-\u2022*]\s+/g, ', ')
    .replace(/\],\s*/g, '] ')
    .replace(/^\s*(?:[,\u2022*]|-(?=\s))\s*|\s*,\s*$/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/\u2160/g, 'I').replace(/\u2161/g, 'II').replace(/\u2162/g, 'III').replace(/\u2163/g, 'IV').replace(/\u2164/g, 'V')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t || /^(null|n\/a|-|–|none|not supported|no)$/i.test(t)) return null;
  return t;
}

/** Shorten to MAX_STR chars, cutting at a separator when possible. */
function short(s, max = MAX_STR) {
  s = clean(s);
  if (!s) return null;
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const idx = Math.max(cut.lastIndexOf(', '), cut.lastIndexOf('; '), cut.lastIndexOf(' / '));
  return (idx > max * 0.5 ? cut.slice(0, idx) : cut.replace(/\s+\S*$/, '')) + '…';
}

/** Remove imperial unit duplicates like "(6.30x4.65")", "(-40°F~+131°F)", "(3.20lb)", "(131.23ft)". */
function stripImperial(s) {
  if (!s) return s;
  return s
    .replace(/\s*\((?=[^()]*(?:"|″|\d\s*(?:inch|in)\b|°F|℉|lbs?\b|Ib\b|ft\b|oz\b))[^()]*\)/gi, '')
    .replace(/\s*\((?=[^()]*(?:"|°F|℉|lbs?\b|Ib\b|ft\b))[^()]*$/i, '')
    .replace(/\s*\/\s*[-+]?\d[\d.,]*\s*°?F\b[^,;]*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Prefer metric values: turns imperial-first strings such as 17.32"(440mm) x 5.20"(132mm), 31.3 lbs (14.2kg)
 * or 32°F to 104°F(0°C to 40°C) into the metric part, and drops imperial duplicates otherwise.
 */
function metric(s) {
  s = clean(s);
  if (!s) return s;
  const outside = s.replace(/\([^()]*\)/g, "");
  if (/\d\s*(?:"|\u2033|lbs?\b|°F|\u2109)/i.test(outside) && /\([^()]*(?:mm|cm|kg|\dg\b|°C|\u2103)[^()]*\)/i.test(s)) {
    s = s.replace(/[-+]?[\d.,]+\s*(?:"|\u2033|inch\b|in\b|lbs?\b|°F|\u2109)(?:\s*(?:to|~)\s*[-+]?[\d.,]+\s*(?:°F|\u2109))?\s*\(([^()]*)\)/gi, "$1");
  }
  return stripImperial(s);
}

function htmlBullets(html) {
  if (!html) return [];
  const h = String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(li|p|div)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ');
  const text = parse(`<div>${h}</div>`).text.replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
  const out = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    const isNew = /^\s*(•|&bull;|-|\*|·)/.test(raw) || !out.length || !/^\s{2,}/.test(raw);
    const line = clean(raw.replace(/^\s*(•|-|\*|·)\s*/, ''));
    if (!line) continue;
    if (!isNew && out.length) out[out.length - 1] += ' ' + line;
    else out.push(line);
  }
  return out.map((s) => clean(s)).filter(Boolean);
}

const num = (s) => {
  if (s == null) return null;
  const m = String(s).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
};

// ---------------------------------------------------------------------------------------------
// Spec tree access
// ---------------------------------------------------------------------------------------------
/**
 * Flatten the spec tree into entries { path: 'Video > Resolution', code, values: [{ch, name, v}] }.
 * Multi-channel products (multi-sensor, bi-spectrum) have one value per channel; channel 0 ("Com")
 * holds values common to all channels.
 */
function flattenSpec(spec) {
  const out = [];
  if (!spec || !Array.isArray(spec.Data)) return out;
  const walk = (nodes, path) => {
    for (const n of nodes || []) {
      const p = [...path, clean(n.Name) || ''];
      const values = (n.Channels || [])
        .map((c) => ({ ch: c.ChannelNo, name: c.ChannelName, v: c.Value == null ? null : String(c.Value) }))
        .filter((x) => x.v != null && clean(x.v) != null)
        .sort((a, b) => a.ch - b.ch);
      if (values.length) out.push({ path: p.join(' > '), code: n.SpecCode, values });
      if (n.Children && n.Children.length) walk(n.Children, p);
    }
  };
  walk(spec.Data, []);
  return out;
}

class Specs {
  constructor(entries) {
    this.entries = entries;
    this.primary = null; // channel used for per-channel values (multi-sensor / bi-spectrum)
  }
  /** All entries whose path matches the regex. */
  all(re) { return this.entries.filter((e) => re.test(e.path)); }
  /** Value of an entry for the primary channel, else the common value, else the first channel's. */
  val(e) {
    if (!e) return null;
    const pick = (ch) => e.values.find((x) => x.ch === ch);
    const v = (this.primary != null && pick(this.primary)) || pick(0) || e.values[0];
    return v ? v.v : null;
  }
  /** Value of the first matching entry that has one. */
  get(re) {
    for (const e of this.entries) {
      if (!re.test(e.path)) continue;
      const v = this.val(e);
      if (clean(v)) return v;
    }
    return null;
  }
  /** All raw values (all channels) of all matching entries. */
  values(re) {
    const out = [];
    for (const e of this.entries) if (re.test(e.path)) for (const v of e.values) out.push(v.v);
    return out;
  }
}

const leafOf = (e) => e.path.split(' > ').pop();
const uniq = (a) => [...new Set(a.filter((x) => x != null && x !== ''))];

// ---------------------------------------------------------------------------------------------
// Category mapping
// ---------------------------------------------------------------------------------------------
function filterLabels(info, prefix) {
  return (info.filterList || []).filter((f) => f.filterCode && f.filterCode.startsWith(prefix)).map((f) => f.label || f.value);
}

/** Map Hanwha's "Camera Type" filter tags (and the title as a fallback) to the shared categories. */
function cameraCategory(info) {
  const types = filterLabels(info, 'NW-SPCD072004').map((s) => s.toLowerCase());
  const title = `${info.productName} ${info.subTitle || ''}`.toLowerCase();
  const has = (t) => types.includes(t);
  if (/\bintercom\b/.test(title)) return null; // intercoms are out of scope
  if (has('explosion proof') || /explosion[- ]proof/.test(title)) return 'specialty';
  if (has('thermal') || has('bi-spectrum') || /thermal|bi-spectrum/.test(title)) return 'thermal';
  if (has('multi directional') || /multi[- ]?(sensor|directional)/.test(title)) return 'multisensor';
  if (has('fisheye') || has('panoramic') || /fisheye|panoram|360°|180°/.test(title)) return 'panoramic';
  if (/\bmobile\b|onboard|on-board/.test(title)) return 'specialty';
  if (has('ptz')) return 'ptz';
  if (has('positioning')) return 'specialty';
  if (has('remote head') || /remote[- ]head|doorjamb|pinhole|covert|\bmodules?\b/.test(title)) return 'modular';
  if (has('corner') || has('bcr') || has('intercom & wall mount')) return 'specialty';
  if (has('flateye') || /flateye|turret/.test(title)) return 'turret';
  if (has('bullet')) return 'bullet';
  if (has('dome') || has('flush')) return 'dome';
  if (has('box')) return 'box';
  if (/\bptz\b/.test(title)) return 'ptz';
  if (/bullet/.test(title)) return 'bullet';
  if (/dome/.test(title)) return 'dome';
  if (/\bbox\b|zoom camera/.test(title)) return 'box';
  return 'specialty';
}

// ---------------------------------------------------------------------------------------------
// Spec normalization: cameras
// ---------------------------------------------------------------------------------------------
const RES_RE = /(\d{3,5})\s*[x×*]\s*(\d{3,5})/g;

function maxResolution(values) {
  let best = null;
  for (const v of values) {
    if (!v) continue;
    for (const m of String(v).matchAll(RES_RE)) {
      const w = +m[1];
      const h = +m[2];
      if (!best || w * h > best.w * best.h) best = { w, h };
    }
  }
  return best;
}

/**
 * Max. resolution, and pick the "primary" channel: for multi-channel products, the channel with the
 * highest resolution (e.g. the 4K sensors of a multi-sensor + PTZ combo, or the visible sensor of a
 * bi-spectrum camera). Per-channel values (lens, fps...) are then read from that channel.
 */
function resolutionAndPrimary(sp) {
  let entries = sp.all(/^Video > Resolution$/i);
  if (!entries.length) entries = sp.all(/^Video > Resolution\b|^Video > .*Resolution/i);
  let best = null;
  for (const e of entries) {
    for (const v of e.values) {
      const r = maxResolution([v.v]);
      if (r && (!best || r.w * r.h > best.r.w * best.r.h)) best = { ch: v.ch, r };
    }
  }
  if (best) sp.primary = best.ch;
  return best ? best.r : null;
}

/**
 * Megapixels: the vendor's own figure (single "xMP" in the subtitle, else the "Max. Resolution" filter tag)
 * when it agrees with the max. resolution; some filter tags are wrong (e.g. "2MP" on 4K PTZs) and some
 * subtitles name a secondary sensor ("4K 4Ch PTRZ + 2MP PTZ"). Otherwise computed from the resolution.
 */
function mpFrom(info, res) {
  const computed = res ? (res.w * res.h) / 1e6 : null;
  const fits = (v, tol) => computed == null || Math.abs(v - computed) / computed <= tol;
  const mps = [...(info.subTitle || '').matchAll(/(\d+(?:\.\d+)?)\s*MP\b/gi)];
  if (mps.length === 1 && fits(Number(mps[0][1]), 0.5)) return Number(mps[0][1]);
  for (const l of filterLabels(info, 'NW-SPCD072005')) {
    const m = /^(\d+(?:\.\d+)?)\s*MP$/i.exec(l);
    if (m && fits(Number(m[1]), 0.35)) return Number(m[1]);
  }
  if (computed != null) return computed < 2 ? Math.round(computed * 10) / 10 : Math.round(computed);
  for (const l of filterLabels(info, 'NW-SPCD072005')) {
    const m = /^(\d+(?:\.\d+)?)\s*MP$/i.exec(l);
    if (m) return Number(m[1]);
  }
  return mps.length === 1 ? Number(mps[0][1]) : null;
}

function parseFps(sp) {
  const es = sp.all(/Max\.? ?Frame ?rate/i);
  if (!es.length) return null;
  // Prefer the H.265/H.264 row, then any row that is not MJPEG ("Others" only as a last resort).
  const pick = es.find((e) => /H\.26[45]/i.test(e.path)) || es.find((e) => !/MJPEG|Others/i.test(e.path)) || es[0];
  const v = String(sp.val(pick) || '');
  const m = /(\d+(?:\.\d+)?)\s*fps/i.exec(v) || /(\d+(?:\.\d+)?)/.exec(v.replace(/H\.26[45]|\d+\s*Hz|\d+\s*MP/gi, ''));
  return m ? Number(m[1]) : null;
}

function parseCodecs(sp) {
  const v = sp.values(/Video Compression|Compression > Video|^Network > Compression$/i).join(' ');
  const out = [];
  const add = (c) => { if (!out.includes(c)) out.push(c); };
  if (/H\.?265|HEVC/i.test(v)) add('H.265');
  if (/H\.?264|AVC/i.test(v)) add('H.264');
  if (/MJPEG|M-JPEG|Motion JPEG/i.test(v)) add('MJPEG');
  if (/MPEG-?4/i.test(v)) add('MPEG-4');
  if (/\bAV1\b/i.test(v)) add('AV1');
  return out.length ? out : null;
}

function parseSmartCodec(sp, info) {
  const v = clean(sp.get(/Smart Codec|WiseStream/i)) || '';
  const ver = /WiseStream\s*(IV|I{1,3})\b/i.exec(v);
  if (ver) return `WiseStream ${ver[1].toUpperCase()}`;
  const f = filterLabels(info, 'NW-SPCD072016').map(clean).find((x) => /WiseStream\s*(IV|I{1,3})\b/i.test(x));
  if (f) return f;
  if (/WiseStream/i.test(v)) return /AI/i.test(v) ? 'WiseStream (based on AI engine)' : 'WiseStream';
  return null;
}

function parseIr(sp) {
  let e = sp.all(/Viewable Length > IR$|IR Viewable Length|IR Distance|IR Range/i)[0];
  if (!e) {
    const lightType = sp.get(/Light Type/i) || '';
    const e2 = sp.all(/Light Viewable Length$/i)[0];
    if (e2 && /\bIR\b/i.test(lightType)) e = e2;
  }
  if (!e) return {};
  const raw = clean(stripImperial(sp.val(e)));
  if (!raw) return {};
  const ms = [...raw.matchAll(/(\d+(?:\.\d+)?)\s*m\b/gi)].map((m) => Number(m[1]));
  return { irRange: ms.length ? Math.max(...ms) : undefined, ir: short(raw) };
}

function parseLowLight(sp) {
  const parts = [];
  for (const e of sp.all(/Min\.? ?Illumination/i)) {
    const leaf = leafOf(e);
    let label = '';
    if (/^Colou?r/i.test(leaf)) label = 'Color';
    else if (/^(BW|B\/W|Black)/i.test(leaf)) label = 'B/W';
    else if (!/Min\.? ?Illumination/i.test(leaf)) label = leaf;
    let v = clean(sp.val(e));
    if (!v) continue;
    if (/^[\d.]+$/.test(v)) v += ' lux';
    parts.push(label ? `${label}: ${v}` : v);
  }
  return parts.length ? short(parts.join(', ')) : null;
}

function parseLens(sp) {
  let focal = clean(sp.get(/^Lens > Focal Length/i));
  if (!focal) return null;
  let s = /mm/i.test(focal) ? focal : `${focal} mm`;
  let zoom = clean(sp.get(/Zoom Ratio > Optical|^Lens > Zoom Ratio$/i));
  if (zoom) zoom = zoom.replace(/\s*optical\s*/i, '').replace(/^(\d+(?:\.\d+)?)$/, '$1x');
  if (zoom && !/^1(\.0)?x$/i.test(zoom)) s += ` (${zoom} optical)`;
  const fw = clean(sp.get(/Aperture.*> Wide$|^Lens > Max\.? Aperture Ratio[^>]*$/i));
  const ft = clean(sp.get(/Aperture.*> Tele$/i));
  if (fw) s += `, F${fw.replace(/^F\s*/i, '')}${ft && ft !== fw ? '~F' + ft.replace(/^F\s*/i, '') : ''}`;
  const lt = clean(sp.get(/^Lens > Lens Type/i));
  const fc = clean(sp.get(/^Lens > Focus Control/i));
  if (lt) s += `, ${lt}`;
  if (fc && s.length + fc.length + 2 <= MAX_STR) s += `, ${fc}`;
  return short(s);
}

function parseFov(sp) {
  const h = clean(sp.get(/Field of View > Horizontal/i));
  const v = clean(sp.get(/Field of View > Vertical/i));
  if (h) return short(`Horizontal ${h}${v ? `, Vertical ${v}` : ''}`);
  const any = clean(sp.get(/Field of View/i));
  return any ? short(any) : null;
}

function parseWdr(sp) {
  const v = clean(sp.get(/Wide Dynamic Range/i));
  if (!v) return null;
  if (/^\d+(\.\d+)?$/.test(v)) return `WDR, ${v} dB`;
  return short(v.replace(/(\d)\s*dB/gi, '$1 dB'));
}

function parseAnalytics(sp) {
  const objs = clean(sp.get(/Classified Object Type/i));
  const bi = clean(sp.get(/Business Intelligence > Based on AI/i));
  const ai = clean(sp.get(/Analytics Events > Based on AI/i));
  const normal = clean(sp.get(/Analytics Events > Normal|^Analytics > Analytics Events$|Video Analytics|^Analytics > Advanced Analytics/i));
  let s = null;
  if (objs) s = `AI: ${objs}${bi ? `; ${bi}` : ''}`;
  else if (ai) s = `AI: ${ai}`;
  else if (normal) s = normal;
  return s ? short(s) : null;
}

function parseAudio(sp) {
  const ai = clean(sp.get(/^Operational > Audio In$|Audio > Input|^Audio In/i));
  const ao = clean(sp.get(/^Operational > Audio Out$|Audio > Output|^Audio Out/i));
  if (!ai && !ao) return null;
  return short([ai && `In: ${ai}`, ao && `Out: ${ao}`].filter(Boolean).join(', '));
}

function parseIo(sp) {
  const main = clean(sp.get(/Alarm Interface > In\/Out|Alarm I\/O$|^Interface > Alarm$/i));
  const other = clean(sp.get(/Alarm Interface > Others/i));
  if (main) return short(other && !/I\/O box|optional/i.test(other) ? `${main}, ${other}` : main);
  return other ? short(other) : null;
}

function parseEdge(sp) {
  const es = sp.all(/Edge Storage|Memory Slot|On ?board storage/i);
  const e = es.find((x) => !/OnCloud/i.test(x.path)) || es[0];
  if (!e) return null;
  const v = clean(String(sp.val(e) || '').replace(/\s\*.*$/s, ''));
  if (!v) return null;
  const leaf = leafOf(e);
  return short(/Edge Storage/i.test(leaf) ? v : `${leaf}: ${v}`);
}

function maxWatts(values) {
  let best = null;
  for (const v of values) {
    const s = String(v || '');
    let ms = [...s.matchAll(/Max\.?\s*:?\s*(\d+(?:\.\d+)?)\s*W\b/gi)];
    if (!ms.length) ms = [...s.matchAll(/(\d+(?:\.\d+)?)\s*W\b/g)];
    for (const m of ms) if (best == null || Number(m[1]) > best) best = Number(m[1]);
  }
  return best;
}

function parsePower(sp) {
  const v = clean(sp.get(/Input Voltage|Power Input|Power Source|Power Supply|^Environmental & Electrical > Power$/i));
  const w = maxWatts(sp.values(/Power Consumption/i));
  if (!v && w == null) return null;
  return short([v, w != null && `max. ${w} W`].filter(Boolean).join(', '));
}

function parseProtection(sp, info) {
  const text = [
    ...sp.values(/Environment|Ingress|Vandal|Protection|Certifications|Rating|HazLoc/i),
    ...filterLabels(info, 'NW-SPCD072011'),
    ...filterLabels(info, 'NW-SPCD072012'),
  ].join(' ; ');
  const out = [];
  const add = (x) => { if (!out.includes(x)) out.push(x); };
  for (const m of text.matchAll(/\bIP\s?(6K9K|\d{2}K?|\dX)\b/g)) add(`IP${m[1]}`);
  for (const m of text.matchAll(/\bIK\s?(\d{2}\+?)/g)) add(`IK${m[1]}`);
  for (const m of text.matchAll(/NEMA\s*(?:250\s*)?(?:type\s*)?(4X|6P|4|6)\b/gi)) add(`NEMA ${m[1].toUpperCase()}`);
  if (/\bATEX\b/.test(text)) add('ATEX');
  if (/\bIECEx\b/.test(text)) add('IECEx');
  if (/Class\s*I,?\s*Div(ision)?\.?\s*[12]|Division 2/i.test(text)) add('Class I Div 2');
  if (/MIL-STD-810/i.test(text)) add('MIL-STD-810');
  const order = (s) => (s.startsWith('IP') ? 0 : s.startsWith('IK') ? 1 : s.startsWith('NEMA') ? 2 : 3);
  out.sort((a, b) => order(a) - order(b));
  return out.length ? out : null;
}

function parseTemp(sp) {
  const v = clean(sp.get(/Operating Condition > Temperature|Operating Temperature|^Environmental > Temperature/i));
  return v ? short(metric(v)) : null;
}

function parseDims(sp) {
  const v = clean(sp.get(/Product Dimensions|^Mechanical > Dimensions?\b|Dimension \(/i));
  return v ? short(metric(v)) : null;
}

function parseWeight(sp) {
  const v = clean(sp.get(/Product Weight|^Mechanical > Weight\b/i));
  return v ? short(metric(v)) : null;
}

function parseSensor(sp) {
  const sizeE = sp.all(/Imaging Device > Size/i)[0];
  const typeE = sp.all(/Imaging Device > Type/i)[0];
  const chans = uniq([...(sizeE ? sizeE.values : []), ...(typeE ? typeE.values : [])].map((v) => v.ch));
  const at = (e, ch) => {
    if (!e) return null;
    const v = e.values.find((x) => x.ch === ch) || e.values.find((x) => x.ch === 0);
    return v ? clean(v.v) : null;
  };
  const parts = uniq(
    (chans.length > 1 ? chans.filter((c) => c !== 0) : chans).map((ch) => [at(sizeE, ch), at(typeE, ch)].filter(Boolean).join(' '))
  );
  if (parts.length) return short(parts.join(' + '));
  const any = clean(sp.get(/Imaging Device|Image Sensor|Sensor Type/i));
  return any ? short(any) : null;
}

function cameraSpecs(sp, info, bullets = []) {
  let res = resolutionAndPrimary(sp);
  // A few older models have no spec table online; their feature bullets state the basics.
  if (!res) res = maxResolution(bullets.filter((b) => /resolution|megapixel|\d\s*MP\b/i.test(b)));
  const specs = {
    resolution: res ? `${res.w}x${res.h}` : null,
    mp: mpFrom(info, res),
    sensor: parseSensor(sp),
    lens: parseLens(sp),
    fov: parseFov(sp),
    maxFps: parseFps(sp),
    codecs: parseCodecs(sp),
    smartCodec: parseSmartCodec(sp, info),
    wdr: parseWdr(sp),
    ...parseIr(sp),
    lowLight: parseLowLight(sp),
    analytics: parseAnalytics(sp),
    audio: parseAudio(sp),
    io: parseIo(sp),
    edgeStorage: parseEdge(sp),
    power: parsePower(sp),
    protection: parseProtection(sp, info),
    temp: parseTemp(sp),
    dimensions: parseDims(sp),
    weight: parseWeight(sp),
  };
  if (!sp.entries.length && bullets.length) Object.assign(specs, specsFromBullets(bullets, specs));
  return prune(specs);
}

/** Fallback for products without a spec table: values stated in the vendor's feature bullets. */
function specsFromBullets(bullets, have) {
  const t = bullets.join(' | ');
  const out = {};
  let m;
  if (have.maxFps == null && (m = /(\d+(?:\.\d+)?)\s*fps/i.exec(t))) out.maxFps = Number(m[1]);
  if (have.codecs == null) {
    const c = [];
    if (/H\.?265/i.test(t)) c.push('H.265');
    if (/H\.?264/i.test(t)) c.push('H.264');
    if (/MJPEG/i.test(t)) c.push('MJPEG');
    if (c.length) out.codecs = c;
  }
  if (have.smartCodec == null && (m = /WiseStream\s*(IV|I{1,3})?/i.exec(t.replace(/\u2161/g, 'II').replace(/\u2162/g, 'III'))))
    out.smartCodec = `WiseStream${m[1] ? ' ' + m[1].toUpperCase() : ''}`;
  if (have.wdr == null && (m = /WDR\s*\(?\s*(\d+)\s*dB/i.exec(t))) out.wdr = `WDR, ${m[1]} dB`;
  if (have.protection == null) {
    // only unconditional statements ("IP66, IK10, PoE"), not "IP66 (with housing ...)"
    const b = bullets.filter((x) => /\b(IP\d{2}|IK\d{2})\b/.test(x) && !/\bwith\b/i.test(x)).join(' ');
    const p = [...new Set([...b.matchAll(/\b(IP\d{2}|IK\d{2}|NEMA ?4X)\b/g)].map((x) => x[1].replace(/NEMA ?/, 'NEMA ')))];
    if (p.length) out.protection = p;
  }
  if (have.irRange == null && (m = /IR[^|]{0,30}?(\d+(?:\.\d+)?)\s*m\b/i.exec(t))) {
    out.irRange = Number(m[1]);
    out.ir = `${m[1]} m`;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Spec normalization: recorders
// ---------------------------------------------------------------------------------------------
function recorderSpecs(sp, info) {
  const title = `${info.productName} ${info.subTitle || ''}`;

  // Channels: NVR "Network camera > Inputs" ("Max. 64CH"; DVR: "Additional 2CH (Up to 10CH)"),
  // BLAZE "Available Channels", then the "xxCH" filter tag, then the title.
  let channels = null;
  const inputs = clean(sp.get(/Network camera > Inputs|Available Channels/i));
  if (inputs) {
    const upTo = /Up to\s*(\d+)\s*(?:CH|channels?)/i.exec(inputs);
    channels = upTo ? Number(upTo[1]) : num(inputs);
  }
  if (!channels) {
    const f = filterLabels(info, '').find((l) => /^\d+\s*CH$/i.test(l));
    if (f) channels = num(f);
  }
  if (!channels) {
    const m = /(\d+)\s*-?\s*(?:CH|Channel)/i.exec(title);
    if (m) channels = Number(m[1]);
  }

  // Recording (input) bandwidth: highest Mbps figure of the recording-bandwidth row.
  const mbps = (vals) => {
    let best = null;
    for (const v of vals) {
      for (const m of String(v || '').matchAll(/(\d+(?:\.\d+)?)\s*(Mbps|Gbps)/gi)) {
        const x = m[2].toLowerCase() === 'gbps' ? Number(m[1]) * 1000 : Number(m[1]);
        if (best == null || x > best) best = x;
      }
    }
    return best;
  };
  let bw = mbps(sp.values(/Input Bandwidth|Recording Bandwidth|Recording Rate$|Record > Bandwidth/i));
  if (bw == null) bw = mbps(sp.values(/Transmission Bandwidth/i));

  // Drive bays and capacity: "SATA 16ea(Max. 160TB, Non-RAID mode)", BLAZE "Data Drive Bays: SATA 16ea".
  const slot = clean(sp.get(/HDD Slot|Data Drive Bays|HDD Bays/i));
  let hddBays = null;
  if (slot) {
    const m = /(\d+)\s*(?:ea|bays?|slots?|x\b)/i.exec(slot);
    if (m) hddBays = Number(m[1]);
  }
  const tb = (s) => {
    const m = s && /(\d+(?:\.\d+)?)\s*TB/i.exec(s);
    return m ? Number(m[1]) : null;
  };
  const perDisk = tb(clean(sp.get(/Supported HDD|HDD Capacity/i)));
  const maxIn = slot && /Max\.?\s*(\d+(?:\.\d+)?)\s*TB/i.exec(slot);
  const total = (maxIn && Number(maxIn[1])) || tb(clean(sp.get(/Data Storage|Max\.? Storage|Total Storage/i)));
  let maxStorage = null;
  if (hddBays && perDisk) {
    maxStorage = `${hddBays} x ${perDisk} TB`;
    if (total && total !== hddBays * perDisk) maxStorage += ` (max. ${total} TB)`;
  } else if (total) maxStorage = `${total} TB`;

  let raid = clean(sp.get(/RAID/i));
  if (raid && /^\d/.test(raid)) raid = `RAID ${raid}`;

  let poePorts = null;
  // PoE ports: "RJ-45(PoE+) x 4", "PoE+ RJ-45 8EA (LAN, 10/100)", "RJ-45(LAN, 10/100) 4ea (Support PoE/PoE+)",
  // BLAZE "8 x PoE RJ-45(10/100Mbps)". Only segments (split at commas outside brackets) that mention PoE.
  outer: for (const v of sp.values(/Ethernet|Network Interface|PoE Ports?$/i)) {
    for (const seg of String(v).split(/,(?![^()]*\))/)) {
      if (!/PoE/i.test(seg)) continue;
      const m = /(\d+)\s*x\s*PoE/i.exec(seg) || /PoE\+?\)?\s*x\s*(\d+)/i.exec(seg) || /(\d+)\s*ea\b/i.exec(seg);
      if (m) { poePorts = Number(m[1]); break outer; }
    }
  }

  // Video outputs
  let videoOut = clean(sp.get(/Decoding > Video Outputs/i));
  if (!videoOut) {
    const count = (re) => {
      const v = clean(sp.get(re));
      if (!v || /reserved/i.test(v)) return null;
      const m = /(\d+)\s*EA\b/i.exec(v) || /^(\d)\s*(?:x\b|$)/i.exec(v);
      return m ? Number(m[1]) : 1;
    };
    const res = maxResolution(sp.values(/Local Display|Interface > HDMI/i));
    const parts = [];
    const hdmi = count(/^Interface > HDMI/i);
    if (hdmi) parts.push(`${hdmi} x HDMI${res ? ` (up to ${res.w}x${res.h})` : ''}`);
    const dp = count(/^Interface > DP/i);
    if (dp) parts.push(`${dp} x DP`);
    const vga = count(/^Interface > VGA/i);
    if (vga) parts.push(`${vga} x VGA`);
    videoOut = parts.length ? parts.join(', ') : clean(sp.get(/Local Display/i));
  }

  return prune({
    channels: channels || null,
    bandwidthIn: bw != null ? `${bw} Mbps` : null,
    hddBays,
    maxStorage,
    raid: short(raid),
    poePorts,
    videoOut: short(videoOut),
    decoding: short(sp.get(/Decoding > Resolution|Live > Resolution|Decoding Performance/i)),
    power: parsePower(sp),
    temp: parseTemp(sp),
    dimensions: parseDims(sp),
    weight: parseWeight(sp),
  });
}

function prune(o) {
  const out = {};
  for (const [k, v] of Object.entries(o)) {
    if (v == null) continue;
    if (Array.isArray(v) && !v.length) continue;
    if (typeof v === 'number' && !Number.isFinite(v)) continue;
    out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Product assembly
// ---------------------------------------------------------------------------------------------
function seriesOf(info, kind) {
  if (kind === 'camera') {
    const s = filterLabels(info, 'NW-SPCD072001')[0];
    if (s && /^[A-Z]$/.test(s)) return `${s} Series`;
    return null;
  }
  const t = filterLabels(info, 'V').find((l) => /^(BLAZE|NVR|Appliance|DVR)$/i.test(l));
  if (/^BLAZE$/i.test(t || '')) return 'BLAZE';
  return null;
}

function buildProduct(doc, listItem, kind) {
  const pd = doc.findKey('productDetailData');
  if (!pd || !pd.productDetailData) throw new Error('productDetailData not found');
  const d = pd.productDetailData;
  const info = d.information || {};
  const statuses = (info.status || []).filter(Boolean).map(String);
  const discontinued = statuses.some((s) => /discontinued|eol|end of life/i.test(s));

  let spec = doc.ref(d.spec);
  if (typeof spec === 'string') { try { spec = JSON.parse(spec); } catch (_) { spec = null; } }
  const sp = new Specs(flattenSpec(spec));

  const model = clean(info.productName) || listItem.name;
  const urlCode = info.urlCode || listItem.urlCode || model;
  const sub = clean(info.subTitle) || clean(listItem.subTitle);

  let category;
  if (kind === 'recorder') category = 'nvr';
  else category = cameraCategory({ ...info, productName: model, subTitle: sub });

  const images = (info.images || [])
    .filter((x) => x && x.filePath && /\.(png|jpe?g|webp)$/i.test(x.filePath) && x.isInUse !== false)
    .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
  const image = (images[0] && images[0].filePath) || listItem.thumbnailUrl || null;

  const ds = (d.assets || []).filter((a) => a && /datasheet/i.test(a.category || '') && a.filePath && a.isInUse !== false);
  const dsEn = ds.find((a) => /_EN_/i.test(a.filePath)) || ds[0];

  let featureHtml = doc.ref(info.feature);
  if (Array.isArray(featureHtml)) featureHtml = featureHtml.map((x) => doc.ref(x)).join('\n');
  let bullets = htmlBullets(featureHtml);
  if (!bullets.length && Array.isArray(listItem.features)) {
    bullets = htmlBullets(listItem.features.map((x) => doc.ref(x) || '').join('\n'));
  }
  let hl = info.highlight;
  if (typeof hl === 'string') { try { hl = JSON.parse(hl); } catch (_) { hl = null; } }
  const keyFacts = Array.isArray(hl)
    ? hl.map((h) => clean(h && h.LabelName) && clean(h.FeatureValue) && `${clean(h.LabelName)}: ${clean(h.FeatureValue)}`).filter(Boolean)
    : [];

  let overview = doc.ref(info.overview);
  overview = typeof overview === 'string' ? clean(overview) : null;
  // The page has no prose description; use the vendor's subtitle plus its key-fact badges (if any).
  let desc = sub ? `${model} — ${sub}.` : null;
  if (desc && keyFacts.length) desc += ` ${keyFacts.join('; ')}.`;
  if (overview) desc = short(overview, 300);
  const highlights = (bullets.length ? bullets : keyFacts).slice(0, 5).map((s) => short(s)).filter(Boolean);

  const warrantyText = [...bullets, ...keyFacts].find((s) => /warrant/i.test(s));
  const warranty = warrantyText ? short(warrantyText) : null;

  const specs = kind === 'recorder' ? recorderSpecs(sp, info) : cameraSpecs(sp, info, bullets);

  return {
    product: {
      id: `${BRAND}:${String(urlCode).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
      brand: BRAND,
      model,
      name: sub ? `${model} ${sub}` : model,
      category,
      series: seriesOf(info, kind),
      url: `${ORIGIN}/${REGION}/products/product-details/${encodeURIComponent(urlCode)}`,
      image,
      datasheet: dsEn ? dsEn.filePath : null,
      desc,
      highlights,
      warranty,
      discontinued,
      specs,
    },
    skipReason: category == null ? 'out of scope (intercom)' : discontinued ? 'discontinued' : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------------------------
async function fetchListing(http, list, log) {
  const items = [];
  const seen = new Set();
  let pages = 1;
  for (let page = 1; page <= pages; page++) {
    const url = `${ORIGIN}/${REGION}/products/${list.slug}${page > 1 ? `?page=${page}` : ''}`;
    const doc = await getRsc(http, url);
    const holder = doc.findKey('sourceProducts');
    const src = holder && Array.isArray(holder.sourceProducts) ? holder.sourceProducts : [];
    if (page === 1) {
      const ld = doc.jsonLd('ItemList');
      const total = ld && Number(ld.numberOfItems);
      if (total && src.length) pages = Math.ceil(total / src.length);
      log(`${list.slug}: ${total || '?'} products on ${pages} page(s)`);
    }
    if (!src.length) break;
    let added = 0;
    for (const p of src) {
      const code = p.urlCode || p.name;
      if (!code || seen.has(code)) continue;
      seen.add(code);
      added++;
      items.push({
        name: p.name,
        urlCode: code,
        subTitle: p.subTitle,
        thumbnailUrl: p.thumbnailUrl,
        status: p.status,
        features: (p.features || []).map((f) => doc.ref(f)),
        kind: list.kind,
      });
    }
    if (!added) break;
  }
  return items;
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------
async function fetchCatalog({ fetch = globalThis.fetch, log = () => {}, delayMs = 350, limit = Infinity } = {}) {
  if (typeof fetch !== 'function') throw new Error('fetch is not available');
  const http = makeHttp(fetch, delayMs, log);
  const t0 = Date.now();

  await checkRobots(http, LISTS.map((l) => `/${REGION}/products/${l.slug}`).concat([`/${REGION}/products/product-details/X`]), log);

  let items = [];
  for (const list of LISTS) {
    try {
      const got = await fetchListing(http, list, log);
      items.push(...got);
    } catch (e) {
      log(`! listing ${list.slug} failed: ${e.message}`);
      if (e.status === 403) throw new Error(`Blocked by ${ORIGIN} (HTTP 403) - stopping`);
    }
  }
  const before = items.length;
  items = items.filter((it) => !(it.status || []).some((s) => /discontinued/i.test(String(s))));
  if (items.length < before) log(`skipped ${before - items.length} discontinued in listing`);
  if (Number.isFinite(limit)) items = items.slice(0, Math.max(0, limit));
  log(`fetching ${items.length} product pages…`);

  const products = [];
  const skipped = [];
  let done = 0;
  let blocked = false;
  let next = 0;
  const worker = async () => {
    while (next < items.length && !blocked) {
      const it = items[next++];
      const url = `${ORIGIN}/${REGION}/products/product-details/${encodeURIComponent(it.urlCode)}`;
      try {
        const doc = await getRsc(http, url);
        const { product, skipReason } = buildProduct(doc, it, it.kind);
        if (skipReason) skipped.push(`${product.model}: ${skipReason}`);
        else products.push(product);
      } catch (e) {
        skipped.push(`${it.name}: ${e.message}`);
        log(`! ${it.name}: ${e.message}`);
        if (e.status === 403 || e.status === 429) { blocked = true; log('! site is refusing requests - stopping'); }
      }
      done++;
      if (done % 10 === 0 || done === items.length) log(`  ${done}/${items.length} product pages`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length || 1) }, worker));

  const order = ['dome', 'bullet', 'turret', 'box', 'ptz', 'panoramic', 'multisensor', 'thermal', 'modular', 'specialty', 'nvr'];
  products.sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || a.model.localeCompare(b.model));
  if (skipped.length) log(`skipped ${skipped.length}: ${skipped.join('; ')}`);
  log(`done: ${products.length} products, ${http.count()} requests, ${Math.round((Date.now() - t0) / 1000)} s`);

  return {
    brand: BRAND,
    brandName: BRAND_NAME,
    source: LISTS.map((l) => `${ORIGIN}/${REGION}/products/${l.slug}`).join(' ; '),
    fetchedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    info: INFO,
    products,
  };
}

module.exports = { fetchCatalog };

if (require.main === module) {
  const path = require('path');
  const fs = require('fs');
  const args = process.argv.slice(2);
  const li = args.indexOf('--limit');
  const limit = li >= 0 ? Number(args[li + 1]) : Infinity;
  const out = path.join(__dirname, '..', 'data', `${BRAND}.json`);
  fetchCatalog({ log: (m) => console.log(m), limit })
    .then((data) => {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(data, null, 2) + '\n');
      const byCat = {};
      for (const p of data.products) byCat[p.category] = (byCat[p.category] || 0) + 1;
      console.log(`wrote ${out}: ${data.products.length} products`, byCat);
    })
    .catch((e) => {
      console.error('failed:', e.message);
      process.exit(1);
    });
}
