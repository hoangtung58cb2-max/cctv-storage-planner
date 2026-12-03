/* Product catalog view: browse Axis / Hanwha Vision / Advidia, details, side-by-side compare, pick for a camera group. */
(function () {
  'use strict';
  const BRANDS = { axis: 'Axis', hanwha: 'Hanwha Vision', advidia: 'Advidia' };
  const BRAND_ORDER = ['axis', 'hanwha', 'advidia'];
  const CATS = [
    ['dome', 'Camera Dome'], ['bullet', 'Camera Bullet (thân)'], ['turret', 'Camera Turret / Eyeball'], ['box', 'Camera Box'],
    ['ptz', 'Camera PTZ (quay quét)'], ['panoramic', 'Camera toàn cảnh / Fisheye'], ['multisensor', 'Camera đa cảm biến'],
    ['thermal', 'Camera nhiệt'], ['modular', 'Camera module / ẩn'], ['specialty', 'Camera chuyên dụng'], ['nvr', 'Đầu ghi NVR / Recorder']
  ];
  const CAT = Object.fromEntries(CATS), CAT_IDX = Object.fromEntries(CATS.map((c, i) => [c[0], i]));
  const MP_FILTERS = { all: 'Mọi độ phân giải', le2: '≤ 2MP', '3to5': '3 – 5MP', '6to8': '6 – 8MP', ge12: '≥ 12MP' };
  const SPECS = [
    ['mp', 'Độ phân giải (MP)', 'num', 'max'], ['resolution', 'Độ phân giải (px)', 'str'], ['sensor', 'Cảm biến', 'str'], ['lens', 'Ống kính', 'str'],
    ['fov', 'Góc nhìn', 'str'], ['maxFps', 'FPS tối đa', 'num', 'max'], ['codecs', 'Chuẩn nén', 'set'], ['smartCodec', 'Nén thông minh', 'str'],
    ['wdr', 'WDR', 'str'], ['irRange', 'Hồng ngoại (m)', 'num', 'max'], ['ir', 'Hồng ngoại', 'str'], ['lowLight', 'Độ nhạy sáng', 'str'],
    ['analytics', 'Phân tích AI', 'str'], ['audio', 'Âm thanh', 'str'], ['io', 'Cổng I/O', 'str'], ['edgeStorage', 'Lưu trữ trên camera', 'str'],
    ['channels', 'Số kênh', 'num', 'max'], ['bandwidthIn', 'Băng thông vào', 'str'], ['hddBays', 'Số khe HDD', 'num', 'max'], ['maxStorage', 'Dung lượng tối đa', 'str'],
    ['raid', 'RAID', 'str'], ['poePorts', 'Cổng PoE', 'num', 'max'], ['videoOut', 'Ngõ ra hình', 'str'], ['decoding', 'Giải mã', 'str'],
    ['power', 'Nguồn', 'str'], ['protection', 'Chuẩn bảo vệ', 'set'], ['temp', 'Nhiệt độ hoạt động', 'str'], ['dimensions', 'Kích thước', 'str'], ['weight', 'Trọng lượng', 'str']
  ];
  const MAX_CMP = 6, PAGE = 36;
  const PH = '<svg viewBox="0 0 24 24" class="ph" aria-hidden="true"><path d="M3 5h12l3 3v3l-3 3H3z"/><path d="M18 8.5l3-1v5l-3-1"/><path d="M7 14v4H3"/><circle cx="8" cy="9.5" r="1.6"/></svg>';

  let ctx = null, DATA = {}, PRODUCTS = [], BY_ID = new Map();
  const st = { brand: 'all', q: '', cat: 'all', mp: 'all', sort: 'cat', cmp: [], picking: null, open: {}, onlyDiff: false, busy: '' };
  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '';
  const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

  function setData(data) {
    DATA = {}; PRODUCTS = []; BY_ID = new Map();
    for (const b of BRAND_ORDER) {
      const d = data && data[b]; if (!d || !Array.isArray(d.products)) continue;
      DATA[b] = d;
      for (const p of d.products) {
        if (!p || !p.id || !p.model || !CAT[p.category]) continue;
        const q = Object.assign({}, p, { brand: b, specs: p.specs || {} });
        q._s = [q.model, q.name, q.series, q.desc, CAT[q.category], BRANDS[b]].join(' ').toLowerCase();
        PRODUCTS.push(q); BY_ID.set(q.id, q);
      }
    }
    st.cmp = st.cmp.filter(id => BY_ID.has(id));
  }
  const count = b => PRODUCTS.filter(p => b === 'all' || p.brand === b).length;
  const mpOk = (p) => {
    const mp = +p.specs.mp; if (st.mp === 'all') return true; if (!isFinite(mp) || !mp) return false;
    return st.mp === 'le2' ? mp <= 2.2 : st.mp === '3to5' ? mp > 2.2 && mp <= 5.5 : st.mp === '6to8' ? mp > 5.5 && mp <= 9 : mp > 9;
  };
  function filtered() {
    const words = st.q.toLowerCase().split(/\s+/).filter(Boolean);
    return PRODUCTS.filter(p => (st.brand === 'all' || p.brand === st.brand)
      && (st.cat === 'all' || (st.cat === 'cameras' ? p.category !== 'nvr' : p.category === st.cat))
      && mpOk(p) && words.every(w => p._s.includes(w)));
  }
  const byCatBrand = (a, b) => (CAT_IDX[a.category] - CAT_IDX[b.category]) || (BRAND_ORDER.indexOf(a.brand) - BRAND_ORDER.indexOf(b.brand)) || natural.compare(a.model, b.model);
  function sorted(list) {
    if (st.sort === 'model') return list.sort((a, b) => natural.compare(a.model, b.model));
    if (st.sort === 'mp') return list.sort((a, b) => ((+b.specs.mp || 0) - (+a.specs.mp || 0)) || byCatBrand(a, b));
    return list.sort(byCatBrand);
  }

  /* ---------- small renderers ---------- */
  // Vendor originals can be several MB; use the vendor's own resized copy when its URL scheme is known (falls back to the original on error).
  const sized = (u, big) => {
    const m = /^https:\/\/www\.axis\.com\/sites\/axis\/files\/(?!styles\/)([^?#]+\.(?:png|jpe?g))$/i.exec(u);
    return m ? `https://www.axis.com/sites/axis/files/styles/${big ? 'square_700x700_' : 'square_350x350'}/public/${m[1]}.webp` : u;
  };
  const img = (p, cls = '', big = false) => {
    if (!safeUrl(p.image)) return PH;
    const src = sized(p.image, big);
    return `<img class="${cls}" src="${esc(src)}" alt="${esc(p.model)}" loading="lazy" referrerpolicy="no-referrer" data-fb="1"${src !== p.image ? ` data-orig="${esc(p.image)}"` : ''}>`;
  };
  function chips(p) {
    const s = p.specs, out = [];
    if (p.category === 'nvr') {
      if (s.channels) out.push(s.channels + ' kênh'); if (s.hddBays) out.push(s.hddBays + ' HDD'); if (s.bandwidthIn) out.push(s.bandwidthIn); if (s.poePorts) out.push(s.poePorts + ' PoE');
    } else {
      if (s.mp) out.push(s.mp + 'MP'); if (s.maxFps) out.push(s.maxFps + ' fps'); if (s.irRange) out.push('IR ' + s.irRange + ' m');
      const ip = (s.protection || []).filter(x => /^IP|^IK/i.test(x)).slice(0, 2); out.push(...ip);
    }
    return out.map(c => `<span>${esc(c)}</span>`).join('');
  }
  function card(p) {
    const on = st.cmp.includes(p.id);
    return `<article class="pcard${on ? ' sel' : ''}">
      <button type="button" class="pimg" data-dv-detail="${esc(p.id)}" title="Xem chi tiết">${img(p)}</button>
      <div class="pbody"><div class="pmeta"><span class="bdg b-${p.brand}">${BRANDS[p.brand]}</span>${p.series ? `<span>${esc(p.series)}</span>` : ''}</div>
        <h4>${esc(p.model)}</h4><p>${esc(p.desc || p.name || '')}</p><div class="pchips">${chips(p)}</div></div>
      <div class="pacts"><label class="cmpchk"><input type="checkbox" data-dv-cmp="${esc(p.id)}"${on ? ' checked' : ''}>So sánh</label>
        <button type="button" class="btn sm" data-dv-detail="${esc(p.id)}">Chi tiết</button>
        ${st.picking != null ? `<button type="button" class="btn sm pri" data-dv-pick="${esc(p.id)}">Chọn</button>` : ''}</div></article>`;
  }
  function brandInfo() {
    const bs = st.brand === 'all' ? BRAND_ORDER.filter(b => DATA[b]) : [st.brand].filter(b => DATA[b]);
    if (!bs.length) return '';
    return `<div class="binfo">${bs.map(b => {
      const i = DATA[b].info || {}, w = i.warranty || {}, sp = i.support || {};
      const links = [['Hỗ trợ kỹ thuật', sp.portal], ['Bảo hành / RMA', sp.rma || w.url], ['Firmware', sp.firmware], ['Liên hệ', sp.contact]].filter(l => safeUrl(l[1]));
      return `<div class="bcard"><div class="bh"><span class="bdg b-${b}">${BRANDS[b]}</span><small>${count(b)} sản phẩm · cập nhật ${esc(fmtDate(DATA[b].fetchedAt))}</small></div>
        <div class="bw"><b>Bảo hành:</b> ${esc(w.summary || 'Xem chính sách của hãng')}</div>${w.details ? `<p>${esc(w.details)}</p>` : ''}
        ${sp.phone ? `<div class="bw"><b>Điện thoại:</b> ${esc(sp.phone)}</div>` : ''}${sp.notes ? `<p>${esc(sp.notes)}</p>` : ''}
        <div class="blinks">${links.map(l => `<a href="${esc(l[1])}" target="_blank" rel="noopener">${l[0]}</a>`).join('')}</div></div>`;
    }).join('')}</div>`;
  }
  const fmtDate = s => { const d = new Date(s); return isNaN(d) ? '—' : d.toLocaleDateString('vi-VN'); };

  function listHTML() {
    const items = sorted(filtered());
    if (!PRODUCTS.length) return `<div class="card empty">Chưa có dữ liệu danh mục. ${ctx.api ? 'Bấm “Cập nhật danh mục” để tải từ website các hãng.' : ''}</div>`;
    if (st.brand !== 'all' && !DATA[st.brand]) return `<div class="card empty">Chưa có dữ liệu ${BRANDS[st.brand]} trong bản này: website của hãng không truy cập được khi tạo danh mục.${ctx.api ? ' Có thể thử “Cập nhật danh mục ' + BRANDS[st.brand] + '”.' : ''}</div>`;
    if (!items.length) return '<div class="card empty">Không có sản phẩm phù hợp bộ lọc.</div>';
    const grid = (arr, key) => {
      const lim = st.open[key] ? arr.length : PAGE;
      return `<div class="pgrid">${arr.slice(0, lim).map(card).join('')}</div>${arr.length > lim ? `<button type="button" class="btn more" data-dv-more="${key}">Xem thêm ${arr.length - lim} sản phẩm</button>` : ''}`;
    };
    if (st.sort !== 'cat') return `<section class="psec"><h3>${items.length} sản phẩm</h3>${grid(items, 'flat')}</section>`;
    const out = [];
    for (const [c, label] of CATS) {
      const inCat = items.filter(p => p.category === c); if (!inCat.length) continue;
      out.push(`<section class="psec"><h3>${label} <small>${inCat.length} sản phẩm</small></h3>`);
      for (const b of BRAND_ORDER) {
        const arr = inCat.filter(p => p.brand === b); if (!arr.length) continue;
        out.push(`<div class="psub"><span class="bdg b-${b}">${BRANDS[b]}</span><small>${arr.length}</small></div>${grid(arr, c + ':' + b)}`);
      }
      out.push('</section>');
    }
    return out.join('');
  }
  function trayHTML() {
    if (!st.cmp.length) return '';
    const ps = st.cmp.map(id => BY_ID.get(id)).filter(Boolean);
    return `<div class="tray"><div class="tlist">${ps.map(p => `<span class="titem">${img(p, 'timg')}<b>${esc(p.model)}</b><button type="button" class="x" data-dv-cmp-rm="${esc(p.id)}" aria-label="Bỏ ${esc(p.model)}">×</button></span>`).join('')}</div>
      <div class="tray-acts"><span>${ps.length}/${MAX_CMP}</span><button type="button" class="btn" data-dv-cmp-clear="1">Bỏ chọn</button><button type="button" class="btn pri" data-dv-compare="1"${ps.length < 2 ? ' disabled title="Chọn ít nhất 2 sản phẩm"' : ''}>So sánh ${ps.length} sản phẩm</button></div></div>`;
  }

  function html() {
    const g = st.picking != null ? ctx.getGroups()[st.picking] : null;
    const upd = Object.values(DATA).map(d => d.fetchedAt).filter(Boolean).sort().pop();
    return `<div class="vh"><div><h1>Thiết bị</h1><p>Danh mục camera và đầu ghi Axis, Hanwha Vision, Advidia${upd ? ' · dữ liệu ngày ' + esc(fmtDate(upd)) : ''}. Chọn tối đa ${MAX_CMP} sản phẩm để so sánh.</p></div>
        <div class="acts">${ctx.api ? `<button type="button" class="btn" data-dv-update="1"${st.busy ? ' disabled' : ''} title="Tải lại danh mục mới nhất từ website hãng">${ctx.ic('refresh')}Cập nhật danh mục${st.brand !== 'all' ? ' ' + BRANDS[st.brand] : ''}</button>` : ''}</div></div>
      <div id="dv-busy" class="busy"${st.busy ? '' : ' hidden'}>${esc(st.busy)}</div>
      ${g ? `<div class="pickbar">Đang chọn thiết bị cho nhóm <b>${esc(g.name || 'Nhóm ' + (st.picking + 1))}</b>. Bấm “Chọn” trên sản phẩm. <button type="button" class="btn sm" data-dv-pick-cancel="1">Hủy</button></div>` : ''}
      <div class="dvbar">
        <div class="seg dvseg" role="group" aria-label="Hãng">${[['all', 'Tất cả']].concat(BRAND_ORDER.map(b => [b, BRANDS[b]])).map(([k, l]) => `<button type="button" data-dv-brand="${k}" class="${st.brand === k ? 'on' : ''}">${l} <small>${count(k)}</small></button>`).join('')}</div>
        <input class="in dvq" id="dv-q" type="search" placeholder="Tìm model, tên, dòng…" value="${esc(st.q)}" data-dv-q="1">
        <select class="in" id="dv-cat" data-dv-cat="1" aria-label="Loại sản phẩm"><option value="all">Tất cả loại</option><option value="cameras"${st.cat === 'cameras' ? ' selected' : ''}>Tất cả camera</option>${CATS.map(([k, l]) => `<option value="${k}"${st.cat === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <select class="in" id="dv-mp" data-dv-mp="1" aria-label="Độ phân giải">${Object.entries(MP_FILTERS).map(([k, l]) => `<option value="${k}"${st.mp === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <select class="in" id="dv-sort" data-dv-sort="1" aria-label="Sắp xếp"><option value="cat"${st.sort === 'cat' ? ' selected' : ''}>Theo loại & hãng</option><option value="model"${st.sort === 'model' ? ' selected' : ''}>Theo model A–Z</option><option value="mp"${st.sort === 'mp' ? ' selected' : ''}>Độ phân giải cao trước</option></select>
      </div>
      <div id="dv-binfo">${brandInfo()}</div>
      <div id="dv-list">${listHTML()}</div>
      <div id="dv-tray">${trayHTML()}</div>`;
  }
  const refreshList = () => { const l = $('#dv-list'); if (l) l.innerHTML = listHTML(); refreshTray(); };
  const refreshTray = () => { const t = $('#dv-tray'); if (t) t.innerHTML = trayHTML(); };
  const rerender = () => { const c = $('#dv-root'); if (c) c.innerHTML = html(); };

  /* ---------- modal: detail + compare ---------- */
  function modal(inner, wide) {
    const m = $('#modal'); m.innerHTML = `<div class="mbox${wide ? ' wide' : ''}" role="dialog" aria-modal="true">${inner}</div>`; m.hidden = false;
    const f = m.querySelector('[data-dv-close]'); if (f) f.focus();
  }
  const closeModal = () => { const m = $('#modal'); m.hidden = true; m.innerHTML = ''; };
  const val = (p, k) => { const v = p.specs[k]; return Array.isArray(v) ? v.join(', ') : v; };
  function detail(id) {
    const p = BY_ID.get(id); if (!p) return;
    const info = (DATA[p.brand] || {}).info || {}, w = info.warranty || {}, sp = info.support || {};
    const rows = SPECS.filter(([k]) => val(p, k) != null && val(p, k) !== '').map(([k, l]) => `<tr><th>${l}</th><td>${esc(val(p, k))}</td></tr>`).join('');
    const on = st.cmp.includes(p.id);
    modal(`<div class="mh"><div><span class="bdg b-${p.brand}">${BRANDS[p.brand]}</span> <small>${CAT[p.category]}${p.series ? ' · ' + esc(p.series) : ''}</small><h2>${esc(p.model)}</h2></div><button type="button" class="btn sq ghost" data-dv-close="1" aria-label="Đóng">×</button></div>
      <div class="mbody dgrid"><div class="dimg">${img(p, '', true)}</div><div>
        ${p.name && p.name !== p.model ? `<h3>${esc(p.name)}</h3>` : ''}<p>${esc(p.desc || '')}</p>
        ${(p.highlights || []).length ? `<ul class="dhl">${p.highlights.slice(0, 5).map(h => `<li>${esc(h)}</li>`).join('')}</ul>` : ''}
        <div class="wbox"><div><b>Bảo hành:</b> ${esc(p.warranty || w.summary || 'Theo chính sách của hãng')}</div>
          <div class="blinks">${[['Trang sản phẩm', p.url], ['Datasheet', p.datasheet], ['Hỗ trợ kỹ thuật', sp.portal], ['RMA', sp.rma || w.url], ['Firmware', sp.firmware]].filter(l => safeUrl(l[1])).map(l => `<a href="${esc(l[1])}" target="_blank" rel="noopener">${l[0]}</a>`).join('')}</div></div>
        <div class="dacts"><button type="button" class="btn" data-dv-cmp-toggle="${esc(p.id)}">${on ? 'Bỏ khỏi so sánh' : 'Thêm vào so sánh'}</button>${st.picking != null ? `<button type="button" class="btn pri" data-dv-pick="${esc(p.id)}">Chọn cho nhóm này</button>` : ''}</div>
      </div></div>
      <div class="mbody"><table class="spec">${rows || '<tr><td>Chưa có thông số chi tiết. Xem datasheet của hãng.</td></tr>'}</table></div>`);
  }

  const norm = (k, type, v) => {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) return null;
    if (type === 'num') { const n = parseFloat(v); return isFinite(n) ? Math.round(n * 10) / 10 : null; }
    if (type === 'set') return [...new Set((Array.isArray(v) ? v : String(v).split(/[,;/]/)).map(x => String(x).toUpperCase().replace(/[\s.\-]/g, '')).filter(Boolean))].sort().join('|');
    return String(v).toLowerCase().replace(/[–—]/g, '-').replace(/[^\p{L}\p{N}.+\-]+/gu, ' ').trim();
  };
  function compareRows(ps) {
    const rows = [
      ['_brand', 'Hãng', ps.map(p => BRANDS[p.brand])], ['_cat', 'Loại', ps.map(p => CAT[p.category])], ['_series', 'Dòng', ps.map(p => p.series || null)],
      ...SPECS.map(([k, l]) => [k, l, ps.map(p => val(p, k) ?? null)]),
      ['_warranty', 'Bảo hành', ps.map(p => p.warranty || ((DATA[p.brand] || {}).info || {}).warranty?.summary || null)]
    ];
    return rows.filter(r => r[2].some(v => v != null && v !== '')).map(([k, l, vs]) => {
      const def = SPECS.find(s => s[0] === k) || [k, l, 'str'];
      const keys = ps.map(p => norm(k, def[2], k[0] === '_' ? vs[ps.indexOf(p)] : (p.specs[k] ?? null)));
      const same = keys.every(x => x != null && x === keys[0]);
      let best = null;
      if (!same && def[3] === 'max') { const nums = keys.filter(x => x != null); if (nums.length) best = Math.max(...nums); }
      return { k, l, vs, keys, same, best };
    });
  }
  function compare() {
    const ps = st.cmp.map(id => BY_ID.get(id)).filter(Boolean).sort(byCatBrand);
    if (ps.length < 2) return;
    const rows = compareRows(ps).filter(r => !st.onlyDiff || !r.same);
    const nSame = compareRows(ps).filter(r => r.same).length, nAll = compareRows(ps).length;
    modal(`<div class="mh"><div><h2>So sánh ${ps.length} sản phẩm</h2><small>${nSame} điểm tương đương, ${nAll - nSame} điểm khác nhau</small></div>
        <div class="mhacts"><span class="lgd"><i class="eq"></i>Tương đương <i class="df"></i>Khác nhau <b>Đậm</b> = tốt hơn</span>
        <label class="chk"><input type="checkbox" data-dv-onlydiff="1"${st.onlyDiff ? ' checked' : ''}>Chỉ hiện điểm khác nhau</label>
        <button type="button" class="btn" data-dv-cmp-xlsx="1">${ctx.ic('xlsx')}Xuất Excel</button><button type="button" class="btn sq ghost" data-dv-close="1" aria-label="Đóng">×</button></div></div>
      <div class="mbody scroll"><table class="cmpt"><thead><tr><th></th>${ps.map(p => `<th><div class="cimg">${img(p)}</div><span class="bdg b-${p.brand}">${BRANDS[p.brand]}</span><b>${esc(p.model)}</b><small>${CAT[p.category]}</small><div class="cacts"><button type="button" class="btn sm" data-dv-detail="${esc(p.id)}">Chi tiết</button>${st.picking != null ? `<button type="button" class="btn sm pri" data-dv-pick="${esc(p.id)}">Chọn</button>` : ''}<button type="button" class="btn sm ghost" data-dv-cmp-rm="${esc(p.id)}">Bỏ</button></div></th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => `<tr><th>${r.l}<small class="${r.same ? 't-eq' : 't-df'}">${r.same ? 'Tương đương' : 'Khác nhau'}</small></th>${r.vs.map((v, i) => `<td class="${r.same ? 'eq' : 'df'}${r.best != null && r.keys[i] === r.best ? ' best' : ''}">${v == null || v === '' ? '<span class="na">—</span>' : esc(Array.isArray(v) ? v.join(', ') : v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`, true);
  }
  function compareXlsx() {
    const X = window.XLSX; if (!X) return;
    const ps = st.cmp.map(id => BY_ID.get(id)).filter(Boolean).sort(byCatBrand), rows = compareRows(ps);
    const aoa = [['Thông số', ...ps.map(p => p.model), 'Đánh giá'], ...rows.map(r => [r.l, ...r.vs.map(v => v == null ? '' : Array.isArray(v) ? v.join(', ') : v), r.same ? 'Tương đương' : 'Khác nhau']),
      ['Trang sản phẩm', ...ps.map(p => p.url || ''), '']];
    const ws = X.utils.aoa_to_sheet(aoa); ws['!cols'] = [{ wch: 22 }, ...ps.map(() => ({ wch: 34 })), { wch: 14 }];
    const wb = X.utils.book_new(); X.utils.book_append_sheet(wb, ws, 'So sánh');
    ctx.saveXlsx(wb, 'so-sanh-thiet-bi');
  }

  function toggleCmp(id, on) {
    const i = st.cmp.indexOf(id);
    if (on === undefined) on = i < 0;
    if (on && i < 0) { if (st.cmp.length >= MAX_CMP) { ctx.toast(`Chỉ so sánh tối đa ${MAX_CMP} sản phẩm`, true); return false; } st.cmp.push(id); }
    if (!on && i >= 0) st.cmp.splice(i, 1);
    return true;
  }

  async function updateCatalog() {
    if (!ctx.api || st.busy) return;
    const brands = st.brand === 'all' ? BRAND_ORDER.slice() : [st.brand];
    if (!confirm(`Tải lại danh mục ${brands.map(b => BRANDS[b]).join(', ')} từ website của hãng?\n\nCần Internet. Có thể mất vài phút (Hanwha Vision khoảng 8–10 phút). Dữ liệu hiện tại vẫn dùng được cho tới khi tải xong.`)) return;
    st.busy = 'Đang tải danh mục từ website ' + brands.map(b => BRANDS[b]).join(', ') + '…'; showBusy();
    const btn = $('[data-dv-update]'); if (btn) btn.disabled = true;
    try {
      const res = await ctx.api.updateCatalog(brands);
      const merged = Object.assign({}, DATA);
      for (const [b, d] of Object.entries(res.data || {})) merged[b] = d;
      setData(merged); ctx.onData && ctx.onData();
      const errs = Object.entries(res.errors || {});
      const ok = Object.keys(res.data || {}).map(b => BRANDS[b] + ' (' + res.data[b].products.length + ' sản phẩm)');
      const bad = errs.map(([b, e]) => BRANDS[b] + ': ' + e).join('; ');
      ctx.toast(ok.length ? 'Đã cập nhật ' + ok.join(', ') + (bad ? '. Không cập nhật được ' + bad : '') : 'Không cập nhật được. ' + bad, !!errs.length);
    } catch (e) { ctx.toast('Không cập nhật được danh mục: ' + (e && e.message || e), true); }
    st.busy = ''; rerender();
  }
  const showBusy = () => { const b = $('#dv-busy'); if (b) { b.hidden = !st.busy; b.textContent = st.busy; } };

  /* ---------- events (called by app.js) ---------- */
  function onClick(e) {
    const t = e.target.closest('[data-dv-brand],[data-dv-more],[data-dv-detail],[data-dv-pick],[data-dv-pick-cancel],[data-dv-compare],[data-dv-cmp-rm],[data-dv-cmp-clear],[data-dv-cmp-toggle],[data-dv-close],[data-dv-update],[data-dv-cmp-xlsx]');
    if (!t) { if (e.target.id === 'modal') { closeModal(); return true; } return false; }
    const d = t.dataset;
    if (d.dvBrand) { st.brand = d.dvBrand; st.open = {}; rerender(); }
    else if (d.dvMore) { st.open[d.dvMore] = true; refreshList(); }
    else if (d.dvDetail) detail(d.dvDetail);
    else if (d.dvPick) { const p = BY_ID.get(d.dvPick), i = st.picking; if (p && i != null) { st.picking = null; closeModal(); ctx.onPick(i, p); } }
    else if (d.dvPickCancel) { st.picking = null; ctx.onPickCancel(); }
    else if (d.dvCompare) compare();
    else if (d.dvCmpRm) { toggleCmp(d.dvCmpRm, false); refreshList(); if (!$('#modal').hidden && $('.cmpt')) { st.cmp.length >= 2 ? compare() : closeModal(); } }
    else if (d.dvCmpClear) { st.cmp = []; refreshList(); }
    else if (d.dvCmpToggle) { toggleCmp(d.dvCmpToggle); refreshList(); detail(d.dvCmpToggle); }
    else if (d.dvClose) closeModal();
    else if (d.dvUpdate) updateCatalog();
    else if (d.dvCmpXlsx) compareXlsx();
    return true;
  }
  function onInput(e) {
    const t = e.target, d = t.dataset || {};
    if (d.dvCmp) { if (!toggleCmp(d.dvCmp, t.checked)) t.checked = false; const c = t.closest('.pcard'); if (c) c.classList.toggle('sel', t.checked); refreshTray(); return true; }
    if (d.dvQ) { st.q = t.value; st.open = {}; refreshList(); return true; }
    if (d.dvCat) { st.cat = t.value; st.open = {}; refreshList(); return true; }
    if (d.dvMp) { st.mp = t.value; st.open = {}; refreshList(); return true; }
    if (d.dvSort) { st.sort = t.value; st.open = {}; refreshList(); return true; }
    if (d.dvOnlydiff) { st.onlyDiff = t.checked; compare(); return true; }
    return false;
  }
  // Broken vendor image -> placeholder (inline handlers are blocked by CSP).
  document.addEventListener('error', e => {
    const t = e.target; if (!t || t.tagName !== 'IMG' || !t.dataset.fb) return;
    if (t.dataset.orig) { const o = t.dataset.orig; delete t.dataset.orig; t.src = o; return; }
    const s = document.createElement('span'); s.innerHTML = PH; t.replaceWith(s.firstChild);
  }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

  window.Devices = {
    BRANDS, CAT,
    init(c) {
      ctx = c; setData(window.CATALOG_DATA || {});
      if (c.api && c.api.onCatalogProgress) c.api.onCatalogProgress(p => { if (st.busy) { st.busy = 'Đang cập nhật ' + (BRANDS[p.brand] || p.brand) + ': ' + p.msg; showBusy(); } });
    },
    setData, html: () => `<div id="dv-root">${html()}</div>`,
    get: id => BY_ID.get(id), brandInfo: b => (DATA[b] || {}).info || null, hasData: () => PRODUCTS.length > 0,
    pick(i) { st.picking = i; if (st.cat === 'nvr' || st.cat === 'all') st.cat = 'cameras'; },
    cancelPick() { st.picking = null; }, isPicking: () => st.picking != null,
    onClick, onInput, closeModal
  };
})();
