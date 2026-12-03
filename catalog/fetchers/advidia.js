'use strict';
/*
 * Advidia product catalog fetcher (brand key "advidia"). Contract: catalog/SCHEMA.md.
 *
 * Source: www.advidia.com only. Discovery, cheapest first:
 *   1. robots.txt (rules, Crawl-delay, Sitemap: lines) -> XML sitemaps (product pages + image:loc)
 *   2. WordPress / WooCommerce JSON (wp-json types, wc/store products) if the site exposes them
 *   3. bounded same-site crawl from the home page as a last resort
 * Each product page is then read for JSON-LD, Open Graph tags and spec tables (table rows, dl, "Label: value"),
 * and the Advidia labels are normalised into the SCHEMA spec keys. Nothing is guessed: a value that the page
 * does not state is left out.
 *
 * Pages that redirect to another host are not followed (the host is reported instead), robots.txt is respected,
 * requests are sequential with `delayMs` between them, and a refusal (HTTP 403 / bot challenge) stops the run.
 *
 * CLI:  NODE_USE_ENV_PROXY=1 node catalog/fetchers/advidia.js [--limit N] [--out file.json]
 */
const fs = require('fs');
const path = require('path');
const { parse } = require('node-html-parser');

const BRAND = 'advidia';
const BRAND_NAME = 'Advidia';
const UA = 'CCTVStoragePlanner/1.0 (product catalog)';
const UA_TOKEN = 'CCTVStoragePlanner';
const ORIGINS = ['https://www.advidia.com', 'https://advidia.com'];
const OWN_HOST = /^(www\.)?advidia\.com$/i;
const MAX_STR = 120;
const MAX_DESC = 240;
const MAX_CRAWL_PAGES = 300;
const MAX_SITEMAPS = 40;

module.exports = { fetchCatalog };

/* ------------------------------------------------------------------ text helpers */

const clean = s => String(s == null ? '' : s).replace(/[   ]/g, ' ').replace(/\s+/g, ' ').trim();
function cut(s, max = MAX_STR) {
  s = clean(s);
  if (s.length <= max) return s;
  const head = s.slice(0, max - 1);
  const sp = head.lastIndexOf(' ');
  return (sp > max * 0.6 ? head.slice(0, sp) : head).replace(/[\s,;:/(-]+$/, '') + '…';
}
function sentences(s, max = MAX_DESC) {
  s = clean(s);
  if (s.length <= max) return s;
  const parts = s.match(/[^.!?]+[.!?]+(\s|$)/g) || [];
  let out = '';
  for (const p of parts) { if ((out + p).trim().length > max) break; out += p; }
  return out.trim() || cut(s, max);
}
const uniq = a => [...new Set(a.filter(Boolean))];
const errMsg = e => clean([e && e.message, e && e.cause && (e.cause.code || e.cause.message)].filter(Boolean).join(' / ')) || String(e);
function hostOf(u) { try { return new URL(u).hostname; } catch { return ''; } }
function abs(u, base) {
  if (!u) return null;
  u = String(u).trim();
  if (!u || /^(data|javascript|mailto|tel):/i.test(u)) return null;
  try { return new URL(u, base).href; } catch { return null; }
}
function decodeXml(s) {
  return String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();
}
const slugify = s => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/* ------------------------------------------------------------------ robots.txt */

function parseRobots(txt) {
  const groups = [], sitemaps = [];
  let cur = null, lastAgent = false;
  for (let line of String(txt || '').split(/\r?\n/)) {
    line = line.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'sitemap') { if (v) sitemaps.push(v); continue; }
    if (k === 'user-agent') {
      if (!cur || !lastAgent) { cur = { agents: [], rules: [], delay: null }; groups.push(cur); }
      cur.agents.push(v.toLowerCase()); lastAgent = true; continue;
    }
    lastAgent = false;
    if (!cur) continue;
    if (k === 'allow' || k === 'disallow') cur.rules.push({ allow: k === 'allow', path: v });
    else if (k === 'crawl-delay') { const n = parseFloat(v); if (isFinite(n)) cur.delay = n; }
  }
  const tok = UA_TOKEN.toLowerCase();
  let mine = groups.filter(g => g.agents.some(a => a !== '*' && tok.startsWith(a)));
  if (!mine.length) mine = groups.filter(g => g.agents.includes('*'));
  const rules = mine.flatMap(g => g.rules).filter(r => r.path)
    .map(r => ({ ...r, re: new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')) }));
  const delays = mine.map(g => g.delay).filter(d => d != null);
  return {
    sitemaps,
    crawlDelay: delays.length ? Math.max(...delays) : 0,
    allowed(url) {
      let p; try { const u = new URL(url); p = u.pathname + u.search; } catch { return false; }
      let best = null;
      for (const r of rules) {
        if (!r.re.test(p)) continue;
        if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
      }
      return !best || best.allow;
    }
  };
}

/* ------------------------------------------------------------------ HTTP client */

class Blocked extends Error {}

function makeClient({ fetch, log, delayMs }) {
  const st = { last: 0, robots: null, origin: ORIGINS[0], offsite: new Map(), netFail: 0, refused: 0, requests: 0 };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  async function pace() {
    const d = Math.max(delayMs, Math.min(st.robots ? st.robots.crawlDelay * 1000 : 0, 15000));
    const w = st.last + d - Date.now();
    if (w > 0) await wait(w);
    st.last = Date.now();
  }
  /* returns { ok, status, url, body } ; body is text (or parsed JSON when json:true) */
  async function get(url, { json = false, tries = 3, skipRobots = false } = {}) {
    if (!skipRobots && st.robots && !st.robots.allowed(url)) { log(`robots.txt disallows ${url} – skipped`); return { ok: false, status: -1, url }; }
    for (let i = 0; i < tries; i++) {
      await pace();
      st.requests++;
      let res;
      try {
        res = await fetch(url, { headers: { 'User-Agent': UA, Accept: json ? 'application/json' : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' } });
      } catch (e) {
        st.netFail++;
        log(`network error on ${url}: ${errMsg(e)}${i + 1 < tries ? ' – retrying' : ''}`);
        if (i + 1 < tries) await wait(2500 * (i + 1));
        continue;
      }
      st.netFail = 0;
      const finalUrl = (res && res.url) || url;
      const host = hostOf(finalUrl);
      if (host && !OWN_HOST.test(host)) {
        st.offsite.set(host, (st.offsite.get(host) || 0) + 1);
        log(`${url} redirects to ${finalUrl} (host ${host}, not used)`);
        return { ok: false, status: res.status, url: finalUrl, offsite: host };
      }
      if ((res.status === 429 || res.status === 503) && i + 1 < tries) {
        log(`HTTP ${res.status} on ${url} – waiting before one more try`);
        await wait(10000 * (i + 1));
        continue;
      }
      let body = '';
      try { body = await res.text(); } catch (e) { log(`could not read ${url}: ${errMsg(e)}`); }
      if (res.status === 403 || /captcha|cf-chl|challenge-platform|access denied|are you a robot|bot protection/i.test(res.ok ? '' : body)) {
        st.refused++;
        log(`HTTP ${res.status} (refused) on ${url}`);
        if (st.refused >= 3) throw new Blocked(`advidia.com refused automated access (HTTP ${res.status} on ${url}); stopped without retrying`);
        return { ok: false, status: res.status, url: finalUrl };
      }
      if (!res.ok) return { ok: false, status: res.status, url: finalUrl };
      st.refused = 0;
      if (json) {
        try { body = JSON.parse(body); } catch { return { ok: false, status: res.status, url: finalUrl, notJson: true }; }
      }
      return { ok: true, status: res.status, url: finalUrl, body };
    }
    if (st.netFail >= 9) throw new Error(`advidia.com is not answering (${st.netFail} network errors in a row, last on ${url})`);
    return { ok: false, status: 0, url, netError: true };
  }
  return { get, st };
}

/* ------------------------------------------------------------------ discovery */

const MODEL_RE = /\b([A-Z]{1,3}-(?:NVR-|DVR-)?\d{1,4}[A-Z0-9]*(?:-[A-Z0-9]{1,6})*)\b/;
const SLUG_MODEL_RE = /^(?:advidia-)?([a-z]{1,3}-(?:nvr-|dvr-)?\d{1,4}[a-z0-9]*(?:-[a-z0-9]{1,6})*)$/i;
const PRODUCT_PATH_RE = /\/(products?|cameras?|ip-cameras?|network-cameras?|nvrs?|recorders?|catalog)(\/|$)/i;
const NON_PRODUCT_PATH_RE = /\/(wp-content|wp-admin|wp-includes|feed|tag|author|category\/news|news|blog|press|events?|careers?|jobs|privacy|terms|cart|checkout|my-account|login|search|kb|documentation|downloads?)(\/|$)|\.(pdf|jpe?g|png|gif|webp|zip|exe|bin|mp4|xml)$/i;

function lastSeg(u) { try { return decodeURIComponent(new URL(u).pathname.replace(/\/+$/, '').split('/').pop() || ''); } catch { return ''; } }
function sameSite(u) { return OWN_HOST.test(hostOf(u)); }
function normUrl(u) { try { const x = new URL(u); x.hash = ''; return x.href; } catch { return u; } }
function productishUrl(u) {
  if (!sameSite(u) || NON_PRODUCT_PATH_RE.test(new URL(u).pathname)) return false;
  return SLUG_MODEL_RE.test(lastSeg(u)) || (PRODUCT_PATH_RE.test(new URL(u).pathname) && new URL(u).pathname.split('/').filter(Boolean).length >= 2);
}

async function readSitemaps(client, log, seeds) {
  const queue = uniq(seeds), seen = new Set(), pages = new Map();
  let used = null;
  while (queue.length && seen.size < MAX_SITEMAPS) {
    const sm = queue.shift();
    if (seen.has(sm)) continue;
    seen.add(sm);
    const r = await client.get(sm);
    if (!r.ok || !/<(urlset|sitemapindex)\b/i.test(r.body || '')) continue;
    const xml = r.body;
    if (/<sitemapindex\b/i.test(xml)) {
      const kids = [...xml.matchAll(/<sitemap>[\s\S]*?<loc>([\s\S]*?)<\/loc>[\s\S]*?<\/sitemap>/gi)].map(m => decodeXml(m[1]));
      // product-ish child sitemaps first, then pages; skip blog/author/tag sitemaps
      const rank = u => (/product|camera|nvr|recorder/i.test(u) ? 0 : /page/i.test(u) ? 1 : /post|author|tag|categor|news|blog|attachment|event|faq|kb/i.test(u) ? 9 : 2);
      kids.filter(u => rank(u) < 9).sort((a, b) => rank(a) - rank(b)).forEach(u => queue.push(u));
      log(`sitemap index ${sm}: ${kids.length} sitemaps`);
      continue;
    }
    let n = 0;
    for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
      const loc = (m[1].match(/<loc>([\s\S]*?)<\/loc>/i) || [])[1];
      if (!loc) continue;
      const u = normUrl(decodeXml(loc));
      const img = (m[1].match(/<image:loc>([\s\S]*?)<\/image:loc>/i) || [])[1];
      const fromProductMap = /product|camera|nvr|recorder/i.test(sm);
      if (fromProductMap ? sameSite(u) && !NON_PRODUCT_PATH_RE.test(new URL(u).pathname) : productishUrl(u)) {
        if (!pages.has(u)) { pages.set(u, { url: u, image: img ? decodeXml(img) : null, fromSitemap: sm }); n++; }
      }
    }
    if (n) { used = used || sm; log(`sitemap ${sm}: ${n} product pages`); }
  }
  return { pages: [...pages.values()], source: used };
}

async function readWordPress(client, log, origin) {
  const out = new Map();
  let source = null;
  // WooCommerce Store API (public, read-only)
  for (let page = 1; page <= 20; page++) {
    const r = await client.get(`${origin}/wp-json/wc/store/v1/products?per_page=100&page=${page}`, { json: true, tries: 1 });
    if (!r.ok || !Array.isArray(r.body) || !r.body.length) break;
    source = source || `${origin}/wp-json/wc/store/v1/products`;
    for (const p of r.body) {
      const u = p.permalink && normUrl(p.permalink);
      if (!u || !sameSite(u)) continue;
      out.set(u, {
        url: u, name: clean(p.name), image: p.images && p.images[0] && (p.images[0].src || p.images[0].thumbnail) || null,
        cats: (p.categories || []).map(c => clean(c.name)), desc: p.short_description || p.description || null,
        attrs: (p.attributes || []).map(a => [clean(a.name), (a.terms || []).map(t => clean(t.name)).join(', ')])
      });
    }
    if (r.body.length < 100) break;
  }
  if (out.size) { log(`WooCommerce Store API: ${out.size} products`); return { pages: [...out.values()], source }; }
  // WordPress custom post types that look like products
  const t = await client.get(`${origin}/wp-json/wp/v2/types`, { json: true, tries: 1 });
  if (!t.ok || !t.body || typeof t.body !== 'object') return { pages: [], source: null };
  const types = Object.values(t.body).filter(x => x && x.rest_base && /product|camera|nvr|recorder/i.test(`${x.slug} ${x.name} ${x.rest_base}`));
  for (const ty of types) {
    for (let page = 1; page <= 20; page++) {
      const r = await client.get(`${origin}/wp-json/wp/v2/${ty.rest_base}?per_page=100&page=${page}&_fields=link,title,slug`, { json: true, tries: 1 });
      if (!r.ok || !Array.isArray(r.body) || !r.body.length) break;
      source = source || `${origin}/wp-json/wp/v2/${ty.rest_base}`;
      for (const p of r.body) {
        const u = p.link && normUrl(p.link);
        if (u && sameSite(u)) out.set(u, { url: u, name: clean(p.title && (p.title.rendered || p.title)) });
      }
      if (r.body.length < 100) break;
    }
  }
  if (out.size) log(`WordPress REST (${types.map(x => x.rest_base).join(', ')}): ${out.size} product pages`);
  return { pages: [...out.values()], source };
}

function pageLinks(root, base) {
  return root.querySelectorAll('a[href]').map(a => ({ href: abs(a.getAttribute('href'), base), text: clean(a.text) })).filter(l => l.href);
}

async function crawl(client, log, origin, homeHtml, limit) {
  const queue = [], seen = new Set(), found = new Map();
  const push = u => { u = normUrl(u); if (!seen.has(u) && sameSite(u) && !NON_PRODUCT_PATH_RE.test(new URL(u).pathname)) { seen.add(u); queue.push(u); } };
  const handle = (html, base) => {
    const root = parse(html);
    for (const l of pageLinks(root, base)) {
      if (!sameSite(l.href)) continue;
      if (productishUrl(l.href)) { const u = normUrl(l.href); if (!found.has(u)) found.set(u, { url: u }); }
      if (/product|camera|nvr|recorder|dome|bullet|turret|ptz|fisheye|panoram|thermal|series|catalog|solution/i.test(new URL(l.href).pathname + ' ' + l.text)) push(l.href);
    }
  };
  seen.add(normUrl(origin + '/'));
  if (homeHtml) handle(homeHtml, origin + '/');
  let fetched = 0;
  while (queue.length && fetched < MAX_CRAWL_PAGES && found.size < limit * 3) {
    const u = queue.shift();
    const r = await client.get(u);
    fetched++;
    if (r.ok && typeof r.body === 'string') handle(r.body, r.url);
  }
  log(`crawl: ${fetched} pages read, ${found.size} product-like links`);
  return { pages: [...found.values()], source: found.size ? origin + '/' : null };
}

/* ------------------------------------------------------------------ product page parsing */

function jsonLd(root) {
  const out = [];
  for (const s of root.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const j = JSON.parse(s.rawText.trim());
      const walk = x => { if (!x) return; if (Array.isArray(x)) return x.forEach(walk); if (typeof x === 'object') { out.push(x); if (x['@graph']) walk(x['@graph']); } };
      walk(j);
    } catch { /* ignore broken JSON-LD */ }
  }
  return out;
}
const isType = (o, t) => [].concat(o['@type'] || []).some(x => String(x).toLowerCase() === t);
const meta = (root, key) => {
  const el = root.querySelector(`meta[property="${key}"]`) || root.querySelector(`meta[name="${key}"]`);
  return el ? clean(el.getAttribute('content')) : '';
};
/* text with block elements separated, so headings and paragraphs do not run together */
const blockText = el => clean(String(el.structuredText || el.text).replace(/\n+/g, ' \n '));
function cellText(el) {
  const html = el.innerHTML.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(li|p|div|h\d)>/gi, '\n');
  return parse(html).text.split('\n').map(clean).filter(Boolean).join('; ');
}

function specPairs(root, ldProduct) {
  const pairs = [];
  const add = (l, v) => {
    l = clean(l).replace(/\s*[:：]\s*$/, '');
    v = clean(v).replace(/^[:：]\s*/, '');
    if (l && v && l.length <= 60 && v.length <= 500 && l.toLowerCase() !== v.toLowerCase()) pairs.push([l, v]);
  };
  for (const tr of root.querySelectorAll('tr')) {
    const cells = tr.childNodes.filter(n => n.nodeType === 1 && /^(td|th)$/i.test(n.rawTagName));
    if (cells.length === 2) add(cells[0].text, cellText(cells[1]));
    else if (cells.length > 2 && clean(cells[0].text).length <= 60) add(cells[0].text, cells.slice(1).map(cellText).filter(Boolean).join(' / '));
  }
  for (const dl of root.querySelectorAll('dl')) {
    let label = null;
    for (const c of dl.childNodes) {
      if (c.nodeType !== 1) continue;
      const t = c.rawTagName.toLowerCase();
      if (t === 'dt') label = c.text; else if (t === 'dd' && label) { add(label, cellText(c)); label = null; }
    }
  }
  for (const el of root.querySelectorAll('[class*="spec"] > *, [class*="Spec"] > *, [class*="attribute"] > *')) {
    const kids = el.childNodes.filter(n => n.nodeType === 1);
    if (kids.length === 2 && !kids.some(k => /^(ul|ol|table|tbody|tr|dl|img)$/i.test(k.rawTagName)) && clean(kids[0].text).length <= 60) add(kids[0].text, cellText(kids[1]));
  }
  for (const el of root.querySelectorAll('li, p')) {
    const t = clean(el.text);
    const m = t.match(/^([A-Za-z][A-Za-z0-9 ./()&+-]{1,48})\s*:\s+(.{1,300})$/);
    if (m) add(m[1], m[2]);
  }
  for (const pv of [].concat((ldProduct && ldProduct.additionalProperty) || [])) {
    if (pv && pv.name && pv.value != null) add(pv.name, String(pv.value) + (pv.unitText ? ' ' + pv.unitText : ''));
  }
  return pairs;
}

/* --- value parsers */
function parseResolutions(s) {
  const out = [];
  for (const m of String(s).matchAll(/(\d{3,5})\s*(?:\(\s*H\s*\))?\s*[x×*]\s*(\d{3,5})/gi)) {
    const w = +m[1], h = +m[2];
    if (w >= 320 && h >= 240 && w <= 20000 && h <= 20000) out.push({ w, h, idx: m.index });
  }
  return out;
}
function bestRes(s) {
  const r = parseResolutions(s);
  if (!r.length) return null;
  return r.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a));
}
function mpFromText(s) {
  const m = String(s).match(/(\d{1,2}(?:\.\d)?)\s*(?:MP\b|-?megapixels?\b|M\s?pixels?\b)/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return n > 0 && n <= 60 ? n : null;
}
function mpFromRes(r) {
  const x = (r.w * r.h) / 1e6;
  return x >= 1.5 ? Math.round(x) : Math.round(x * 10) / 10;
}
function parseFps(s) {
  s = String(s);
  // "2688x1520@30fps", "30fps @ 2688x1520"
  const pairs = [];
  for (const m of s.matchAll(/(\d{3,5})\s*[x×*]\s*(\d{3,5})\s*(?:@|at|:|\()\s*(\d{1,3}(?:\.\d+)?)\s*(?:fps|f\/s|frames)/gi)) pairs.push({ a: m[1] * m[2], f: +m[3] });
  for (const m of s.matchAll(/(\d{1,3}(?:\.\d+)?)\s*(?:fps|f\/s|frames\/s(?:ec)?)\s*(?:@|at|\()\s*(\d{3,5})\s*[x×*]\s*(\d{3,5})/gi)) pairs.push({ a: m[2] * m[3], f: +m[1] });
  // "20fps @ 8MP", "8MP@20fps"
  for (const m of s.matchAll(/(\d{1,3}(?:\.\d+)?)\s*fps\s*(?:@|at)\s*(\d{1,2}(?:\.\d)?)\s*MP\b/gi)) pairs.push({ a: m[2] * 1e6, f: +m[1] });
  for (const m of s.matchAll(/(\d{1,2}(?:\.\d)?)\s*MP\s*(?:@|at)\s*(\d{1,3}(?:\.\d+)?)\s*fps/gi)) pairs.push({ a: m[1] * 1e6, f: +m[2] });
  if (pairs.length) {
    const top = Math.max(...pairs.map(p => p.a));
    const f = Math.max(...pairs.filter(p => p.a === top).map(p => p.f));
    return f > 0 && f <= 240 ? f : null;
  }
  // "main stream: ... 1~30fps" — take the main-stream part if streams are split
  const main = (s.match(/main[^;|]*?(?=sub|third|$)/i) || [s])[0];
  const nums = [...main.matchAll(/(\d{1,3}(?:\.\d+)?)\s*(?:fps|f\/s|frames?\s*(?:\/|per)\s*s(?:ec(?:ond)?)?)/gi)].map(m => +m[1]).filter(n => n > 0 && n <= 240);
  if (nums.length) return Math.max(...nums);
  const rng = main.match(/\b1\s*[~–-]\s*(\d{2,3})\b/);
  return rng && +rng[1] <= 240 ? +rng[1] : null;
}
function parseCodecs(s) {
  const out = [];
  if (/H\.?\s?265|HEVC/i.test(s)) out.push('H.265');
  if (/H\.?\s?264|AVC\b/i.test(s)) out.push('H.264');
  if (/M-?JPEG|MJPEG|Motion\s*JPEG/i.test(s)) out.push('MJPEG');
  if (/MPEG-?4\b/i.test(s)) out.push('MPEG-4');
  return out;
}
function parseSmartCodec(s) {
  const m = String(s).match(/H\.?\s?26[45]\s?\+|Smart\s?(?:Codec|H\.?\s?26[45]\+?|26[45])|U-?code|\+\s?H\.?26[45]|Smart\s?Stream/gi);
  return m ? uniq(m.map(x => clean(x).replace(/^H\s?(\d)/i, 'H.$1').replace(/^H\.?\s?(26[45])\s?\+$/i, 'H.$1+'))).join(', ') : null;
}
function parseMeters(s) {
  s = String(s);
  const m = s.match(/(\d{1,3}(?:\.\d+)?)\s*(?:m|meters?|metres?)\b/i);
  if (m) return +m[1];
  const f = s.match(/(\d{1,4})\s*(?:ft|feet|')(?![a-z])/i);
  return f ? Math.round(+f[1] * 0.3048) : null;
}
function parseProtection(s) {
  const out = [];
  for (const m of String(s).matchAll(/\bIP\s?(6[5-9]K?|5[4-9]|4[4-9])\b|\bIK\s?(0[6-9]|10\+?)\b|\bNEMA\s?(4X|4|6P?|12)\b|\bMIL-?STD-?810[A-H]?\b|\bEN\s?50155\b|\bEN\s?45545\b/gi)) {
    if (m[1]) out.push('IP' + m[1].toUpperCase());
    else if (m[2]) out.push('IK' + m[2]);
    else if (m[3]) out.push('NEMA ' + m[3].toUpperCase());
    else out.push(clean(m[0]).toUpperCase().replace(/\s+/g, ' '));
  }
  return uniq(out);
}
const firstInt = s => { const m = String(s).match(/\d+/); return m ? +m[0] : null; };

/* --- label → spec key mapping; [regex on label, key, applies-to] */
const CAM_LABELS = [
  [/^(max\.?|maximum)?\s*(image\s*|video\s*|effective\s*)?resolution|^image size|^effective pixels|^megapixels?|^main\s*stream(\s*resolution)?$/i, 'resolution'],
  [/image sensor|^sensor( type)?$|^imager$|^image device/i, 'sensor'],
  [/^lens( type)?$|^focal length|^lens focal|^aperture|^f[- ]?number|^iris|^zoom|optical zoom|^lens\b/i, 'lens'],
  [/field of view|^fov|angle of view|viewing angle|^horizontal (fov|angle)/i, 'fov'],
  [/frame rate|^fps|^max\.? fps|frames per second|^video frame/i, 'fps'],
  [/compression|codec|^video (format|encoding)|^encoding|^streaming format/i, 'codecs'],
  [/\bwdr\b|wide dynamic|dynamic range/i, 'wdr'],
  [/\bir\b|infrared|night vision|illuminator|^ir led|smart ir/i, 'ir'],
  [/min(imum|\.)?\s*illumination|low light|minimum lux|sensitivity/i, 'lowLight'],
  [/analytic|intelligen|smart (event|detection|function)|\bvca\b|\bai\b|deep learning|detection$/i, 'analytics'],
  [/^audio|audio (in|out|i\/o|compression)|microphone/i, 'audio'],
  [/^alarm|\bi\/o\b|^alarm (in|out)|^digital (in|out)|^input\/output/i, 'io'],
  [/sd card|micro ?sd|edge (storage|recording)|^(on-?board |local |onboard )?storage|^memory card/i, 'edgeStorage'],
  [/^power( supply| source| input| consumption)?$|^poe\b|power over ethernet/i, 'power'],
  [/ingress|^ip rating|weather|environmental (rating|protection)|vandal|impact|^protection|^rating|^ik\b|^nema/i, 'protection'],
  [/operating temp|^temperature|^operating (environment|conditions)/i, 'temp'],
  [/dimension|^size$|^product size/i, 'dimensions'],
  [/weight/i, 'weight'],
  [/^(form factor|camera type|product type|type)$/i, '_type']
];
const NVR_LABELS = [
  [/channel|ip camera inputs?|video inputs?|camera inputs?|ip video input|number of cameras|^cameras?$/i, 'channels'],
  [/incoming bandwidth|input bandwidth|^bandwidth|recording bandwidth|throughput/i, 'bandwidthIn'],
  [/hdd bays?|drive bays?|sata|hard (disk|drive)|^hdd|storage (bays|interface)|^disk/i, 'hdd'],
  [/max(imum)?\.? (storage|capacity)|storage capacity|^capacity/i, 'maxStorage'],
  [/raid/i, 'raid'],
  [/poe( ports?| interface| output)?$|^poe\b|built-in poe|power over ethernet/i, 'poe'],
  [/video output|^hdmi|^vga|^display|^monitor output|^output resolution/i, 'videoOut'],
  [/decod|playback (capability|resolution)|^live view/i, 'decoding'],
  [/compression|codec|^video format|^encoding/i, 'codecs'],
  [/^power( supply| source| input| consumption)?$/i, 'power'],
  [/operating temp|^temperature/i, 'temp'],
  [/dimension|^size$/i, 'dimensions'],
  [/weight/i, 'weight'],
  [/^(form factor|product type|type)$/i, '_type']
];

function mapSpecs(pairs, isNvr, titleText) {
  const specs = {}, raw = {};
  const table = isNvr ? NVR_LABELS : CAM_LABELS;
  for (const [label, value] of pairs) {
    const hit = table.find(([re]) => re.test(label));
    if (!hit) continue;
    const key = hit[1];
    (raw[key] = raw[key] || []).push({ label, value });
  }
  const firstVal = k => raw[k] && raw[k][0].value;
  const allVal = k => (raw[k] || []).map(x => x.value).join('; ');
  const set = (k, v) => { if (v != null && v !== '' && !(Array.isArray(v) && !v.length) && specs[k] == null) specs[k] = typeof v === 'string' ? cut(v) : v; };

  if (!isNvr) {
    const resText = allVal('resolution');
    const r = bestRes(resText) || bestRes(allVal('fps'));
    if (r) set('resolution', `${r.w}x${r.h}`);
    const mp = mpFromText(titleText) || mpFromText(resText);
    if (mp) set('mp', mp); else if (r) set('mp', mpFromRes(r));
    set('sensor', firstVal('sensor'));
    if (raw.lens) {
      const lensMain = raw.lens.find(x => /^lens( type)?$|^focal length|^lens focal/i.test(x.label)) || raw.lens[0];
      const extra = raw.lens.filter(x => x !== lensMain && /aperture|f[- ]?number|iris/i.test(x.label)).map(x => x.value);
      set('lens', [lensMain.value, ...extra.filter(v => !lensMain.value.includes(v))].join(', '));
    }
    set('fov', firstVal('fov'));
    const fps = parseFps(allVal('fps')) || parseFps(resText);
    if (fps) set('maxFps', fps);
    const codecText = allVal('codecs');
    set('codecs', parseCodecs(codecText));
    set('smartCodec', parseSmartCodec(codecText + ' ' + allVal('_type')));
    set('wdr', firstVal('wdr'));
    if (raw.ir) {
      const irVals = raw.ir.map(x => x.value);
      const withDist = raw.ir.find(x => parseMeters(x.value) != null && !/^(no|none|n\/a)\b/i.test(x.value));
      if (withDist) { set('irRange', parseMeters(withDist.value)); set('ir', withDist.value); }
      else if (!/^(no|none|n\/a)$/i.test(irVals[0])) set('ir', irVals[0]);
    }
    set('lowLight', allVal('lowLight'));
    set('analytics', allVal('analytics'));
    set('audio', allVal('audio'));
    set('io', allVal('io'));
    set('edgeStorage', firstVal('edgeStorage'));
    set('power', firstVal('power'));
    set('protection', parseProtection(allVal('protection')));
    set('temp', firstVal('temp'));
    set('dimensions', firstVal('dimensions'));
    set('weight', firstVal('weight'));
  } else {
    const ch = firstVal('channels');
    if (ch) { const n = firstInt(ch); if (n && n <= 512) set('channels', n); }
    const bw = firstVal('bandwidthIn');
    if (bw) { const m = bw.match(/(\d+(?:\.\d+)?)\s*(Mbps|Mb\/s|Gbps)/i); set('bandwidthIn', m ? `${m[1]} ${m[2].replace(/Mb\/s/i, 'Mbps')}` : bw); }
    if (raw.hdd) {
      const v = raw.hdd.map(x => x.value).join('; ');
      const bays = v.match(/(\d{1,2})\s*(?:x\s*)?(?:internal\s*)?(?:SATA|HDD|hard (?:disk|drive)s?|bays?|drives?)/i) || v.match(/^(\d{1,2})\b/);
      if (bays && +bays[1] <= 48) set('hddBays', +bays[1]);
      const cap = v.match(/(?:up to\s*)?(\d+(?:\.\d+)?)\s*TB(?:\s*(?:each|per (?:hdd|disk|drive|bay)))?/i);
      if (cap && !raw.maxStorage) set('maxStorage', specs.hddBays && /each|per/i.test(cap[0]) ? `${specs.hddBays} x ${cap[1]} TB` : cut(cap[0]));
    }
    set('maxStorage', firstVal('maxStorage'));
    set('raid', firstVal('raid') && !/^(no|none|n\/a|not supported)$/i.test(firstVal('raid')) ? firstVal('raid') : null);
    if (raw.poe) { const v = firstVal('poe'); if (!/^(no|none|n\/a)$/i.test(v)) { const n = firstInt(v); if (n != null && n <= 64) set('poePorts', n); } }
    set('videoOut', allVal('videoOut'));
    set('decoding', allVal('decoding'));
    set('codecs', parseCodecs(allVal('codecs')));
    set('power', firstVal('power'));
    set('temp', firstVal('temp'));
    set('dimensions', firstVal('dimensions'));
    set('weight', firstVal('weight'));
  }
  return { specs, typeText: allVal('_type') };
}

/* --- category, scope */
const CAT_RULES = [
  ['nvr', /\bnvrs?\b|\brecorders?\b|network video record|storage (appliance|server)|-nvr-/i],
  ['thermal', /\bthermal\b|radiometric|bi-?spectrum/i],
  ['multisensor', /multi-?sensor|multi-?directional|multi-?imager|multi-?head|multi-?lens|\b(dual|quad|two|three|four|2|3|4)[- ](sensor|lens|head|imager)s?\b/i],
  ['specialty', /explosion|ex-?proof|\batex\b|on-?board|in-?vehicle|body[- ]?worn|positioning camera/i],
  ['ptz', /\bptz\b|pan[- /]tilt|speed ?dome/i],
  ['panoramic', /fish-?eye|panoram|\b360\s*(°|deg|degree)|\b180\s*(°|deg|degree)/i],
  ['turret', /turret|eye-?ball/i],
  ['bullet', /\bbullets?\b/i],
  ['dome', /\bdomes?\b/i],
  ['box', /\bbox (camera|style)\b|\bbox\b(?! mount)/i],
  ['modular', /modular|covert|pinhole|\bmini\b|\bcube\b|micro[- ]camera/i]
];
// out of scope when the product title says so (accessories, analog / HD-over-coax, audio, intercom, licences) ...
const SKIP_TITLE_RE = /\b(mounts?|mounting|brackets?|adapters?|adaptors?|junction box|back ?box|pendant|wall arm|parapet|power suppl(y|ies)|injector|midspan|cables?|licen[cs]es?|sun ?shield|lens kit|analog|hd-?tvi|tvi|ahd|hd-?cvi|cvi|coax|dvrs?|intercoms?|door station|speakers?|microphones?|access control|card reader)\b/i;
// ... or when the breadcrumb / product category says so and the title does not name a camera or recorder
const SKIP_SECTION_RE = /\b(accessor(y|ies)|mounts?|software|vms|licen[cs]es?|audio|intercoms?|access control|analog|hd-?tvi|dvrs?|switch(es)?|monitors?|hard drives?|storage media|keyboards?|joysticks?|power suppl(y|ies)|cables?|encoders?|decoders?)\b/i;
const DISC_RE = /\b(discontinued|end[- ]of[- ]life|no longer (available|sold|manufactured)|legacy product|\beol\b)\b/i;

function categorise(text) {
  for (const [cat, re] of CAT_RULES) if (re.test(text)) return cat;
  return null;
}

function mainRoot(root) {
  for (const sel of ['header', 'footer', 'nav', 'aside', '[class*="related"]', '[class*="upsell"]', '[id*="related"]', '[class*="menu"]', '[class*="cookie"]', 'script', 'style', 'noscript', 'svg', 'form']) {
    root.querySelectorAll(sel).forEach(e => e.remove());
  }
  return root.querySelector('main') || root.querySelector('article') || root.querySelector('#content') || root.querySelector('[class*="product"]') || root.querySelector('body') || root;
}

function pickImage(ld, root, main, base, hint, model) {
  const cands = [];
  const fromLd = ld && [].concat(ld.image || []).map(x => (typeof x === 'string' ? x : x && (x.url || x.contentUrl)))[0];
  cands.push(fromLd, meta(root, 'og:image'), meta(root, 'twitter:image'), hint);
  const slug = model ? slugify(model) : '';
  const imgs = main.querySelectorAll('img').map(i => i.getAttribute('data-large_image') || i.getAttribute('data-src') || i.getAttribute('data-lazy-src') || i.getAttribute('src'));
  if (slug) cands.push(...imgs.filter(s => s && slugify(s).includes(slug)));
  cands.push(...main.querySelectorAll('[class*="gallery"] img, [class*="product"] img, figure img').map(i => i.getAttribute('data-large_image') || i.getAttribute('data-src') || i.getAttribute('src')));
  for (const c of cands) {
    const u = abs(c, base);
    if (u && /\.(jpe?g|png|webp)(\?|$)/i.test(u) && !/logo|icon|placeholder|sprite|banner/i.test(u)) return u;
  }
  return null;
}

function pickDatasheet(root, base) {
  const links = pageLinks(root, base).filter(l => /\.pdf(\?|#|$)/i.test(l.href));
  const score = l => {
    const t = `${l.text} ${lastSeg(l.href)}`;
    if (/manual|guide|quick|qsg|install|certific|declaration|ndaa|letter|brochure|catalog/i.test(t)) return 9;
    if (/data ?sheet|spec(ification)?s? ?sheet|specsheet/i.test(t)) return 0;
    if (/a&e|ae_spec|architect/i.test(t)) return 2;
    if (/spec/i.test(t)) return 1;
    return 9;
  };
  const best = links.map(l => ({ l, s: score(l) })).filter(x => x.s < 9).sort((a, b) => a.s - b.s)[0];
  return best ? best.l.href : null;
}

function pickHighlights(main) {
  const usable = ul => {
    if (ul.closest && ul.closest('nav, header, footer, [class*="menu"], [class*="breadcrumb"]')) return null;
    const items = ul.querySelectorAll('li').map(li => clean(li.text)).filter(t => t.length >= 4 && t.length <= 160);
    if (items.length < 2 || items.length > 15) return null;
    if (ul.querySelectorAll('a').length > items.length / 2) return null;
    if (items.filter(t => /^[^:]{1,48}:\s/.test(t)).length > items.length / 2) return null; // that's a spec list
    return items;
  };
  // a list right after a "Features / Highlights" heading wins
  for (const h of main.querySelectorAll('h2, h3, h4, h5, strong, b')) {
    if (!/feature|highlight|key (benefit|point)|benefits/i.test(h.text)) continue;
    let n = h.nextElementSibling || (h.parentNode && h.parentNode.nextElementSibling);
    for (let i = 0; n && i < 3; i++, n = n.nextElementSibling) {
      const ul = n.rawTagName && /^(ul|ol)$/i.test(n.rawTagName) ? n : n.querySelector && n.querySelector('ul, ol');
      const items = ul && usable(ul);
      if (items) return items.slice(0, 5).map(t => cut(t));
    }
  }
  for (const ul of main.querySelectorAll('ul')) {
    const items = usable(ul);
    if (items) return items.slice(0, 5).map(t => cut(t));
  }
  return [];
}

function pickDesc(ld, root, main, hint) {
  const cand = [ld && ld.description, hint, meta(root, 'og:description'), meta(root, 'description')]
    .map(x => clean(x && parse(String(x)).text)).filter(x => x && x.length >= 30 && !/^(advidia|home)\b.{0,30}$/i.test(x));
  if (cand.length) return sentences(cand[0]);
  const p = main.querySelectorAll('p').map(x => clean(x.text)).find(t => t.length >= 50 && !/^[^:]{1,48}:\s/.test(t) && !/cookie|copyright|©/i.test(t));
  return p ? sentences(p) : null;
}

function parseProduct(html, url, hint = {}) {
  const root = parse(html);
  const ld = jsonLd(root);
  const ldProduct = ld.find(o => isType(o, 'product')) || null;
  const crumbs = uniq([
    ...root.querySelectorAll('[class*="breadcrumb"] a, [class*="breadcrumb"] span, [class*="breadcrumb"] li').map(e => clean(e.text)),
    ...ld.filter(o => isType(o, 'breadcrumblist')).flatMap(o => [].concat(o.itemListElement || []).map(i => clean(i.name || (i.item && i.item.name))))
  ]).join(' / ');
  const cats = uniq([...(hint.cats || []), ...root.querySelectorAll('[class*="posted_in"] a, [rel="tag"]').map(a => clean(a.text))]);
  const h1 = clean((root.querySelector('h1') || {}).text);
  const title = clean((ldProduct && ldProduct.name) || h1 || meta(root, 'og:title') || hint.name || (root.querySelector('title') || {}).text)
    .replace(/\s*[|–—-]\s*Advidia.*$/i, '').trim();
  const titleAll = [title, h1, meta(root, 'og:title'), hint.name].filter(Boolean).join(' | ');

  let model = (title.match(MODEL_RE) || h1.match(MODEL_RE) || (ldProduct && String(ldProduct.sku || ldProduct.mpn || '').match(MODEL_RE)) || [])[1];
  if (!model) { const s = lastSeg(url).match(SLUG_MODEL_RE); if (s) model = s[1].toUpperCase(); }
  if (!model) model = clean(ldProduct && (ldProduct.mpn || ldProduct.sku));
  if (!model) return { skip: 'no model name on page' };

  const isNvrModel = /(^|-)NVR(-|$)/i.test(model);
  const section = `${crumbs} | ${cats.join(' ')}`;
  if (!isNvrModel && SKIP_TITLE_RE.test(title)) return { skip: `out of scope (${title.match(SKIP_TITLE_RE)[0]})` };
  if (!isNvrModel && SKIP_SECTION_RE.test(section) && !/camera|\bnvr\b|recorder/i.test(title)) return { skip: `out of scope (${section.match(SKIP_SECTION_RE)[0]})` };

  const main = mainRoot(root); // drops header / footer / nav / related products
  const mainText = blockText(main);
  if (DISC_RE.test(`${title} | ${section} | ${new URL(url).pathname}`)
    || main.querySelectorAll('[class*="badge"], [class*="label"], [class*="status"], [class*="notice"], [class*="alert"], h1, h2, h3').some(e => /^\s*(discontinued|end of life|eol|no longer available)\b/i.test(e.text))
    || /\bthis (product|model|camera|item) (has been|is) (discontinued|end[- ]of[- ]life)/i.test(mainText)) {
    return { skip: 'marked discontinued' };
  }
  const pairs = [...specPairs(main, ldProduct), ...(hint.attrs || [])];
  const preCat = isNvrModel ? 'nvr' : categorise(`${titleAll} | ${crumbs} | ${cats.join(' ')}`);
  const isNvr = preCat === 'nvr';
  const { specs, typeText } = mapSpecs(pairs, isNvr, titleAll);
  let category = preCat || categorise(typeText) || categorise(new URL(url).pathname.replace(/[-_/]/g, ' '));
  if (!category && pairs.length >= 5 && /camera/i.test(titleAll + crumbs)) category = 'specialty';
  if (!category) return { skip: 'form factor not stated (no category)' };
  if (category === 'nvr' && !isNvr) Object.assign(specs, mapSpecs(pairs, true, titleAll).specs);

  const seriesM = `${title} ${crumbs} ${cats.join(' ')}`.match(/\b([A-Z]{1,3})[- ]Series\b/) || (model.match(/^([A-Z]{1,3})-/) && mainText.match(new RegExp(`\\b(${model.match(/^([A-Z]{1,3})-/)[1]})[- ]Series\\b`)));
  const warr = mainText.match(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)[- ](?:\(\d+\)[- ])?years?(?:'s?)?\s+(?:limited\s+|manufacturer'?s?\s+|standard\s+)?warranty\b/i);
  const words = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const warrN = warr ? (words[warr[1].toLowerCase()] || +warr[1]) : null;

  return {
    product: {
      id: `${BRAND}:${slugify(model)}`,
      brand: BRAND,
      model,
      name: cut(title || model),
      category,
      series: seriesM ? `${seriesM[1]}-Series` : null,
      url,
      image: pickImage(ldProduct, root, main, url, hint.image, model),
      datasheet: pickDatasheet(root, url),
      desc: pickDesc(ldProduct, root, main, hint.desc),
      highlights: pickHighlights(main),
      warranty: warrN ? `${warrN} year${warrN > 1 ? 's' : ''}` : null,
      discontinued: false,
      specs
    }
  };
}

/* ------------------------------------------------------------------ brand info */

async function brandInfo(client, log, origin, homeHtml) {
  const info = {
    warranty: { summary: null, details: null, url: null },
    support: { portal: null, rma: null, firmware: null, contact: null, phone: null, notes: null }
  };
  // [regex on link text, regex on link path]
  const want = {
    warranty: [/warrant/i, /warrant/i],
    rma: [/\brma\b|return merchandise|returns? (policy|authori[sz]ation|request)|repairs?\b/i, /\brma\b|repair|returns?\b/i],
    firmware: [/firmware|downloads?\b|software/i, /firmware|downloads?\b/i],
    contact: [/contact/i, /contact/i],
    portal: [/^(tech(nical)? )?support$|help ?cent(er|re)|knowledge ?base/i, /\/(tech-?)?support\/?$|\/kb\/?$/i]
  };
  const found = {};
  const scan = (html, base) => {
    for (const l of pageLinks(parse(html), base)) {
      let p = ''; try { p = new URL(l.href).pathname; } catch { /* keep empty */ }
      if (/\.(jpe?g|png|gif|zip|exe|bin)$/i.test(p)) continue;
      for (const [k, [tre, pre]] of Object.entries(want)) if (!found[k] && (tre.test(l.text) || pre.test(p))) found[k] = l.href;
    }
  };
  if (homeHtml) scan(homeHtml, origin + '/');
  const texts = {};
  for (const k of ['portal', 'contact', 'warranty', 'rma']) {
    const u = found[k];
    if (!u || !sameSite(u) || /\.pdf(\?|$)/i.test(u) || texts[u] != null) continue;
    const r = await client.get(u);
    if (!r.ok) continue;
    texts[u] = r.body;
    scan(r.body, r.url);
  }
  info.support.portal = found.portal || null;
  info.support.rma = found.rma || null;
  info.support.firmware = found.firmware || null;
  info.support.contact = found.contact || null;
  info.warranty.url = found.warranty || null;

  const textOf = u => (u && texts[u] ? blockText(mainRoot(parse(texts[u]))) : '');
  // sentences that never cross a heading / paragraph boundary
  const sentencesOf = u => (u && texts[u] ? String(mainRoot(parse(texts[u])).structuredText || '').split(/\n+/)
    .flatMap(line => clean(line).match(/[^.!?]+(?:[.!?]+|$)/g) || []).map(clean).filter(Boolean) : []);
  // warranty terms, only from the warranty page itself
  const wt = textOf(found.warranty);
  if (wt) {
    const sents = sentencesOf(found.warranty);
    const dur = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)[- ]?(?:\(\d+\)[- ]?)?(years?|yrs?|months?)\b/i;
    const terms = sents.filter(s => /warrant/i.test(s) && dur.test(s));
    if (terms.length) {
      const words = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
      const parts = [];
      for (const s of terms) {
        const m = s.match(dur);
        const n = words[m[1].toLowerCase()] || +m[1];
        const unit = /^month/i.test(m[2]) ? 'tháng' : 'năm';
        const what = /nvr|recorder/i.test(s) ? 'đầu ghi' : /hard (disk|drive)|hdd/i.test(s) ? 'ổ cứng' : /accessor/i.test(s) ? 'phụ kiện' : /camera/i.test(s) ? 'camera' : '';
        const p = `${n} ${unit}${what ? ' ' + what : ''}`;
        if (!parts.includes(p)) parts.push(p);
      }
      info.warranty.summary = cut(parts.slice(0, 4).join(', '));
      info.warranty.details = sentences(terms.slice(0, 2).join(' '), 300);
    } else {
      const s = sents.find(x => /warrant/i.test(x) && x.length > 25);
      if (s) info.warranty.details = sentences(s, 300);
    }
  }
  // phone and short notes, from the support / contact pages only
  for (const u of [found.portal, found.contact].filter(Boolean)) {
    if (!texts[u]) continue;
    const r = parse(texts[u]);
    const tel = r.querySelectorAll('a[href^="tel:"]').map(a => clean(a.text) || a.getAttribute('href').slice(4))[0];
    const txt = textOf(u);
    const ph = tel || (txt.match(/(?:support|phone|call|tel)[^0-9+]{0,30}(\+?1?[\s.-]?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4})/i) || [])[1];
    if (ph && !info.support.phone) info.support.phone = clean(ph);
    const note = sentencesOf(u).find(x => x.length > 25 && /hours|monday|dealer|integrator|partner|authori[sz]ed|distributor/i.test(x));
    if (note && !info.support.notes) info.support.notes = cut(note, 200);
  }
  log(`brand info: warranty ${info.warranty.url ? 'found' : 'not found'}, support ${Object.entries(info.support).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none'}`);
  return info;
}

/* ------------------------------------------------------------------ main */

async function fetchCatalog({ fetch = globalThis.fetch, log = () => {}, delayMs = 350, limit = Infinity } = {}) {
  if (typeof fetch !== 'function') throw new Error('no fetch function available');
  const t0 = Date.now();
  const client = makeClient({ fetch, log, delayMs });

  // 1. robots.txt on www, then apex host
  let origin = null, robotsTxt = '';
  for (const o of ORIGINS) {
    const r = await client.get(`${o}/robots.txt`, { skipRobots: true });
    if (r.offsite) continue;
    if (r.ok || (r.status >= 400 && r.status < 500 && r.status !== 403)) { origin = o; robotsTxt = r.ok ? r.body : ''; break; }
  }
  if (!origin) {
    const off = [...client.st.offsite.keys()];
    throw new Error(off.length ? `advidia.com redirects to ${off.join(', ')} – product data is not on advidia.com` : 'advidia.com could not be reached (robots.txt did not load on www.advidia.com or advidia.com)');
  }
  client.st.robots = parseRobots(robotsTxt);
  log(`robots.txt read from ${origin}${client.st.robots.crawlDelay ? ` (crawl-delay ${client.st.robots.crawlDelay}s)` : ''}`);

  const home = await client.get(origin + '/');
  const homeHtml = home.ok ? home.body : '';

  // 2. discovery
  let disc = await readSitemaps(client, log, [...client.st.robots.sitemaps, `${origin}/sitemap_index.xml`, `${origin}/sitemap.xml`, `${origin}/wp-sitemap.xml`]);
  let source = disc.source;
  let candidates = disc.pages;
  const wp = await readWordPress(client, log, origin);
  if (wp.pages.length) {
    const byUrl = new Map(candidates.map(c => [c.url, c]));
    for (const p of wp.pages) byUrl.set(p.url, Object.assign({}, byUrl.get(p.url) || {}, p, { image: p.image || (byUrl.get(p.url) || {}).image }));
    candidates = [...byUrl.values()];
    source = source || wp.source;
  }
  if (!candidates.length) {
    const c = await crawl(client, log, origin, homeHtml, Number.isFinite(limit) ? limit : 1e9);
    candidates = c.pages; source = c.source;
  }
  log(`${candidates.length} candidate product pages`);

  // 3. product pages
  const products = [], ids = new Set(), skipped = {};
  let n = 0;
  for (const c of candidates) {
    if (products.length >= limit) break;
    n++;
    try {
      const r = await client.get(c.url);
      if (!r.ok) { const why = r.status === -1 ? 'disallowed by robots.txt' : r.offsite ? `redirects to ${r.offsite}` : `HTTP ${r.status}`; skipped[why] = (skipped[why] || 0) + 1; continue; }
      const out = parseProduct(r.body, r.url, c);
      if (out.skip) { skipped[out.skip] = (skipped[out.skip] || 0) + 1; log(`skip ${c.url}: ${out.skip}`); continue; }
      const p = out.product;
      if (ids.has(p.id)) { let i = 2; while (ids.has(`${p.id}-${i}`)) i++; p.id = `${p.id}-${i}`; }
      ids.add(p.id);
      products.push(p);
      log(`[${n}/${candidates.length}] ${p.model} – ${p.category}${p.specs.mp ? `, ${p.specs.mp}MP` : ''}${p.specs.channels ? `, ${p.specs.channels}ch` : ''}`);
    } catch (e) {
      if (e instanceof Blocked || /not answering/.test(e.message)) throw e;
      log(`error on ${c.url}: ${errMsg(e)} – skipped`);
    }
  }

  // 4. brand info
  let info;
  try { info = await brandInfo(client, log, origin, homeHtml); }
  catch (e) { if (e instanceof Blocked) throw e; log(`brand info failed: ${errMsg(e)}`); info = null; }

  const off = [...client.st.offsite.keys()];
  if (off.length) log(`note: some pages redirect to other hosts (${off.join(', ')}); those were not fetched`);
  if (Object.keys(skipped).length) log(`skipped: ${Object.entries(skipped).map(([k, v]) => `${v} × ${k}`).join('; ')}`);
  log(`${products.length} products in ${Math.round((Date.now() - t0) / 1000)} s, ${client.st.requests} requests`);
  if (!products.length) {
    throw new Error(off.length
      ? `no products on advidia.com – its pages redirect to ${off.join(', ')} (not fetched)`
      : `no products found on ${origin} (${candidates.length} candidate pages)`);
  }

  return {
    brand: BRAND,
    brandName: BRAND_NAME,
    source: source || origin + '/',
    fetchedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    info,
    products
  };
}

/* ------------------------------------------------------------------ CLI */

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const limit = opt('--limit') ? +opt('--limit') : Infinity;
  const out = path.resolve(opt('--out') || path.join(__dirname, '..', 'data', `${BRAND}.json`));
  const t0 = Date.now();
  fetchCatalog({ log: m => console.log(m), limit }).then(data => {
    const ps = data.products;
    if (!ps.length) {
      console.error(`No products fetched – ${out} left unchanged.`);
      process.exitCode = 1;
      return;
    }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(data, null, 2) + '\n');
    const cams = ps.filter(p => p.category !== 'nvr'), nvrs = ps.filter(p => p.category === 'nvr');
    const pct = (arr, f) => (arr.length ? `${Math.round((100 * arr.filter(f).length) / arr.length)}%` : '-');
    const byCat = {};
    for (const p of ps) byCat[p.category] = (byCat[p.category] || 0) + 1;
    console.log(`\nWrote ${ps.length} products to ${out} in ${Math.round((Date.now() - t0) / 1000)} s`);
    console.log('by category:', JSON.stringify(byCat));
    console.log(`cameras (${cams.length}): image ${pct(cams, p => p.image)}, resolution ${pct(cams, p => p.specs.resolution)}, mp ${pct(cams, p => p.specs.mp)}, maxFps ${pct(cams, p => p.specs.maxFps)}, codecs ${pct(cams, p => p.specs.codecs)}, irRange ${pct(cams, p => p.specs.irRange)}, protection ${pct(cams, p => p.specs.protection)}, datasheet ${pct(cams, p => p.datasheet)}`);
    console.log(`nvrs (${nvrs.length}): image ${pct(nvrs, p => p.image)}, channels ${pct(nvrs, p => p.specs.channels)}, bandwidthIn ${pct(nvrs, p => p.specs.bandwidthIn)}, hddBays ${pct(nvrs, p => p.specs.hddBays)}, poePorts ${pct(nvrs, p => p.specs.poePorts)}`);
  }).catch(e => {
    console.error(`Advidia fetch failed: ${e.message}`);
    process.exitCode = 1;
  });
}
