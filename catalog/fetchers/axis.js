'use strict';
/**
 * Axis Communications catalog fetcher (CCTV Storage Planner).
 *
 * Sources, all on www.axis.com (see catalog/SCHEMA.md for the output contract):
 *  1. Category and series pages (/products/<category>, /products/axis-<xx>-series): the current
 *     line-up as shown on axis.com (product "nav cards"). The category a product is listed under
 *     decides its catalog category. Discontinued products are not listed there; product pages
 *     that redirect to /support (discontinued) are skipped as well.
 *  2. The static data file used by the Axis product selector (/app/tim/ps/products.json, found via
 *     /support/tools/product-selector): structured specs for every product variant.
 *  3. Each product page: name, tagline, highlights, photo, datasheet link, the spec table
 *     (fallback when a value is missing from 2.) and the list of included analytics.
 *  4. Support pages (warranty, support, RMA, device software, contact) for the brand info block.
 *
 * Only Node built-ins and node-html-parser. Requests are sequential with `delayMs` between them,
 * honest User-Agent, robots.txt respected.
 */

const { parse } = require('node-html-parser');

const BASE = 'https://www.axis.com';
const UA = 'CCTVStoragePlanner/1.0 (product catalog)';
const ROBOTS_TOKEN = 'cctvstorageplanner';
const PRODUCT_SELECTOR_PAGE = `${BASE}/support/tools/product-selector`;
const PRODUCT_SELECTOR_DATA = `${BASE}/app/tim/ps/products.json`;
const MAX_STR = 120;

// Axis category pages -> internal tag. Order of TAG_PRIORITY decides the category when a
// product is listed under several pages (e.g. an onboard dome, a thermal PTZ).
const CATEGORY_PAGES = [
  ['explosion-protected-cameras', 'ex'],
  ['thermal-cameras', 'thermal'],
  ['bispectral-cameras', 'thermal'],
  ['modular-cameras', 'modular'],
  ['onboard-cameras', 'onboard'],
  ['corner-cameras', 'corner'],
  ['multisensor-cameras', 'multisensor'],
  ['multidirectional-cameras', 'multisensor'],
  ['multidirectional-cameras-with-ptz', 'multisensor'],
  ['single-sensor-cameras', 'panoramic'],
  ['panoramic-cameras', 'panoramic'],
  ['ptz-cameras', 'ptz'],
  ['dome-cameras', 'dome'],
  ['bullet-cameras', 'bullet'],
  ['box-cameras', 'box'],
  ['traffic-cameras-and-radars', 'traffic'],
  ['video-recorders', 'nvr'],
];
const TAG_PRIORITY = ['ex', 'thermal', 'modular', 'onboard', 'corner', 'multisensor', 'panoramic',
  'ptz', 'dome', 'bullet', 'box', 'nvr', 'traffic'];
const TAG_TO_CATEGORY = {
  ex: 'specialty', thermal: 'thermal', modular: 'modular', onboard: 'specialty', corner: 'specialty',
  multisensor: 'multisensor', panoramic: 'panoramic', ptz: 'ptz', dome: 'dome', bullet: 'bullet',
  box: 'box', nvr: 'nvr', traffic: 'specialty',
};
// Top-level pages checked only to report new Axis categories this fetcher does not map yet.
const OVERVIEW_PAGES = ['network-cameras', 'storage-and-recorders'];
const KNOWN_UNMAPPED = new Set(['canon-network-cameras', 'workstations', 'cloud-storage', 'storage-media']);

// Product-selector (PIA) categories that are in scope.
const PIA_CAMERA_CATS = new Set(['fixed', 'fixeddome', 'ptz', 'thermal', 'cameraEx', 'mainunits',
  'sensorunits', 'thermalsensor']);
const PIA_NVR_CATS = new Set(['recorders2']);

// ---------------------------------------------------------------------------------------------
// small helpers

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => (s == null ? '' : String(s).replace(/\u00a0|&nbsp;/g, ' ').replace(/[\u200b-\u200d\ufeff]/g, '')
  .replace(/\s+/g, ' ').trim());
const clip = (s, max = MAX_STR) => {
  s = clean(s);
  if (!s) return null;
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:/(–-]+$/, '') + '…';
};
const slugify = (s) => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const abs = (u) => {
  if (!u) return null;
  try { return new URL(u, BASE + '/').href; } catch { return null; }
};
const isTrue = (v) => v === true || v === 'true' || v === 1;
const num = (v) => {
  if (v == null || v === '') return null;
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
const fmtNum = (n) => String(Math.round(n * 100) / 100);
const uniq = (arr) => [...new Set(arr.filter((x) => x != null && x !== ''))];

function asArray(v) {
  if (v == null || v === '') return [];
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && /^\s*\[/.test(v)) {
    try { const a = JSON.parse(v); if (Array.isArray(a)) return a; } catch { /* plain string */ }
  }
  return [v];
}
// "50/60" -> 60, "12.5/15" -> 15, "8.3" -> 8.3
const maxOfSlash = (v) => {
  if (v == null || v === '') return null;
  const ns = String(v).split('/').map(num).filter((n) => n != null);
  return ns.length ? Math.max(...ns) : null;
};

// Accessors over the variants (product-selector items) of one product page.
function makeVariantView(items) {
  const props = items.map((it) => it.properties || {});
  const vals = (key) => {
    const seen = new Set(); const out = [];
    for (const p of props) {
      const v = p[key];
      if (v == null || v === '' || (Array.isArray(v) && !v.length)) continue;
      const k = JSON.stringify(v);
      if (!seen.has(k)) { seen.add(k); out.push(v); }
    }
    return out;
  };
  return {
    count: props.length,
    vals,
    strs: (key) => uniq(vals(key).map((v) => clean(Array.isArray(v) ? v.join(', ') : v))),
    flat: (key) => uniq(vals(key).flatMap(asArray).map((x) => clean(x))),
    any: (key) => props.some((p) => isTrue(p[key])),
    max: (key) => { const ns = vals(key).map(num).filter((n) => n != null); return ns.length ? Math.max(...ns) : null; },
    perVariant: (fn) => props.map(fn),
  };
}

// ---------------------------------------------------------------------------------------------
// robots.txt

function parseRobots(txt) {
  const groups = [];
  let cur = null; let lastWasAgent = false;
  for (const raw of String(txt || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase(); const val = m[2].trim();
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase()); lastWasAgent = true; continue;
    }
    lastWasAgent = false;
    if (cur && (key === 'allow' || key === 'disallow') && val) cur.rules.push({ allow: key === 'allow', path: val });
  }
  let chosen = groups.filter((g) => g.agents.some((a) => a !== '*' && ROBOTS_TOKEN.includes(a)));
  if (!chosen.length) chosen = groups.filter((g) => g.agents.includes('*'));
  const rules = chosen.flatMap((g) => g.rules).map((r) => ({
    ...r,
    re: new RegExp('^' + r.path.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$|\$$/, '$')),
  }));
  return {
    allowed(pathAndQuery) {
      let best = null;
      for (const r of rules) {
        if (!r.re.test(pathAndQuery)) continue;
        if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
      }
      return !best || best.allow;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// HTTP client: sequential, paced, robots-aware, stops when the site blocks us

class BlockedError extends Error {}

function createClient({ fetch, log, delayMs }) {
  let lastAt = 0; let robots = null; let blockedStreak = 0; let requests = 0;
  async function pace() {
    const wait = lastAt + delayMs - Date.now();
    if (wait > 0) await sleep(wait);
  }
  async function get(url, { as = 'text', retries = 2, quiet = false } = {}) {
    const u = new URL(url);
    if (robots && u.hostname.endsWith('axis.com') && !robots.allowed(u.pathname + u.search)) {
      log(`robots.txt disallows ${u.pathname}, skipped`);
      return null;
    }
    for (let attempt = 0; ; attempt++) {
      await pace();
      let res;
      try {
        requests++;
        res = await fetch(url, {
          headers: {
            'User-Agent': UA,
            Accept: as === 'json' ? 'application/json' : 'text/html,application/xhtml+xml',
            'Accept-Language': 'en',
          },
        });
      } catch (e) {
        lastAt = Date.now();
        if (attempt < retries) { await sleep(delayMs * 4 * (attempt + 1)); continue; }
        if (!quiet) log(`Network error for ${url}: ${e.message}`);
        return null;
      }
      if (res.ok) {
        try {
          const body = as === 'json' ? await res.json() : await res.text();
          lastAt = Date.now(); blockedStreak = 0;
          return body;
        } catch (e) {
          lastAt = Date.now();
          if (attempt < retries) { await sleep(delayMs * 4 * (attempt + 1)); continue; }
          if (!quiet) log(`Could not read ${url}: ${e.message}`);
          return null;
        }
      }
      lastAt = Date.now();
      if (res.status === 403 || res.status === 429) {
        blockedStreak++;
        log(`HTTP ${res.status} (access refused) for ${url}`);
        if (blockedStreak >= 3) {
          throw new BlockedError('axis.com is refusing automated requests (HTTP 403/429); stopping instead of retrying.');
        }
        return null;
      }
      if (res.status >= 500 && attempt < retries) { await sleep(delayMs * 4 * (attempt + 1)); continue; }
      if (!quiet) log(`HTTP ${res.status} for ${url}`);
      return null;
    }
  }
  return {
    get,
    setRobots(r) { robots = r; },
    get requests() { return requests; },
  };
}

// ---------------------------------------------------------------------------------------------
// Discovery: category pages -> series pages -> product cards

function parseNavCards(html) {
  const root = parse(html);
  const cards = [];
  for (const a of root.querySelectorAll('a.nav-card')) {
    const m = (a.getAttribute('href') || '').match(/^(?:https:\/\/www\.axis\.com)?\/products\/([a-z0-9-]+)\/?$/);
    if (!m) continue;
    const img = a.querySelector('img');
    cards.push({
      slug: m[1],
      deck: a.classList.contains('nav-card--deck'),
      title: clean(a.querySelector('h3')?.text),
      tagline: clean(a.querySelector('.nav-card__tagline')?.text),
      image: img ? abs(img.getAttribute('src')) : null,
    });
  }
  return cards;
}

// Accessory cards that sometimes sit next to cameras (cables, mounts, lenses).
const ACCESSORY_SLUG = /^lens-|-(?:cable|mount|bracket|connector|conn|adapter|adaptor|housing|trim-ring|lens-protector|lens-hood|clip)(?:-|$)/;
// A deck card is followed only if it looks like a series or a camera/recorder sub-category.
const followDeck = (slug) => !/accessor|mount|lens|cable|housing|power|software|license|storage-media/.test(slug)
  && (/-series(-|$)/.test(slug) || /camera|recorder/.test(slug));
const seriesFromSlug = (slug) => {
  const m = slug.match(/^axis-([a-z]{1,3}\d{0,3})-series/);
  return m ? m[1].toUpperCase() : null;
};

async function discover(client, log) {
  const pages = new Map(); // slug -> cards[] | null
  const getCards = async (slug) => {
    if (pages.has(slug)) return pages.get(slug);
    const html = await client.get(`${BASE}/products/${slug}`);
    const cards = html ? parseNavCards(html) : null;
    pages.set(slug, cards);
    return cards;
  };

  for (const top of OVERVIEW_PAGES) {
    const cards = await getCards(top);
    if (!cards) continue;
    const mapped = new Set(CATEGORY_PAGES.map(([s]) => s));
    for (const c of cards) {
      if (c.deck && !mapped.has(c.slug) && !KNOWN_UNMAPPED.has(c.slug)) {
        log(`Note: Axis category "${c.title || c.slug}" (/products/${c.slug}) is not mapped and was not crawled`);
      }
    }
  }

  const products = new Map(); // slug -> { tags:Set, series:Set, card }
  for (const [seed, tag] of CATEGORY_PAGES) {
    log(`Reading category ${seed}…`);
    const stack = [{ slug: seed, depth: 0, series: null }];
    const visited = new Set();
    while (stack.length) {
      const { slug, depth, series } = stack.pop();
      if (visited.has(slug) || depth > 4) continue;
      visited.add(slug);
      const cards = await getCards(slug);
      if (!cards) { if (depth === 0) log(`Category page /products/${slug} not available`); continue; }
      for (const c of cards) {
        if (c.deck) {
          if (followDeck(c.slug)) stack.push({ slug: c.slug, depth: depth + 1, series: seriesFromSlug(c.slug) || series });
          continue;
        }
        if (ACCESSORY_SLUG.test(c.slug)) continue;
        let p = products.get(c.slug);
        if (!p) { p = { slug: c.slug, tags: new Set(), series: new Set(), card: c }; products.set(c.slug, p); }
        p.tags.add(tag);
        if (series) p.series.add(series);
      }
    }
  }
  return products;
}

// ---------------------------------------------------------------------------------------------
// Product selector data (structured specs per variant)

async function loadProductSelectorData(client, log) {
  let dataUrl = PRODUCT_SELECTOR_DATA;
  const page = await client.get(PRODUCT_SELECTOR_PAGE, { quiet: true });
  const m = page && page.match(/<script[^>]+src="([^"]*\/ps\/loader\.js)[^"]*"/);
  if (m) dataUrl = new URL('products.json', abs(m[1])).href;
  log('Downloading Axis product selector data (~10 MB)…');
  const data = await client.get(dataUrl, { as: 'json' });
  const items = Array.isArray(data) ? data : Array.isArray(data?.products) ? data.products : null;
  if (!items) { log('Product selector data not available; using product page spec tables only'); return null; }
  const index = new Map(); // slug -> items[]
  const add = (key, it) => {
    if (!key) return;
    const s = slugify(key);
    if (!index.has(s)) index.set(s, []);
    const arr = index.get(s);
    if (!arr.includes(it)) arr.push(it);
  };
  for (const it of items) {
    const parents = Array.isArray(it.parents) ? it.parents : [];
    const productParent = [...parents].reverse().find((p) => p.type === 'Product');
    add(productParent?.name || it.name, it);
  }
  // secondary keys only where the primary (product name) key is not taken
  for (const it of items) {
    for (const key of [it.name, it.properties?.officialFullName]) {
      const s = key && slugify(key);
      if (s && !index.has(s)) index.set(s, [it]);
    }
  }
  log(`Product selector data: ${items.length} variants (generated ${data.generatedAt || 'n/a'})`);
  return { url: dataUrl, generatedAt: data.generatedAt || null, index };
}

// ---------------------------------------------------------------------------------------------
// Product page

function parseProductPage(html) {
  const root = parse(html);
  const canonical = root.querySelector('link[rel="canonical"]')?.getAttribute('href') || '';
  const discontinued = /\/support\/?$/.test(canonical)
    || !!root.querySelector('.support-discontinued, .support-discontinued-panel');
  const isProductPage = !!root.querySelector('article.product-page, .product-top');

  const h1 = clean(root.querySelector('.product-top__product-name h1')?.text || root.querySelector('h1')?.text);
  const og = root.querySelector('meta[property="og:image"]')?.getAttribute('content');
  const carousel = root.querySelector('#product-img-carousel-main img, .product-img-carousel img')?.getAttribute('src');
  const metaDesc = clean(root.querySelector('meta[name="description"]')?.getAttribute('content'));
  const features = root.querySelector('.product-top__product-features');
  const tagline = clean(features?.querySelector('.tagline')?.text);
  const highlights = features ? features.querySelectorAll('li').map((li) => clean(li.text)).filter(Boolean) : [];
  const overview = root.querySelectorAll('#overview p').map((p) => clean(p.text)).find((t) => t.length > 40 && !/browser doesn/.test(t)) || '';

  // breadcrumb (ld+json)
  let breadcrumb = [];
  for (const s of root.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const j = JSON.parse(s.rawText || s.text);
      const list = [j, ...(Array.isArray(j['@graph']) ? j['@graph'] : [])].find((x) => x && x['@type'] === 'BreadcrumbList');
      if (list) breadcrumb = (list.itemListElement || []).map((e) => ({ name: clean(e.name), url: e.item }));
    } catch { /* ignore */ }
  }

  // spec tables
  const techSec = root.querySelector('#technical-specifications');
  const table = {};
  if (techSec) {
    for (const t of techSec.querySelectorAll('table.ac-table')) {
      for (const tr of t.querySelectorAll('tbody tr')) {
        const tds = tr.querySelectorAll('td');
        if (tds.length < 2) continue;
        const label = clean(tds[0].text).replace(/\s*\*$/, '');
        const value = clean(tds[tds.length - 1].text);
        if (label && !(label in table)) table[label] = value;
      }
    }
  }
  let datasheet = null;
  for (const a of root.querySelectorAll('a')) {
    const href = a.getAttribute('href') || '';
    if (/\.pdf(\?|$)/i.test(href) && (/datasheet/i.test(a.text) || /datasheet/i.test(href))) { datasheet = abs(href); break; }
  }

  // analytics: "Included" list
  const included = [];
  const an = root.querySelector('#analytics');
  if (an) {
    let section = '';
    for (const h of an.querySelectorAll('h3, h4')) {
      if (h.tagName === 'H3') { section = clean(h.text).toLowerCase(); continue; }
      if (section.startsWith('included')) included.push(clean(h.text));
    }
  }

  return {
    discontinued, isProductPage, h1, tagline, metaDesc, overview, highlights,
    image: abs(og) || abs(carousel), datasheet, breadcrumb, table, analyticsIncluded: uniq(included),
  };
}

// ---------------------------------------------------------------------------------------------
// Spec normalisation

function parseRes(v) {
  const m = String(v || '').match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}
function mpOf({ w, h }) {
  const v = (w * h) / 1e6;
  if (v < 1) return Math.max(0.1, Math.round(v * 10) / 10);
  const ri = Math.round(v);
  return Math.abs(v - ri) <= 0.3 ? ri : Math.round(v * 10) / 10;
}
function fmtRange(s, unit = '') {
  const t = clean(s);
  const m = t.match(/^(\d+(?:[.,]\d+)?)\s*(?:-|–|to)\s*(\d+(?:[.,]\d+)?)$/);
  if (m) return `${m[1]}${unit}–${m[2]}${unit}`;
  return /^\d+(?:[.,]\d+)?$/.test(t) ? `${t}${unit}` : t;
}
function fmtTemp(s) {
  const t = clean(s).replace(/°\s*C/g, '').trim();
  const m = t.match(/^([+-]?\d+(?:\.\d+)?)\s*(?:to|–|-)\s*([+-]?\d+(?:\.\d+)?)$/);
  return m ? `${m[1]} °C to ${m[2].replace(/^\+/, '')} °C` : (t ? clean(s) : null);
}
function fmtWeight(g) {
  const n = num(g);
  if (n == null) return null;
  return n >= 1000 ? `${fmtNum(n / 1000)} kg` : `${fmtNum(n)} g`;
}
function fmtDims(p) {
  const H = num(p.accHeightMm); const D = num(p.accWidthMmDiameter); const W = num(p.accWidthMm); const L = num(p.accLengthDepthMm);
  const parts = [];
  if (H != null) parts.push(`H ${fmtNum(H)}`);
  if (W != null) parts.push(`W ${fmtNum(W)}`); else if (D != null) parts.push(`Ø ${fmtNum(D)}`);
  if (L != null) parts.push(`L ${fmtNum(L)}`);
  return parts.length ? `${parts.join(' x ')} mm` : null;
}
const joinVariants = (arr, sep = ' / ') => {
  const u = uniq(arr);
  if (!u.length) return null;
  const unit = u[0].match(/^[\d.]+ (kg|g|mm)$/);
  if (u.length > 1 && unit && u.every((x) => new RegExp(`^[\\d.]+ ${unit[1]}$`).test(x))) {
    return `${u.map((x) => x.split(' ')[0]).join(sep)} ${unit[1]}`;
  }
  return u.join(sep);
};
const sensorSize = (s) => { const t = clean(s).replace(/["”″]+$/, '').trim(); return /^\d+\/\d+(\.\d+)?$/.test(t) ? `${t}"` : t; };
const dash = (v) => /^[-–—]$/.test(clean(v));
const yes = (v) => /^(yes|on|true)$/i.test(clean(v)) || (!!clean(v) && !dash(v) && !/^no$/i.test(clean(v)));

const CODEC_ORDER = ['H.264', 'H.265', 'AV1', 'MJPEG'];
const PROT_ORDER = (x) => (/^IP/.test(x) ? 0 : /^IK/.test(x) ? 1 : /^NEMA/.test(x) ? 2 : 3);

function cameraSpecs(V, page) {
  const s = {};
  const T = page.table || {};

  // resolution / mp / fps
  const res = V.vals('maxVideoResolution').map(parseRes).filter(Boolean)
    .concat(T['Max video resolution'] ? [parseRes(T['Max video resolution'])].filter(Boolean) : []);
  if (res.length) {
    const best = res.sort((a, b) => b.w * b.h - a.w * a.h)[0];
    s.resolution = `${best.w}x${best.h}`;
    s.mp = mpOf(best);
  }
  // fps at max resolution. The selector's "max fps" fields are sometimes the rate at a lower resolution
  // (e.g. 270 fps at 1024x768); its per-resolution list (lensCalcFPS, "2048x1536:50/60, 1024x768:270")
  // shows that case, and then the rate listed for the max resolution is used instead.
  const fpsVariants = V.perVariant((p) => {
    const generic = maxOfSlash(p.MaxFPSMaxResH264) ?? maxOfSlash(p.maxFPSmaxResH265) ?? maxOfSlash(p.MaxFPSMaxResMJPEG) ?? maxOfSlash(p.MaxFPS);
    const r = parseRes(p.maxVideoResolution);
    if (r && p.lensCalcFPS) {
      const entries = [...String(p.lensCalcFPS).matchAll(/(\d{3,5})\s*x\s*(\d{3,5})\s*:\s*([\d.]+(?:\/[\d.]+)?)/g)]
        .map((m) => ({ w: Number(m[1]), h: Number(m[2]), fps: maxOfSlash(m[3]) })).filter((e) => e.fps != null);
      const atMax = entries.filter((e) => e.w === r.w && e.h === r.h).map((e) => e.fps);
      const lc = atMax.length ? Math.max(...atMax) : null;
      const otherExplains = entries.some((e) => (e.w !== r.w || e.h !== r.h) && generic != null && e.fps >= generic);
      if (lc != null && (generic == null || (lc < generic && otherExplains))) return lc;
    }
    return generic;
  }).filter((n) => n != null);
  if (fpsVariants.length) s.maxFps = Math.max(...fpsVariants);
  else if (T['Max frames per second']) { const f = maxOfSlash(T['Max frames per second']); if (f != null) s.maxFps = f; }

  // sensor
  const nSensors = V.max('numberOfImageSensors');
  const sizes = V.strs('imageSensorSize').map(sensorSize);
  const types = V.strs('imageSensor');
  const sensorType = joinVariants(types) || clean(T['Image sensor']);
  let sizeStr = joinVariants(sizes) || (T['Image sensor size'] ? sensorSize(T['Image sensor size']) : '');
  // thermal sensors report their pixel array as "size" (e.g. 384x288)
  const thermalRes = joinVariants(V.strs('thermalSensorResolution')) || (/^\d+x\d+$/.test(sizeStr) ? sizeStr : '');
  if (/^\d+x\d+$/.test(sizeStr)) sizeStr = '';
  if (sensorType || sizeStr) {
    let txt = [sizeStr, V.any('progressiveScan') && /cmos/i.test(sensorType) ? 'progressive scan' : '', sensorType].filter(Boolean).join(' ');
    // bispectral = visual CMOS + thermal sensor; the selector counts both in numberOfImageSensors
    const bispectral = /cmos/i.test(sensorType)
      && (!!thermalRes || V.flat('officialCategories').some((c) => /bispectral/i.test(c)));
    const visualSensors = bispectral ? nSensors - 1 : nSensors;
    if (visualSensors > 1) txt = `${visualSensors} x ${txt}`;
    if (bispectral) txt += thermalRes ? ` + thermal ${thermalRes}` : ' + thermal sensor';
    else if (thermalRes) txt += `, ${thermalRes}`;
    const netd = V.strs('thermalSensitivityNETD')[0];
    if (netd) {
      const n = netd.replace(/\s*@.*$/, '').replace(/,.*$/, '').replace(/^<\s*/, '< ').replace(/(\d)\s*mk$/i, '$1 mK');
      txt += `, NETD ${n}`;
    }
    s.sensor = clip(txt);
  }

  // lens
  const focal = V.strs('focalLength').map((f) => fmtRange(f));
  const focalTxt = focal.length ? `${focal.join(' / ')} mm` : (T['Focal length'] ? clean(T['Focal length']).replace(/\s*mm$/, '') + ' mm' : '');
  const ap = V.strs('aperture').map((a) => 'F' + fmtRange(a.replace(/^F/i, '')));
  const lensBits = [focalTxt, ap.length ? ap.join(' / ') : ''];
  if (V.any('varifocal')) lensBits.push('varifocal');
  const oz = uniq(V.strs('opticalZoom').map((z) => z.replace(/["'x×\s]/g, '')));
  if (oz.length) lensBits.push(`${oz.join(' / ')}x optical zoom`);
  if (V.any('remoteZoom') && V.any('remoteFocus')) lensBits.push('remote zoom and focus');
  else if (V.any('remoteFocus')) lensBits.push('remote focus');
  if (V.any('PIris')) lensBits.push('P-Iris');
  else if (V.any('DCiris')) lensBits.push('DC-iris');
  const mount = V.strs('lensMount');
  if (mount.length) lensBits.push(`${mount.join('/')} mount`);
  if (focalTxt) s.lens = clip(lensBits.filter(Boolean).join(', '));

  // field of view
  const hfov = V.strs('horizontalFoV').map((f) => fmtRange(f.replace(/°/g, ''), '°'));
  const vfov = V.strs('verticalFieldOfView').map((f) => fmtRange(f.replace(/°/g, ''), '°'));
  const hTxt = hfov.length ? hfov.join(' / ') : (T['Horizontal field of view'] ? fmtRange(T['Horizontal field of view'].replace(/\s*°$/, ''), '°') : '');
  const vTxt = vfov.length ? vfov.join(' / ') : (T['Vertical field of view'] ? fmtRange(T['Vertical field of view'].replace(/\s*°$/, ''), '°') : '');
  if (hTxt) {
    const full = `Horizontal ${hTxt}` + (vTxt ? `, vertical ${vTxt}` : '');
    s.fov = full.length <= MAX_STR ? full : clip(`Horizontal ${hTxt}`);
  }

  // codecs / smart codec
  const codecs = new Set();
  if (V.any('H264') || (T['H.264'] && yes(T['H.264']))) codecs.add('H.264');
  if (V.any('h265') || (T['H.265'] && yes(T['H.265']))) codecs.add('H.265');
  if (V.any('AV1') || (T.AV1 && yes(T.AV1))) codecs.add('AV1');
  if (V.any('motionJPEG')) codecs.add('MJPEG');
  if (codecs.size) s.codecs = CODEC_ORDER.filter((c) => codecs.has(c));
  if (V.any('zipStream') || (T.Zipstream && yes(T.Zipstream))) s.smartCodec = 'Zipstream';

  // WDR
  const wdrTech = joinVariants(V.strs('WDRTechnology')) || (T['Wide dynamic range'] && !dash(T['Wide dynamic range']) ? clean(T['Wide dynamic range']) : '');
  const wdrDb = V.max('WDRRangedB');
  if (wdrTech) s.wdr = clip(wdrTech + (wdrDb ? `, ${fmtNum(wdrDb)} dB` : ''));

  // IR
  if (V.any('IRLEDs') || V.any('whiteLEDs')) {
    const range = V.max('IRWhiteLedRange');
    const bits = [];
    if (V.any('IRLEDs')) {
      const wl = V.strs('irWavelength');
      bits.push((V.any('optimizedIR') ? 'OptimizedIR' : 'IR LEDs') + (wl.length ? ` ${wl.join('/')} nm` : ''));
    }
    if (V.any('whiteLEDs')) bits.push('white-light LEDs');
    if (range != null) bits.push(`${fmtNum(range)} m`);
    s.ir = clip(bits.join(', '));
    if (range != null && V.any('IRLEDs')) s.irRange = range;
  } else if (T['Built-in IR'] && yes(T['Built-in IR'])) {
    s.ir = T.OptimizedIR && yes(T.OptimizedIR) ? 'OptimizedIR' : 'Built-in IR';
  }

  // low light
  const col = V.strs('minIllumlightSensColor');
  const bw = V.strs('minIllumLightSensBW');
  const colTxt = col.length ? col.join(' / ') + ' lux' : clean(T['Min illumination/ light sensitivity (Color)']);
  const bwTxt = bw.length ? bw.join(' / ') + ' lux' : clean(T['Min illumination/ light sensitivity (B/W)']);
  const lf = joinVariants(V.strs('lightfinder')) || (T.Lightfinder && !dash(T.Lightfinder) ? clean(T.Lightfinder) : '');
  if ((colTxt && !dash(colTxt)) || (bwTxt && !dash(bwTxt))) {
    const parts = [];
    if (colTxt && !dash(colTxt)) parts.push(`Color: ${colTxt}`);
    if (bwTxt && !dash(bwTxt)) parts.push(`B/W: ${bwTxt}`);
    s.lowLight = clip(parts.join(', ') + (lf ? ` (${lf})` : ''));
  } else if (lf) s.lowLight = lf;

  // analytics
  const dl = V.flat('analyticsComputeCapability');
  const inc = page.analyticsIncluded || [];
  if (inc.length) {
    const rank = (n) => (/Object Analytics/.test(n) ? 0 : /Perimeter|Guard|Speed|Audio Analytics|License|Autotracking/.test(n) ? 1
      : /Motion Detection/.test(n) ? 4 : /Image Health|Metadata|Privacy/.test(n) ? 3 : 2);
    const names = [...inc].sort((a, b) => rank(a) - rank(b)).map((n, i) => (i === 0 ? n : n.replace(/^AXIS\s+/, '')));
    let txt = dl.length ? `AI (${dl.join('/')}): ` : '';
    let first = true;
    for (const n of names) {
      const add = (first ? '' : ', ') + n;
      if ((txt + add).length > MAX_STR) break;
      txt += add; first = false;
    }
    s.analytics = txt;
  } else {
    const at = joinVariants(V.strs('autotrackingVersion')) || (T['Autotracking version'] ? clean(T['Autotracking version']) : '');
    const bits = [];
    if (dl.length) bits.push(`AI (${dl.join('/')})`);
    if (at) bits.push(at);
    if (V.any('videoMotionDetection')) bits.push('video motion detection');
    if (bits.length) s.analytics = clip(bits.join(', '));
  }

  // audio
  const ins = V.flat('audioInputType').join(' ');
  const outs = V.flat('audioOutputType').join(' ');
  const aBits = [];
  if (V.any('builtInMicrophone') || (T['Built-in microphone'] && yes(T['Built-in microphone']))) aBits.push('built-in mic');
  if (V.any('builtInSpeaker')) aBits.push('built-in speaker');
  if (/microphone/i.test(ins)) aBits.push('mic in');
  if (/line in/i.test(ins)) aBits.push('line in');
  if (/line out/i.test(outs)) aBits.push('line out');
  if (/speaker out/i.test(outs)) aBits.push('speaker out');
  if (V.any('twoWayAudio') || V.any('fullDuplexAudio')) aBits.push('two-way');
  if (aBits.length) s.audio = clip(aBits.join(', ').replace(/^./, (c) => c.toUpperCase()));
  else if (V.any('audioSupport') || (T['Audio Support'] && yes(T['Audio Support']))) s.audio = 'Yes';
  else if (T['Audio Support'] && dash(T['Audio Support'])) {
    s.audio = V.any('builtInAcousticSensor') ? 'None (built-in acoustic sensor for audio analytics)' : 'None';
  }

  // I/O
  let io = V.strs('alarmInputsOutputs').filter((x) => !dash(x));
  if (!io.length && T['Alarm inputs/outputs'] && !dash(T['Alarm inputs/outputs'])) io = [clean(T['Alarm inputs/outputs'])];
  if (io.length) {
    s.io = clip(io.map((v) => {
      const m = v.match(/^(\d+)\s*\/\s*(\d+)$/);
      return m ? `${m[1]} input${m[1] === '1' ? '' : 's'}, ${m[2]} output${m[2] === '1' ? '' : 's'}` : `Alarm I/O: ${v}`;
    }).join(' / '));
  }

  // edge storage
  const media = V.flat('localStorageMedia');
  const slots = V.max('numberOfMemoryCardSlots');
  if (media.length) s.edgeStorage = clip(`${slots > 1 ? `${slots} x ` : ''}${media.join('/')} slot`);
  else if (V.any('slotForMemoryCard') || (T['Local storage (memory card slot)'] && yes(T['Local storage (memory card slot)']))) s.edgeStorage = 'Memory card slot';

  // power
  const pw = [];
  const poeCls = V.strs('PoEClass').length ? V.strs('PoEClass') : (T['PoE Class'] && !dash(T['PoE Class']) ? [clean(T['PoE Class'])] : []);
  if (poeCls.length) pw.push(`PoE Class ${poeCls.join('/')}`);
  else if (V.any('powerOverEthernet')) pw.push('PoE');
  const dc = V.strs('accDcInputMaxV').map((v) => fmtRange(v.replace(/^(\d+(?:\.\d+)?)-\1$/, '$1')));
  if (dc.length) pw.push(`${dc.join('/')} V DC`);
  const ac = V.strs('accAcInputMaxV').map((v) => fmtRange(v));
  if (ac.length) pw.push(`${ac.join('/')} V AC`);
  const maxW = V.max('powerConsumptionW');
  if (maxW) pw.push(`max ${fmtNum(maxW)} W`);
  if (pw.length) s.power = clip(pw.join(', '));

  // protection
  s.protection = protection(V, T);
  if (!s.protection.length) delete s.protection;

  // temp / dimensions / weight
  const temps = V.strs('operationalTemperatureC').map(fmtTemp).filter(Boolean);
  if (temps.length) s.temp = clip(uniq(temps).join(' / '));
  else if (T['Operating temperature']) s.temp = fmtTemp(T['Operating temperature']);
  const dims = joinVariants(V.perVariant(fmtDims));
  if (dims) s.dimensions = clip(dims);
  const w = joinVariants(V.perVariant((p) => fmtWeight(p.accWeightG)));
  if (w) s.weight = clip(w);
  return s;
}

function protection(V, T) {
  const out = new Set();
  const addIP = (txt) => {
    for (const x of String(txt).split(/[,;]\s*|\s+/)) {
      const m = x.trim().match(/^IP(\w{2})((?:\/\w{2})*)$/); // "IP66", "IP66/67"
      if (!m) continue;
      out.add(`IP${m[1]}`);
      for (const extra of m[2].split('/').filter(Boolean)) out.add(`IP${extra}`);
    }
  };
  const ips = V.flat('IPRating');
  if (ips.length) ips.forEach(addIP);
  else if (T && T['IP rating'] && !dash(T['IP rating'])) addIP(T['IP rating']);
  // PIA first; page table only when the selector data has no vandal rating
  const ik = V.strs('vandalRating').length ? V.strs('vandalRating') : (T && T['Vandal rating'] ? [T['Vandal rating']] : []);
  for (const v of ik) { const m = String(v).match(/IK\d+/); if (m) out.add(m[0]); }
  for (const n of V.flat('accNema250')) out.add(`NEMA ${n.replace(/^NEMA\s*/i, '')}`);
  for (const z of V.strs('hazardousZoneDivision')) out.add(`Ex ${z}`);
  for (const e of V.flat('approvalsEnvironmentExplosive')) if (/^(ATEX|IECEx)$/.test(e)) out.add(e);
  return [...out].sort((a, b) => PROT_ORDER(a) - PROT_ORDER(b));
}

function nvrSpecs(V, page) {
  const s = {};
  const T = page.table || {};
  const ch = V.max('maxCameraCount') ?? num(T['Validated video channels']);
  if (ch != null) s.channels = ch;
  const bw = V.max('maxRecordingBandwidth') ?? num(T['Validated recording bitrate (Mbit/s)']);
  if (bw != null) s.bandwidthIn = `${fmtNum(bw)} Mbps`;
  const bays = V.max('hddBays') ?? num(T['Total HDD bays']);
  if (bays != null) s.hddBays = bays;

  const variants = V.perVariant((p) => {
    const raw = num(p.rawSystemStorage) ?? num(p.systemStorage);
    if (raw == null) return null;
    const n = num(p.hddIncluded); const cap = num(p.capacityPerHDD);
    // "4x8 TB" only when it adds up to the stated raw capacity
    return { raw, detail: n && cap && Math.abs(n * cap - raw) < 1 ? `${fmtNum(n)}x${fmtNum(cap / 1000)} TB` : null };
  }).filter(Boolean).sort((a, b) => a.raw - b.raw);
  const seen = new Set(); const vs = variants.filter((v) => !seen.has(v.raw) && seen.add(v.raw));
  if (vs.length) {
    const withDetail = vs.every((v) => v.detail) ? vs.map((v) => `${fmtNum(v.raw / 1000)} TB (${v.detail})`).join(' / ') : null;
    const plain = `${vs.map((v) => fmtNum(v.raw / 1000)).join(' / ')} TB`;
    s.maxStorage = withDetail && withDetail.length <= MAX_STR ? withDetail : clip(plain);
  } else if (T['System storage (TB)']) s.maxStorage = clip(T['System storage (TB)'].replace(/\s*TB$/, '') + ' TB');

  const raid = V.flat('raidSupported').map((x) => x.replace(/^RAID\s*/i, '')).sort((a, b) => num(a) - num(b));
  if (raid.length) s.raid = `RAID ${raid.join('/')}`;
  else if (T['Supported RAID level'] && !dash(T['Supported RAID level'])) s.raid = `RAID ${T['Supported RAID level'].replace(/\s*,\s*/g, '/')}`;

  const poe = V.perVariant((p) => {
    const parts = [p.poePlusPortCount, p.poeClass3PortCount, p.highPoEPortCount].map(num).filter((n) => n != null);
    return parts.length ? parts.reduce((a, b) => a + b, 0) : null;
  }).filter((n) => n != null);
  if (poe.length && Math.max(...poe) > 0) s.poePorts = Math.max(...poe);
  else if (num(T['Power over Ethernet Plus'])) s.poePorts = num(T['Power over Ethernet Plus']);

  const vo = [];
  if (V.any('HDMIOutput')) vo.push('HDMI');
  if (V.any('displayPort')) vo.push('DisplayPort');
  const mon = V.max('monitorsSupported'); const mon4k = V.max('monitors4KSupported');
  if (mon) vo.push(`${fmtNum(mon)} monitor${mon > 1 ? 's' : ''}${mon4k ? ` (${fmtNum(mon4k)} x 4K)` : ''}`);
  if (vo.length) s.videoOut = clip(vo.join(', '));

  const pw = [];
  const ac = V.strs('accAcInputMaxV').map((v) => fmtRange(v));
  if (ac.length) pw.push(`${ac.join('/')} V AC`);
  const dc = V.strs('accDcInputMaxV').map((v) => fmtRange(v.replace(/^(\d+(?:\.\d+)?)-\1$/, '$1')));
  if (dc.length) pw.push(`${dc.join('/')} V DC`);
  const maxW = V.max('maxACPower') || V.max('powerConsumptionW');
  if (maxW) pw.push(`max ${fmtNum(maxW)} W`);
  const poeBudget = V.max('poeTotalPower') ?? num(T['PoE total output power']);
  if (poeBudget) pw.push(`PoE budget ${fmtNum(poeBudget)} W`);
  if (pw.length) s.power = clip(pw.join(', '));

  const prot = protection(V, T);
  if (prot.length) s.protection = prot;
  const temps = V.strs('operationalTemperatureC').map(fmtTemp).filter(Boolean);
  if (temps.length) s.temp = clip(uniq(temps).join(' / '));
  const dims = joinVariants(V.perVariant(fmtDims));
  if (dims) s.dimensions = clip(dims);
  const w = joinVariants(V.perVariant((p) => fmtWeight(p.accWeightG)));
  if (w) s.weight = clip(w);
  return s;
}

// ---------------------------------------------------------------------------------------------
// Building one product

const MODEL_RE = /^((?:AXIS|ExCam)\s+(?:X[A-Z]{1,2}\s+)?[A-Z]{1,3}\d{2,5}(?:-[A-Z0-9]+)*(?:\s+Mk\s+[IVX]+)?(?:\s+(?:Rack|Tower|Kit))?)/;

function deriveModel(productName, h1) {
  if (productName) {
    return clean(productName)
      .replace(/\s+(?:(?:Standard|Varifocal|Fisheye|Dome|Pinhole|Thermal|Eyeball)\s+Sensor(?:\s+Unit)?|Sensor\s+Unit|Main\s+Unit)$/i, '');
  }
  const m = clean(h1).match(MODEL_RE);
  return m ? m[1] : clean(h1);
}

function pickCategory(tags, piaItems) {
  for (const t of TAG_PRIORITY) if (tags.has(t)) return TAG_TO_CATEGORY[t];
  const it = piaItems[0];
  if (!it) return null;
  const c = it.category; const ff = it.properties?.formFactor;
  if (c === 'recorders2') return 'nvr';
  if (c === 'ptz') return 'ptz';
  if (c === 'thermal' || c === 'thermalsensor') return 'thermal';
  if (c === 'mainunits' || c === 'sensorunits') return 'modular';
  if (c === 'cameraEx') return 'specialty';
  if (c === 'fixeddome') return 'dome';
  if (ff === 'Bullet') return 'bullet';
  if (ff === 'Box' || ff === 'Block' || ff === 'Cube') return 'box';
  return null;
}

function buildProduct(entry, page, pia) {
  const slug = entry.slug;
  const piaItems = (pia && pia.index.get(slug)) || [];
  const scoped = piaItems.filter((it) => PIA_CAMERA_CATS.has(it.category) || PIA_NVR_CATS.has(it.category));
  if (piaItems.length && !scoped.length) return { skip: `not a camera/recorder (${piaItems[0].category})` };
  const T = page.table;
  const looksCamera = !!T['Max video resolution'];
  const looksNvr = !!(T['Validated video channels'] || T['Total HDD bays']);
  if (!scoped.length && !looksCamera && !looksNvr) return { skip: 'no camera/recorder specifications' };

  const category = pickCategory(entry.tags, scoped) || (looksNvr ? 'nvr' : null);
  if (!category) return { skip: 'no category' };
  const V = makeVariantView(scoped);
  const isNvr = category === 'nvr' || scoped.some((it) => PIA_NVR_CATS.has(it.category));
  const specs = isNvr ? nvrSpecs(V, page) : cameraSpecs(V, page);

  const first = scoped[0];
  const productParent = first && [...(first.parents || [])].reverse().find((p) => p.type === 'Product');
  const model = deriveModel(productParent?.name || (scoped.length === 1 ? first?.name : null), page.h1 || entry.card?.title);
  const name = page.h1 || clean(first?.properties?.officialFullName) || entry.card?.title || model;

  let series = [...entry.series][0] || null;
  if (!series) {
    const bc = page.breadcrumb.map((b) => b.name).reverse().find((n) => /series/i.test(n));
    const m = bc && bc.match(/^Axis\s+([A-Z]{1,3}\d{0,3})\s/i);
    if (m) series = m[1].toUpperCase();
  }
  if (!series) {
    const ps = clean(first?.properties?.series);
    if (/^[A-Z]{1,3}\d{0,3}$/.test(ps)) series = ps;
  }

  // Product warranty from the selector data (matches the datasheets, e.g. 3 years for AXIS FA4115).
  // The "Axis 5-year warranty" card on product pages is part of the page template, so it is not used.
  let warranty = null;
  const wy = V.vals('stdWarranty').map(num).filter((n) => n != null);
  if (wy.length) warranty = uniq(wy.sort((a, b) => a - b).map(fmtNum)).join(' / ') + ' years';

  const desc = clip(page.tagline || entry.card?.tagline || page.metaDesc
    || (page.overview.match(/^.+?[.!?](?=\s|$)/) || [page.overview])[0]);

  return {
    product: {
      id: `axis:${slug}`,
      brand: 'axis',
      model: clip(model),
      name: clip(name),
      category,
      series,
      url: `${BASE}/products/${slug}`,
      image: page.image || entry.card?.image || null,
      datasheet: page.datasheet || null,
      desc,
      highlights: page.highlights.slice(0, 5).map((h) => clip(h)).filter(Boolean),
      warranty,
      discontinued: false,
      specs,
    },
    variants: scoped.length,
  };
}

// ---------------------------------------------------------------------------------------------
// Brand info (warranty / support) from Axis support pages

function mainText(html) {
  const root = parse(html);
  const main = root.querySelector('#block-axiscom-content') || root.querySelector('main') || root;
  return main;
}
function sentences(text) {
  return clean(text).split(/(?<=[.!?])\s+(?=[A-Z0-9*])/).map((x) => x.trim()).filter(Boolean);
}

async function fetchInfo(client, log) {
  log('Reading Axis warranty and support pages…');
  const info = {
    warranty: { summary: null, details: null, url: null },
    support: { portal: null, rma: null, firmware: null, contact: null, phone: null, notes: null },
  };
  const notes = [];

  // Warranty
  const wUrl = `${BASE}/support/warranty`;
  const wHtml = await client.get(wUrl);
  if (wHtml) {
    const main = mainText(wHtml);
    const ps = main.querySelectorAll('p').map((p) => clean(p.text)).filter(Boolean);
    const all = ps.flatMap(sentences);
    // shortest sentence that states the point
    const pick = (re) => all.filter((x) => re.test(x)).sort((a, b) => a.length - b.length)[0];
    const covers = pick(/warranty covers defects/i);
    const repaired = pick(/repaired or replaced/i);
    const valid = pick(/valid for purchases shipped/i);
    const most = pick(/covers most of our product portfolio/i);
    const years = (covers || valid || most || '').match(/(\d+)[- ]year/i)?.[1] || (wHtml.match(/(\d+)-year warranty/i) || [])[1];
    const details = [covers, repaired, most, valid].filter(Boolean).join(' ');
    if (years) {
      info.warranty.summary = `Bảo hành phần cứng ${years} năm cho hầu hết sản phẩm Axis`
        + (/1 April 2020/.test(details) ? ' (hàng xuất từ Axis từ 1/4/2020)' : '');
    }
    info.warranty.details = details || ps[0] || null;
    info.warranty.url = wUrl;
  }

  // Support portal
  const sUrl = `${BASE}/support`;
  const sHtml = await client.get(sUrl);
  if (sHtml) {
    info.support.portal = sUrl;
    const main = mainText(sHtml);
    const links = main.querySelectorAll('a').map((a) => clean(a.text).toLowerCase());
    const channels = ['helpdesk', 'chat', 'phone'].filter((c) => links.includes(c));
    if (channels.length) notes.push(`Technical support via ${channels.join(', ')} (MyAxis account)`);
  }

  // RMA
  const rUrl = `${BASE}/support/rma`;
  const rHtml = await client.get(rUrl);
  if (rHtml) {
    info.support.rma = rUrl;
    const regional = `${BASE}/support/rma/south-asia-pacific`;
    if (/href="\/support\/rma\/south-asia-pacific"/.test(rHtml)) {
      const rp = await client.get(regional);
      if (rp) {
        const t = clean(mainText(rp).text);
        const bits = [];
        if (/Axis approved (RMA )?partner|local reseller/i.test(t)) bits.push('repair/replacement via Axis-approved RMA partner or reseller');
        if (/30-day replacement/i.test(t)) bits.push('new unit if defective within 30 days of purchase');
        notes.push(`RMA: open a helpdesk case first${bits.length ? '; South Asia Pacific: ' + bits.join(', ') : ''}`);
      }
    }
  }

  // Discontinuation policy
  const dUrl = `${BASE}/support/warranty/general-support-policy-after-discontinuation-date`;
  const dHtml = await client.get(dUrl);
  if (dHtml) {
    const t = clean(mainText(dHtml).text);
    const m = t.match(/support and RMA service for discontinued products until (\d+)\s*years\W*after the discontinuation date/i);
    const os = t.match(/AXIS OS support throughout the product.s lifetime and at least (\w+) years after its discontinuation date/i);
    if (m) notes.push(`Support/RMA continue ${m[1]} years after a product is discontinued`
      + (os ? `, AXIS OS support at least ${os[1]} years` : ''));
  }

  // Firmware (device software)
  const fUrl = `${BASE}/support/device-software`;
  if (await client.get(fUrl)) info.support.firmware = fUrl;

  // Contact (Vietnam locale) and Vietnam office phone
  const cUrl = `${BASE}/en-vn/contact-us`;
  const cHtml = await client.get(cUrl);
  if (cHtml) {
    info.support.contact = cUrl;
    const root = parse(cHtml);
    const opt = root.querySelectorAll('select[name="field_country_region_target_id"] option')
      .find((o) => /^viet\s*nam$/i.test(clean(o.text)));
    const value = opt && opt.getAttribute('value');
    if (value && /^\d+$/.test(value)) {
      const oHtml = await client.get(`${cUrl}?field_country_region_target_id=${value}`);
      const row = oHtml && parse(oHtml).querySelector('.offices__result .views-row');
      if (row) {
        const phone = clean(row.querySelector('.views-field-field-phone-numbers')?.text).match(/(\+?\d[\d\s().-]{6,}\d)/);
        const addr = clean(row.querySelector('.views-field-field-address')?.text).split(/\s*,\s*/).filter(Boolean);
        const city = addr.length >= 2 ? addr.slice(-2).join(', ') : addr.join(', ');
        if (phone) {
          info.support.phone = phone[1];
          notes.push(`Phone: Axis Vietnam sales office${city ? ` (${city})` : ''}`);
        }
      }
    }
  } else if (await client.get(`${BASE}/contact-us`)) info.support.contact = `${BASE}/contact-us`;

  info.support.notes = notes.join('. ') || null;
  return info;
}

// ---------------------------------------------------------------------------------------------
// main

async function fetchCatalog({ fetch = globalThis.fetch, log = () => {}, delayMs = 350, limit = Infinity } = {}) {
  if (typeof fetch !== 'function') throw new Error('fetch is not available');
  const client = createClient({ fetch, log, delayMs });
  const started = Date.now();

  const robotsTxt = await client.get(`${BASE}/robots.txt`, { quiet: true });
  client.setRobots(parseRobots(robotsTxt || ''));
  if (!robotsTxt) log('robots.txt not readable; continuing conservatively');

  const discovered = await discover(client, log);
  log(`Found ${discovered.size} product pages in Axis camera/recorder categories`);

  const pia = await loadProductSelectorData(client, log);

  const entries = [...discovered.values()].sort((a, b) => a.slug.localeCompare(b.slug));
  const products = [];
  const skipped = [];
  let done = 0;
  for (const entry of entries) {
    if (products.length >= limit) break;
    done++;
    // Products the selector data classifies as out of scope (radar, body worn, ...) need no request.
    const known = pia && pia.index.get(entry.slug);
    if (known && known.length && !known.some((it) => PIA_CAMERA_CATS.has(it.category) || PIA_NVR_CATS.has(it.category))) {
      skipped.push(`${entry.slug}: ${known[0].category}`);
      continue;
    }
    try {
      log(`[${done}/${entries.length}] ${entry.slug}`);
      const html = await client.get(`${BASE}/products/${entry.slug}`);
      if (!html) { skipped.push(`${entry.slug}: page not available`); continue; }
      const page = parseProductPage(html);
      if (page.discontinued) { skipped.push(`${entry.slug}: discontinued`); continue; }
      if (!page.isProductPage) { skipped.push(`${entry.slug}: not a product page`); continue; }
      const r = buildProduct(entry, page, pia);
      if (r.skip) { skipped.push(`${entry.slug}: ${r.skip}`); continue; }
      products.push(r.product);
    } catch (e) {
      if (e instanceof BlockedError) throw e;
      log(`Skipped ${entry.slug}: ${e.message}`);
      skipped.push(`${entry.slug}: error ${e.message}`);
    }
  }

  let info = null;
  try { info = await fetchInfo(client, log); } catch (e) {
    if (e instanceof BlockedError) throw e;
    log(`Brand info failed: ${e.message}`);
  }

  log(`Axis: ${products.length} products, ${skipped.length} skipped, ${client.requests} requests, ${Math.round((Date.now() - started) / 1000)} s`);
  const result = {
    brand: 'axis',
    brandName: 'Axis Communications',
    source: `${BASE}/products/network-cameras`,
    fetchedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    info: info || {
      warranty: { summary: null, details: null, url: `${BASE}/support/warranty` },
      support: { portal: `${BASE}/support`, rma: null, firmware: null, contact: null, phone: null, notes: null },
    },
    products,
  };
  // diagnostics for the CLI / app log, not part of the JSON contract
  Object.defineProperty(result, 'skipped', { value: skipped, enumerable: false });
  Object.defineProperty(result, 'specSource', { value: pia ? { url: pia.url, generatedAt: pia.generatedAt } : null, enumerable: false });
  return result;
}

module.exports = { fetchCatalog };

// ---------------------------------------------------------------------------------------------
// CLI

if (require.main === module) {
  const fs = require('fs');
  const path = require('path');
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const limit = opt('--limit') ? Number(opt('--limit')) : Infinity;
  const delayMs = opt('--delay') ? Number(opt('--delay')) : 350;
  const out = opt('--out') || path.join(__dirname, '..', 'data', 'axis.json');
  const t0 = Date.now();
  fetchCatalog({ log: (m) => console.log(m), limit, delayMs })
    .then((data) => {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(data, null, 2) + '\n');
      const P = data.products;
      const byCat = {};
      for (const p of P) byCat[p.category] = (byCat[p.category] || 0) + 1;
      const cams = P.filter((p) => p.category !== 'nvr');
      const pct = (arr, fn) => (arr.length ? `${Math.round((100 * arr.filter(fn).length) / arr.length)}%` : '-');
      console.log(`\nWrote ${out} (${P.length} products) in ${Math.round((Date.now() - t0) / 1000)} s`);
      console.log('By category:', byCat);
      console.log('Cameras:', cams.length, {
        image: pct(cams, (p) => p.image), resolution: pct(cams, (p) => p.specs.resolution), mp: pct(cams, (p) => p.specs.mp),
        maxFps: pct(cams, (p) => p.specs.maxFps), protection: pct(cams, (p) => p.specs.protection), sensor: pct(cams, (p) => p.specs.sensor),
        lens: pct(cams, (p) => p.specs.lens), codecs: pct(cams, (p) => p.specs.codecs), datasheet: pct(cams, (p) => p.datasheet),
        desc: pct(cams, (p) => p.desc), highlights: pct(cams, (p) => p.highlights.length), series: pct(cams, (p) => p.series),
      });
      const nvr = P.filter((p) => p.category === 'nvr');
      console.log('Recorders:', nvr.length, {
        image: pct(nvr, (p) => p.image), channels: pct(nvr, (p) => p.specs.channels), hddBays: pct(nvr, (p) => p.specs.hddBays),
        maxStorage: pct(nvr, (p) => p.specs.maxStorage), bandwidthIn: pct(nvr, (p) => p.specs.bandwidthIn),
      });
      if (data.specSource) console.log('Spec data:', data.specSource.url, 'generated', data.specSource.generatedAt);
      if (data.skipped.length) console.log(`Skipped (${data.skipped.length}):`, data.skipped.join('; '));
    })
    .catch((e) => { console.error('Axis fetch failed:', e.message); process.exitCode = 1; });
}
