/* UI layer: renders views, handles editing, files and export. */
(function () {
  'use strict';
  const C = window.Calc, F = C.fmt, api = window.api || null, D = window.Devices;
  const APP = 'CCTV Storage Planner', LS = 'csp-autosave-v1';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

  const IC = {
    project: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    cameras: '<path d="M3 5h12l3 3v3l-3 3H3z"/><path d="M18 8.5l3-1v5l-3-1"/><path d="M7 14v4H3"/><circle cx="8" cy="9.5" r="1.6"/>',
    devices: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><path d="M17.25 14v6.5M14 17.25h6.5"/>',
    storage: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
    method: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15v3M8 18h.01M12 18h.01"/>',
    report: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
    new: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 11v6M9 14h6"/>',
    open: '<path d="M4 20h13.5a2 2 0 0 0 1.9-1.4L21.5 11H7.4a2 2 0 0 0-1.9 1.4L3.5 18.6"/><path d="M3.5 18.6V6a2 2 0 0 1 2-2h4l2 2H17a2 2 0 0 1 2 2v3"/>',
    save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-7H7v7M7 3v5h8"/>',
    pdf: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M5 20h14"/>',
    print: '<path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
    xlsx: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.9-3.9L3 9.5"/><path d="M3 4v5.5h5.5"/><path d="M4 13a8 8 0 0 0 14.9 3.9L21 14.5"/><path d="M21 20v-5.5h-5.5"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>'
  };
  const ic = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${IC[n] || ''}</svg>`;
  const LOGO = '<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#1559d6"/><rect x="13" y="15" width="38" height="9" rx="3" fill="#fff"/><rect x="13" y="28" width="38" height="9" rx="3" fill="#fff" opacity=".82"/><rect x="13" y="41" width="38" height="9" rx="3" fill="#fff" opacity=".64"/></svg>';
  const LV_SHORT = { low: 'Thấp', med: 'Vừa', high: 'Cao' };
  const BSHORT = { axis: 'Axis', hanwha: 'Hanwha', advidia: 'Advidia' };
  const DEF_TITLE = 'Báo cáo tính toán dung lượng lưu trữ camera';
  const NAV = [['project', 'Thông tin dự án'], ['cameras', 'Danh sách camera'], ['devices', 'Thiết bị'], ['storage', 'Lưu trữ & RAID'], ['method', 'Phương pháp tính'], ['report', 'Report']];

  let S = null, view = 'cameras', filePath = null, dirty = false, R = null, ALL = {};
  try {
    const v = JSON.parse(localStorage.getItem(LS) || 'null');
    if (v && v.state) { S = C.sanitize(v.state); filePath = v.path || null; dirty = !!v.dirty; view = NAV.some(n => n[0] === v.view) ? v.view : view; }
  } catch (e) { S = null; }
  if (!S) S = C.sample();

  const autosave = () => { try { localStorage.setItem(LS, JSON.stringify({ state: S, path: filePath, dirty, view })); } catch (e) { /* storage unavailable */ } };
  const fmtDate = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : (s || '—'); };
  const fname = () => (S.project.name || 'du-an').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'du-an';

  /* ---------- shared pieces ---------- */
  const compBar = x => {
    const t = x.parts.reduce((s, p) => s + p.tb, 0) || 1;
    return `<div><div class="bar">${x.parts.map(p => `<i class="${p.cls}" style="width:${(p.tb / t * 100).toFixed(2)}%" title="${esc(p.nm)}: ${F.tb(p.tb)}"></i>`).join('')}</div>
      <div class="legend">${x.parts.map(p => `<span><s class="${p.cls}"></s>${esc(p.nm)} <b>${F.tb(p.tb)}</b></span>`).join('')}</div></div>`;
  };
  const diskRow = x => {
    const n = Math.min(x.dk.n, 72), dn = x.dk.n ? Math.round(x.dk.d * n / x.dk.n) : 0;
    return `<div class="disks" title="${x.dk.n} ổ">${Array.from({ length: n }, (_, i) => `<i${i >= dn ? ' class="p"' : ''}></i>`).join('')}${x.dk.n > n ? `<em>+${x.dk.n - n} ổ</em>` : ''}</div>`;
  };
  const opt = (obj, v) => Object.entries(obj).map(([a, b]) => `<option value="${a}"${a === String(v) ? ' selected' : ''}>${esc(typeof b === 'object' ? b.n : b)}</option>`).join('');
  const devWarranty = dv => {
    if (!dv) return '';
    const p = D && D.get(dv.id), info = D && D.brandInfo(dv.brand);
    return (p && p.warranty) || (info && info.warranty && info.warranty.summary) || '';
  };
  const devCat = dv => (dv && D && D.CAT[dv.category]) || '';
  const devBrand = dv => (dv && D && D.BRANDS[dv.brand]) || (dv && dv.brand) || '';
  const devLabel = dv => { const bn = BSHORT[dv.brand] || dv.brand || ''; return dv.model.toLowerCase().startsWith(bn.toLowerCase()) ? dv.model : bn + ' ' + dv.model; };

  /* ---------- shell ---------- */
  function renderNav() {
    $('#nav').innerHTML = NAV.map(([k, l], i) => `<button type="button" data-nav="${k}" title="${l}" class="${view === k ? 'on' : ''}"${view === k ? ' aria-current="page"' : ''}>${ic(k)}<span>${l}</span>${api ? `<span class="k">Ctrl+${i + 1}</span>` : ''}</button>`).join('');
  }
  function renderSeg() {
    const seg = $('#seg');
    if (seg.children.length) { for (const b of seg.children) { const on = b.dataset.m === S.m; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); } return; }
    seg.innerHTML = Object.entries(C.METHODS).map(([k, m]) => `<button type="button" data-m="${k}" class="${S.m === k ? 'on' : ''}" aria-pressed="${S.m === k}">${m.name}</button>`).join('');
  }
  function renderActs() {
    $('#tacts').innerHTML = `<button class="btn" type="button" data-act="new" title="Dự án mới (Ctrl+N)">${ic('new')}<span class="lbl">Mới</span></button>
      <button class="btn" type="button" data-act="open" title="Mở dự án (Ctrl+O)">${ic('open')}<span class="lbl">Mở</span></button>
      <button class="btn" type="button" data-act="save" title="Lưu dự án (Ctrl+S)">${ic('save')}<span class="lbl">Lưu</span></button>
      <button class="btn pri" type="button" data-act="pdf" title="Xuất report PDF (Ctrl+E)">${ic('pdf')}<span class="lbl">Xuất PDF</span></button>`;
  }
  function renderHead() {
    $('#pname').textContent = S.project.name || 'Dự án chưa đặt tên';
    $('#pfile').innerHTML = (dirty ? '<span class="dot">● Chưa lưu thay đổi</span> · ' : '') + esc(filePath || 'Chưa lưu thành file');
    document.title = (dirty ? '• ' : '') + (S.project.name || 'Dự án') + ' — ' + APP;
  }
  function renderKpis() {
    const x = R, has = x.cams > 0;
    $('#kpis').innerHTML = [
      ['Tổng camera', has ? F.nf(x.cams, 0) : '—', S.groups.length + ' nhóm'],
      ['Băng thông ghi', has ? F.mb(x.bw) : '—', 'Tổng tối đa'],
      ['Dung lượng/ngày', has ? F.tb(x.dayGB / 1000) : '—', 'Theo ' + x.m.name],
      ['Archive ' + x.days + ' ngày', has ? F.tb(x.arch) : '—', 'Chưa gồm dự phòng'],
      ['Dung lượng cần', has ? F.tb(x.need) : '—', (x.m.extra ? 'Dự phòng ' + F.nf(x.hr, 0) + '% + dự trữ Nx' : 'Gồm dự phòng ' + F.nf(x.hr, 0) + '%'), 'main'],
      ['Ổ cứng đề xuất', has ? x.dk.n + ' × ' + x.hdd + ' TB' : '—', C.RAID[S.st.raid] + (x.nvr ? ' · ' + x.nvr + ' NVR' : '')]
    ].map(([l, v, s, c]) => `<div class="kpi ${c || ''}"><small>${l}</small><b>${v}</b><span>${esc(s)}</span></div>`).join('');
  }

  /* ---------- views ---------- */
  const fld = (k, label, type = 'text', full = false, ph = '') => `<label class="fld${full ? ' full' : ''}"><span>${label}</span>${type === 'textarea'
    ? `<textarea class="in" id="p-${k}" data-p="${k}" rows="3"${ph ? ` placeholder="${esc(ph)}"` : ''}>${esc(S.project[k])}</textarea>`
    : `<input class="in" id="p-${k}" data-p="${k}" type="${type}" value="${esc(S.project[k])}"${ph ? ` placeholder="${esc(ph)}"` : ''}>`}</label>`;

  const VIEWS = {
    project: () => `<div class="vh"><div><h1>Thông tin dự án</h1><p>Các thông tin này in ở phần đầu report. Sửa ở đây hoặc sửa trực tiếp trên report đều được, hai nơi luôn khớp nhau.</p></div></div>
      <div class="cols-45" style="grid-template-columns:minmax(0,7fr) minmax(0,4fr)">
        <div class="card"><div class="card-h">Thông tin chung</div><div class="card-b fgrid">
          ${fld('name', 'Tên dự án', 'text', true)}${fld('customer', 'Chủ đầu tư / Khách hàng')}${fld('site', 'Địa điểm')}
          ${fld('code', 'Mã hồ sơ')}${fld('date', 'Ngày lập', 'date')}${fld('author', 'Người lập', 'text', true)}
          ${fld('reportTitle', 'Tiêu đề report', 'text', true, DEF_TITLE)}
          ${fld('notes', 'Ghi chú (in trong report)', 'textarea', true)}${fld('conclusion', 'Kết luận / đề xuất', 'textarea', true, 'Để trống: phần mềm tự viết kết luận theo kết quả tính')}
        </div></div>
        <div class="sec-gap"><div class="card"><div class="card-h">Tóm tắt</div><div class="card-b" id="proj-sum"></div></div>
        <div class="card"><div class="card-h">Các bước thực hiện</div><div class="card-b"><ol style="margin:0;padding-left:18px;display:grid;gap:6px;color:var(--mute)">
          <li>Nhập danh sách camera theo nhóm cấu hình.</li><li>Chọn thiết bị cho từng nhóm trong màn hình Thiết bị (không bắt buộc).</li><li>Chọn số ngày lưu, loại ổ cứng và RAID.</li><li>Chọn phương pháp tính của hãng và tùy chọn riêng.</li><li>Kiểm tra, sửa report rồi xuất PDF hoặc Excel.</li></ol></div></div></div>
      </div>`,
    cameras: () => `<div class="vh"><div><h1>Danh sách camera</h1><p>Mỗi dòng là một nhóm camera cùng cấu hình. Cột tô nền tính theo phương pháp <b id="cam-m"></b>.</p></div>
        <div class="acts"><button class="btn" type="button" data-nav="devices">${ic('devices')}Danh mục thiết bị</button><button class="btn pri" type="button" data-act="add">${ic('plus')}Thêm nhóm</button></div></div>
      <div class="card"><div class="tblwrap"><table class="grid"><thead><tr><th class="sx c-idx">#</th><th class="sx c-name">Vị trí / nhóm</th><th>Thiết bị</th><th>SL</th><th>Độ phân giải</th><th>FPS</th><th>Codec</th><th>Chất lượng</th><th>Chuyển động</th><th>Chế độ ghi</th><th>% c.động</th><th>Giờ/ngày</th><th class="calc sx c-br">Bitrate/cam</th><th class="calc sx c-tot" id="cam-th-days">Tổng</th><th class="sx c-act"></th></tr></thead>
      <tbody id="cam-body"></tbody><tfoot id="cam-foot"></tfoot></table></div></div>
      <p class="hint">Bấm “Chọn thiết bị” để mở danh mục Axis / Hanwha Vision / Advidia; độ phân giải và FPS tự điền theo thiết bị. Chất lượng và chuyển động: Thấp / Vừa / Cao. “% c.động” chỉ dùng cho nhóm ghi theo chuyển động. Dùng phím Tab để chuyển ô.</p>`,
    devices: () => D ? D.html() : '<div class="card empty">Không tải được danh mục thiết bị.</div>',
    storage: () => `<div class="vh"><div><h1>Lưu trữ &amp; RAID</h1><p>Thời gian lưu, loại ổ cứng và mức bảo vệ dữ liệu.</p></div></div>
      <div class="cols-45"><div class="card"><div class="card-h">Cấu hình</div><div class="card-b" style="display:grid;gap:18px">
        <div class="fld"><label for="st-days" style="font-size:12.5px;color:var(--mute);font-weight:500">Số ngày lưu trữ</label><div class="unit"><input class="in" id="st-days" data-st="days" type="number" min="1" value="${esc(S.st.days)}"><em>ngày</em></div><div class="chips" id="days-chips"></div></div>
        <label class="fld"><span>Dung lượng mỗi ổ cứng</span><select class="in" id="st-hdd" data-st="hdd">${C.HDDS.map(h => `<option value="${h}"${h === +S.st.hdd ? ' selected' : ''}>${h} TB</option>`).join('')}</select></label>
        <label class="fld"><span>Mức RAID</span><select class="in" id="st-raid" data-st="raid">${opt(C.RAID, S.st.raid)}</select><span class="note" id="raid-note"></span></label>
        <label class="fld"><span>Dự phòng</span><div class="unit"><input class="in" id="st-hr" data-st="hr" type="number" min="0" max="100" value="${esc(S.st.hr)}"><em>%</em></div><span class="note">Bù sai số bitrate và mở rộng camera sau này.</span></label>
      </div></div>
      <div class="card"><div class="card-h">Cấu hình ổ cứng đề xuất <span class="badge" id="st-m"></span></div><div class="card-b sec-gap" id="st-res"></div></div></div>`,
    method: () => `<div class="vh"><div><h1>Phương pháp tính</h1><p>Chọn cách tính theo hãng. Mỗi phương pháp có tùy chọn và report riêng.</p></div></div>
      <div class="mcards" id="mcards" role="radiogroup" aria-label="Phương pháp"></div>
      <div class="cols2"><div class="card"><div class="card-h" id="opt-h"></div><div class="card-b"><div class="fgrid" id="opts"></div><p class="hint" id="opt-ref"></p></div></div>
      <div class="card"><div class="card-h">So sánh 4 phương pháp <small>Bấm một dòng để chọn</small></div><div class="tblwrap"><table class="cmp" id="cmp"></table></div></div></div>`,
    report: () => `<div class="vh"><div><h1>Report</h1><p id="rp-sub"></p></div><div class="acts">
        <button class="btn" type="button" data-act="xlsx">${ic('xlsx')}Xuất Excel</button><button class="btn" type="button" data-act="print">${ic('print')}In</button><button class="btn pri" type="button" data-act="pdf">${ic('pdf')}Xuất PDF</button></div></div>
      <div class="edhint">${ic('edit')}<span>Bấm vào chữ có <u>gạch chân chấm</u> để sửa trực tiếp trên report. Thay đổi tự cập nhật sang Thông tin dự án, Danh sách camera, Lưu trữ, các con số tính toán và file Excel.</span></div>
      <div class="paper-wrap"><div class="paper" id="paper"></div></div>`
  };

  const devCell = (g, i) => g.device
    ? `<div class="dev"><button type="button" class="devbtn" data-act="pickdev" data-i="${i}" title="${esc(g.device.name || g.device.model)} · bấm để đổi"><span class="bdg b-${esc(g.device.brand)}">${esc(BSHORT[g.device.brand] || g.device.brand)}</span><b>${esc(g.device.model)}</b></button><button type="button" class="btn ghost sq xs" data-act="cleardev" data-i="${i}" title="Bỏ thiết bị" aria-label="Bỏ thiết bị">${ic('x')}</button></div>`
    : `<button type="button" class="devbtn add" data-act="pickdev" data-i="${i}" title="Chọn thiết bị từ danh mục Axis / Hanwha Vision / Advidia">${ic('plus')}Chọn thiết bị</button>`;

  function camRows() {
    const body = $('#cam-body'); if (!body) return;
    body.innerHTML = S.groups.map((g, i) => {
      const mf = g.device && g.device.maxFps;
      return `<tr>
      <td class="idx sx c-idx">${i + 1}</td>
      <td class="sx c-name"><input class="cell w-name" id="g${i}-name" data-g="${i}" data-k="name" value="${esc(g.name)}" aria-label="Tên nhóm ${i + 1}"></td>
      <td class="w-dev">${devCell(g, i)}</td>
      <td><input class="cell w-n" id="g${i}-n" data-g="${i}" data-k="n" type="number" min="0" value="${esc(g.n)}" aria-label="Số lượng"></td>
      <td><select class="cell w-res" id="g${i}-res" data-g="${i}" data-k="res" aria-label="Độ phân giải">${opt(C.RES, g.res)}</select></td>
      <td><input class="cell w-fps" id="g${i}-fps" data-g="${i}" data-k="fps" type="number" min="1" max="${mf || 60}" value="${esc(g.fps)}" aria-label="FPS"${mf ? ` title="Thiết bị hỗ trợ tối đa ${mf} fps"` : ''}></td>
      <td><select class="cell w-codec" id="g${i}-codec" data-g="${i}" data-k="codec" aria-label="Codec">${opt(C.CODEC, g.codec)}</select></td>
      <td><select class="cell w-lv" id="g${i}-q" data-g="${i}" data-k="q" aria-label="Chất lượng">${opt(LV_SHORT, g.q)}</select></td>
      <td><select class="cell w-lv" id="g${i}-scene" data-g="${i}" data-k="scene" aria-label="Chuyển động cảnh">${opt(LV_SHORT, g.scene)}</select></td>
      <td><select class="cell w-mode" id="g${i}-mode" data-g="${i}" data-k="mode" aria-label="Chế độ ghi">${opt({ cont: 'Liên tục', mot: 'Chuyển động' }, g.mode)}</select></td>
      <td><input class="cell w-pct" id="g${i}-motion" data-g="${i}" data-k="motion" type="number" min="0" max="100" value="${esc(g.motion)}"${g.mode === 'cont' ? ' disabled' : ''} aria-label="% chuyển động"></td>
      <td><input class="cell w-h" id="g${i}-hours" data-g="${i}" data-k="hours" type="number" min="0" max="24" value="${esc(g.hours)}" aria-label="Giờ ghi mỗi ngày"></td>
      <td class="calc sx c-br" id="cr-${i}"></td><td class="calc strong sx c-tot" id="ct-${i}"></td>
      <td class="sx c-act"><div class="rowacts"><button class="btn ghost sq" type="button" data-act="dup" data-i="${i}" title="Nhân bản nhóm">${ic('copy')}</button><button class="btn ghost sq del" type="button" data-act="del" data-i="${i}" title="Xóa nhóm"${S.groups.length < 2 ? ' disabled' : ''}>${ic('trash')}</button></div></td>
    </tr>`;
    }).join('');
  }
  function camRefresh() {
    if (!$('#cam-body')) return;
    $('#cam-m').textContent = R.m.name;
    $('#cam-th-days').textContent = 'Tổng ' + R.days + ' ngày';
    R.rows.forEach((x, i) => {
      const a = $('#cr-' + i); if (!a) return;
      a.textContent = F.mb(x.r.rate);
      $('#ct-' + i).textContent = F.tb(x.r.day * x.n * R.days / 1000);
    });
    $('#cam-foot').innerHTML = `<tr><td class="sx c-idx"></td><td class="sx c-name">Tổng ${S.groups.length} nhóm</td><td></td><td class="ctr">${F.nf(R.cams, 0)}</td><td colspan="8"></td><td class="calc sx c-br" title="Tổng băng thông ghi">${F.mb(R.bw)}</td><td class="calc strong sx c-tot">${F.tb(R.arch)}</td><td class="sx c-act"></td></tr>`;
  }
  function storageRefresh() {
    const el = $('#st-res'); if (!el) return;
    $('#st-m').textContent = R.m.name;
    $('#raid-note').textContent = C.RAID_INFO[S.st.raid];
    $('#days-chips').innerHTML = [7, 15, 30, 60, 90].map(d => `<button type="button" class="chip${+S.st.days === d ? ' on' : ''}" data-days="${d}">${d} ngày</button>`).join('');
    el.innerHTML = `<div><div style="color:var(--mute)">Dung lượng cần</div><div class="big">${F.tb(R.need)}</div></div>${compBar(R)}${diskRow(R)}
      <dl class="dl"><dt>Ổ dữ liệu</dt><dd>${R.dk.d} × ${R.hdd} TB</dd><dt>Ổ ${S.st.raid === 'r10' ? 'nhân bản' : 'chẵn lẻ'}</dt><dd>${R.dk.p}</dd><dt>Tổng số ổ</dt><dd>${R.dk.n}</dd>
      <dt>Dung lượng thô</dt><dd>${F.nf(R.raw, 0)} TB</dd><dt>Dung lượng khả dụng</dt><dd>${F.nf(R.usable, 0)} TB</dd><dt>Tỉ lệ sử dụng</dt><dd>${F.pct(R.need / (R.usable || 1))}</dd>
      ${R.nvr ? `<dt>Số NVR (${C.num(S.o.adv.bays, 1, 64)} khe)</dt><dd>${R.nvr}</dd>` : ''}</dl>`;
  }
  function optsRender() {
    if (!$('#opts')) return;
    const m = C.METHODS[S.m], o = S.o[S.m];
    $('#opt-h').innerHTML = `Tùy chọn ${esc(m.name)} <small>${esc(m.product)}</small>`;
    $('#opts').innerHTML = m.options.map(op => {
      const id = 'o-' + S.m + '-' + op.k;
      if (op.type === 'check') return `<label class="chk full"><input type="checkbox" id="${id}" data-o="${op.k}"${o[op.k] ? ' checked' : ''}>${esc(op.label)}</label>`;
      if (op.type === 'select') return `<label class="fld"><span>${esc(op.label)}</span><select class="in" id="${id}" data-o="${op.k}">${opt(op.options, o[op.k])}</select></label>`;
      return `<label class="fld"><span>${esc(op.label)}</span><div class="unit"><input class="in" type="number" id="${id}" data-o="${op.k}" min="${op.min}" max="${op.max}" value="${esc(o[op.k])}"><em>${esc(op.unit || '')}</em></div></label>`;
    }).join('');
    $('#opt-ref').textContent = m.desc + ' Đối chiếu: ' + m.ref + '.';
  }
  function methodRefresh() {
    if (!$('#mcards')) return;
    $('#mcards').innerHTML = Object.entries(C.METHODS).map(([k, m]) => {
      const x = ALL[k];
      return `<div class="mcard${S.m === k ? ' on' : ''}" role="radio" tabindex="0" aria-checked="${S.m === k}" data-m="${k}">
        <div class="top"><div><h3>${m.name}</h3><div class="prod">${esc(m.tag)}</div></div><span class="radio"></span></div>
        <div class="val">${x.cams ? F.tb(x.need) : '—'}<small>${x.dk.n} ổ ${x.hdd} TB</small></div>
        <ul>${m.features.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>`;
    }).join('');
    const mx = Math.max(...Object.values(ALL).map(x => x.need)) || 1;
    $('#cmp').innerHTML = `<thead><tr><th>Phương pháp</th><th>Băng thông</th><th>Mỗi ngày</th><th>Tổng cần</th><th>Số ổ</th></tr></thead><tbody>${Object.entries(ALL).map(([k, x]) =>
      `<tr data-m="${k}" class="${S.m === k ? 'on' : ''}"><td>${x.m.name}</td><td>${F.mb(x.bw)}</td><td>${F.tb(x.dayGB / 1000)}</td><td><span class="mini"><i style="width:${(x.need / mx * 100).toFixed(1)}%"></i></span>${F.tb(x.need)}</td><td>${x.dk.n}</td></tr>`).join('')}</tbody>`;
  }
  function projRefresh() {
    const el = $('#proj-sum'); if (!el) return;
    const nd = S.groups.filter(g => g.device).length;
    el.innerHTML = `<dl class="dl"><dt>Phương pháp</dt><dd>${R.m.name}</dd><dt>Số camera</dt><dd>${F.nf(R.cams, 0)} (${S.groups.length} nhóm)</dd><dt>Đã chọn thiết bị</dt><dd>${nd}/${S.groups.length} nhóm</dd><dt>Thời gian lưu</dt><dd>${R.days} ngày</dd>
      <dt>Dung lượng cần</dt><dd>${F.tb(R.need)}</dd><dt>Ổ cứng</dt><dd>${R.dk.n} × ${R.hdd} TB · ${C.RAID[S.st.raid]}</dd></dl>
      <button class="btn pri" type="button" data-nav="report" style="margin-top:14px;width:100%">${ic('report')}Xem report</button>`;
  }

  /* ---------- report (editable on screen, plain for print/PDF) ---------- */
  const autoConclusion = x => x.cams
    ? `Với ${F.nf(x.cams, 0)} camera lưu trữ ${x.days} ngày, tính theo phương pháp ${x.m.name}, hệ thống cần khoảng ${F.tb(x.need)} dung lượng (đã gồm dự phòng ${F.nf(x.hr, 0)}%). Đề xuất trang bị ${x.dk.n} ổ cứng ${x.hdd} TB cấu hình ${C.RAID[S.st.raid]}, dung lượng khả dụng ${F.nf(x.usable, 0)} TB${x.nvr ? ', chia trên ' + x.nvr + ' NVR' : ''}.`
    : '';

  function reportHTML(edit) {
    const x = R, m = x.m, p = S.project, d = fmtDate(p.date);
    let eid = 0;
    // E(): editable span on screen, escaped text in print.
    const E = (bind, val, o = {}) => {
      const s = val == null ? '' : String(val);
      if (!edit) return s ? esc(s) : (o.dash ? '—' : '');
      return `<span class="ed${o.ml ? ' ml' : ''}" contenteditable="plaintext-only" spellcheck="false" data-bind="${bind}" data-edid="${++eid}"${o.ph ? ` data-ph="${esc(o.ph)}"` : ''}>${esc(s)}</span>`;
    };
    if (!x.cams) return '<div class="rp"><p class="muted">Chưa có camera nào. Nhập danh sách camera để tạo report.</p></div>';
    const heads = ['Nhóm camera', 'SL', ...m.cols, 'Tổng ' + x.days + ' ngày'];
    const info = [['Dự án', E('p.name', p.name, { dash: 1, ph: 'Tên dự án' })], ['Chủ đầu tư / Khách hàng', E('p.customer', p.customer, { dash: 1, ph: 'Khách hàng' })], ['Địa điểm', E('p.site', p.site, { dash: 1, ph: 'Địa điểm' })],
      ['Cấu hình lưu trữ', esc(x.hdd + ' TB/ổ · ' + C.RAID[S.st.raid])], ['Người lập', E('p.author', p.author, { dash: 1, ph: 'Họ tên' })], ['Phương pháp tính', esc(m.name + ' · ' + m.product)]];
    const notes = [...m.notes, 'Đối chiếu với ' + m.ref + ' trước khi chốt cấu hình.', 'Kết quả là ước tính; bitrate thực tế phụ thuộc camera, ống kính và cảnh quay. Nên đo bitrate trên camera mẫu.'];
    const devRows = x.rows.map((r, i) => ({ r, i, dv: r.g.device })).filter(o => o.dv);
    const cfg = (g, i) => `${C.RES[g.res].n}, ${edit ? E(`g.${i}.fps`, C.num(g.fps, 1, 60)) : C.num(g.fps, 1, 60)} fps, ${C.CODEC[g.codec]}, ${g.mode === 'cont' ? 'ghi liên tục' : 'chuyển động ' + C.num(g.motion, 0, 100) + '%'}, ${edit ? E(`g.${i}.hours`, C.num(g.hours, 0, 24)) : C.num(g.hours, 0, 24)} giờ/ngày`;
    const conc = p.conclusion || autoConclusion(x);

    const sec = [];
    sec.push(['Kết quả tổng hợp', `<div class="rp-kpis"><div><small>Tổng số camera</small><b>${F.nf(x.cams, 0)}</b></div><div><small>Băng thông ghi tối đa</small><b>${F.mb(x.bw)}</b></div><div><small>Dung lượng mỗi ngày</small><b>${F.tb(x.dayGB / 1000)}</b></div>
        <div><small>Archive ${x.days} ngày</small><b>${F.tb(x.arch)}</b></div><div class="hl"><small>Dung lượng cần (gồm dự phòng)</small><b>${F.tb(x.need)}</b></div><div class="hl"><small>Ổ cứng đề xuất · ${C.RAID[S.st.raid]}</small><b>${x.dk.n} × ${x.hdd} TB</b></div></div>
      <div style="margin-top:10px">${compBar(x)}</div>`]);
    sec.push(['Chi tiết theo nhóm camera', `<table class="rp-t"><thead><tr>${heads.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${x.rows.map((r, i) => `<tr><td>${E(`g.${i}.name`, r.g.name || 'Nhóm ' + (i + 1))}${r.g.device ? `<div class="rp-dev">${esc(devLabel(r.g.device))}</div>` : ''}<small>${cfg(r.g, i)}</small></td><td>${E(`g.${i}.n`, r.n)}</td>${r.r.cols.map(c => `<td>${c}</td>`).join('')}<td>${F.tb(r.r.day * r.n * x.days / 1000)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td>Tổng</td><td>${x.cams}</td>${m.cols.map(() => '<td></td>').join('')}<td>${F.tb(x.arch)}</td></tr></tfoot></table>`]);
    if (devRows.length) sec.push(['Thiết bị đề xuất', `<table class="rp-t dvt"><thead><tr><th>Nhóm camera</th><th class="n">SL</th><th>Thiết bị</th><th>Hãng</th><th>Loại</th><th class="n">MP</th><th class="n">FPS tối đa</th><th>Bảo hành</th></tr></thead><tbody>${devRows.map(({ r, i, dv }) => `<tr><td>${esc(r.g.name || 'Nhóm ' + (i + 1))}</td><td class="n">${r.n}</td><td><b>${esc(dv.model)}</b>${dv.name && dv.name !== dv.model ? `<small>${esc(dv.name)}</small>` : ''}</td><td>${esc(devBrand(dv))}</td><td>${esc(devCat(dv))}</td><td class="n">${dv.mp != null ? F.nf(dv.mp, dv.mp % 1 ? 1 : 0) : '—'}</td><td class="n">${dv.maxFps != null ? dv.maxFps : '—'}</td><td>${esc(devWarranty(dv) || '—')}</td></tr>`).join('')}</tbody></table>
      ${devRows.length < x.rows.length ? `<p class="muted" style="font-size:8pt;margin:6px 0 0">${x.rows.length - devRows.length} nhóm chưa chọn thiết bị.</p>` : ''}`]);
    sec.push(['', `<div class="rp-cols"><div><h2>{n}. Cấu hình lưu trữ đề xuất</h2><table class="rp-t kv"><tbody>
          <tr><td>Dung lượng mỗi ổ</td><td>${x.hdd} TB</td></tr><tr><td>Mức RAID</td><td>${C.RAID[S.st.raid]}</td></tr><tr><td>Dự phòng</td><td>${E('st.hr', x.hr)}%</td></tr><tr><td>Ổ dữ liệu</td><td>${x.dk.d}</td></tr><tr><td>Ổ ${S.st.raid === 'r10' ? 'nhân bản' : 'chẵn lẻ'}</td><td>${x.dk.p}</td></tr>
          <tr><td>Tổng số ổ</td><td><b>${x.dk.n}</b></td></tr><tr><td>Dung lượng thô</td><td>${F.nf(x.raw, 0)} TB</td></tr><tr><td>Dung lượng khả dụng</td><td>${F.nf(x.usable, 0)} TB</td></tr><tr><td>Tỉ lệ sử dụng</td><td>${F.pct(x.need / (x.usable || 1))}</td></tr>${x.nvr ? `<tr><td>Số NVR (${C.num(S.o.adv.bays, 1, 64)} khe)</td><td>${x.nvr}</td></tr>` : ''}</tbody></table></div>
        <div><h2>{n+1}. So sánh các phương pháp</h2><table class="rp-t"><thead><tr><th>Phương pháp</th><th>/ngày</th><th>Tổng cần</th><th>Số ổ</th></tr></thead><tbody>${Object.values(ALL).map(o => `<tr${o.k === x.k ? ' style="font-weight:700;background:#eef3fd"' : ''}><td>${o.m.name}</td><td>${F.tb(o.dayGB / 1000)}</td><td>${F.tb(o.need)}</td><td>${o.dk.n}</td></tr>`).join('')}</tbody></table>
          <p class="muted" style="font-size:8pt;margin:6px 0 0">Cùng dữ liệu đầu vào, khác cách tính của từng hãng.</p></div></div>`, 2]);
    sec.push(['Phương pháp và các bước tính', `<p class="muted" style="margin:0 0 6px">${esc(m.desc)}</p><ol>${m.steps(x).map(s => `<li>${s}</li>`).join('')}</ol>`]);
    sec.push(['Giả định và lưu ý', `<ul>${notes.map(s => `<li>${esc(s)}</li>`).join('')}${edit ? `<li>Ghi chú dự án: ${E('p.notes', p.notes, { ml: 1, ph: 'Thêm ghi chú…' })}</li>` : p.notes ? `<li class="pre">Ghi chú dự án: ${esc(p.notes)}</li>` : ''}</ul>`]);
    if (conc || edit) sec.push(['Kết luận và đề xuất', `<p class="rp-conc">${E('p.conclusion', conc, { ml: 1, ph: 'Viết kết luận…' })}</p>`]);

    let n = 0;
    const body = sec.map(([t, h, take]) => {
      if (!t) { const s = h.replace('{n}', n + 1).replace('{n+1}', n + 2); n += take; return s; }
      return `<h2>${++n}. ${t}</h2>${h}`;
    }).join('');

    return `<div class="rp">
      <div class="rp-head"><div><div class="rp-brand">${LOGO}<span>CCTV Storage Planner</span></div><div class="rp-title">${E('p.reportTitle', p.reportTitle || DEF_TITLE)}</div><div class="rp-sub">Phương pháp ${esc(m.name)} · ${esc(m.tag)}</div></div>
        <div class="rp-meta">Ngày lập: <b>${E('p.date', d)}</b><br>${p.code || edit ? `Mã hồ sơ: <b>${E('p.code', p.code, { ph: 'Mã' })}</b><br>` : ''}Thời gian lưu: <b>${E('st.days', x.days)} ngày</b></div></div>
      <div class="rp-info">${info.map(([l, v]) => `<div><small>${l}</small>${v}</div>`).join('')}</div>
      ${body}
      <div class="rp-sign"><div><b>Người lập</b><small>(Ký, ghi rõ họ tên)</small><br><br><br>${esc(p.author || '')}</div><div><b>Phê duyệt</b><small>(Ký, ghi rõ họ tên)</small></div></div>
      <div class="rp-foot"><span>Tạo bởi CCTV Storage Planner · Kết quả mang tính ước tính</span><span>${esc(p.name || '')} · ${esc(d)}</span></div></div>`;
  }
  let paperBusy = false;
  function paperRender() {
    const paper = $('#paper'); if (!paper) return;
    const a = document.activeElement, id = a && paper.contains(a) && a.dataset.edid;
    let off = null;
    if (id) { const s = window.getSelection(); if (s && s.rangeCount && a.contains(s.anchorNode)) off = s.anchorOffset; }
    paperBusy = true; paper.innerHTML = reportHTML(true); paperBusy = false;
    if (id) { const n = paper.querySelector(`[data-edid="${id}"]`); if (n) { n.focus(); caret(n, off); } }
  }
  function caret(n, off) {
    const t = n.firstChild, s = window.getSelection(), r = document.createRange();
    if (t && t.nodeType === 3) r.setStart(t, Math.min(off == null ? t.length : off, t.length)); else r.selectNodeContents(n);
    r.collapse(true); s.removeAllRanges(); s.addRange(r);
  }
  function reportRefresh() {
    const paper = $('#paper');
    // Never rebuild the paper while the user is typing in it (keeps the caret and Vietnamese IME intact).
    if (paper && !paper.contains(document.activeElement)) paperRender();
    const sub = $('#rp-sub'); if (sub) sub.textContent = 'Theo phương pháp ' + R.m.name + '. Xuất PDF hoặc in để gửi khách hàng.';
    $('#print-root').innerHTML = '<div class="paper">' + reportHTML(false) + '</div>';
  }
  // Apply one edited report field to the project state. Returns true if something changed.
  function applyBind(bind, raw) {
    const [a, b, c] = String(bind).split('.');
    const v = String(raw ?? '').replace(/ /g, ' ').replace(/\r/g, '');
    const one = s => s.replace(/\s*\n\s*/g, ' ');
    const int = (s, lo, hi) => { const n = parseInt(s.replace(/[^\d]/g, ''), 10); return isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null; };
    if (a === 'p' && b in S.project) {
      let nv = b === 'notes' || b === 'conclusion' ? v.replace(/\n+$/, '') : one(v).trim();
      if (b === 'date') {
        const m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/.exec(nv); if (!m) return false;
        const dt = new Date(+m[3], +m[2] - 1, +m[1]); if (dt.getMonth() !== +m[2] - 1) return false;
        nv = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      }
      if (b === 'reportTitle' && nv === DEF_TITLE) nv = '';
      if (b === 'conclusion' && nv === autoConclusion(R)) nv = '';
      if (S.project[b] === nv) return false;
      S.project[b] = nv.slice(0, 2000); return true;
    }
    if (a === 'st' && (b === 'days' || b === 'hr')) {
      const n = b === 'days' ? int(v, 1, 3650) : int(v, 0, 100); if (n == null || n === +S.st[b]) return false;
      S.st[b] = n; return true;
    }
    if (a === 'g') {
      const g = S.groups[+b]; if (!g) return false;
      if (c === 'name') { const nv = one(v).trim().slice(0, 120); if (nv === g.name) return false; g.name = nv; return true; }
      const lim = { n: [0, 100000], fps: [1, 60], hours: [0, 24] }[c]; if (!lim) return false;
      const n = int(v, lim[0], lim[1]); if (n == null || n === +g[c]) return false;
      g[c] = n; return true;
    }
    return false;
  }

  /* ---------- update cycle ---------- */
  function refresh() {
    for (const k of Object.keys(C.METHODS)) ALL[k] = C.run(S, k);
    R = ALL[S.m];
    renderSeg(); renderHead(); renderKpis();
    camRefresh(); storageRefresh(); methodRefresh(); projRefresh(); reportRefresh();
  }
  function renderView() {
    $('#content').innerHTML = VIEWS[view]();
    camRows(); optsRender(); refresh();
  }
  function go(v) {
    if (!VIEWS[v]) return;
    if (v !== 'devices' && D && D.isPicking()) D.cancelPick();
    if (D) D.closeModal();
    view = v; renderNav(); renderView(); $('#content').scrollTop = 0; autosave();
  }
  function changed() {
    dirty = true; if (api) api.setDirty(true); autosave(); refresh();
  }
  function setMethod(k) {
    if (!C.METHODS[k] || k === S.m) return;
    S.m = k; optsRender(); changed();
  }

  /* ---------- files ---------- */
  let toastT;
  function toast(msg, err) {
    const el = $('#toast'); el.textContent = msg; el.className = 'toast show' + (err ? ' err' : '');
    clearTimeout(toastT); toastT = setTimeout(() => { el.className = 'toast' + (err ? ' err' : ''); }, err ? 6000 : 3600);
  }
  function download(name, blob) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function loadData(txt, p, name) {
    try {
      S = C.sanitize(JSON.parse(txt)); filePath = p || null; dirty = false;
      if (api) api.setDirty(false);
      autosave(); renderView(); toast('Đã mở ' + (p || name || 'dự án'));
    } catch (e) { toast('File không đúng định dạng dự án', true); }
  }
  async function newProject() {
    if (dirty && !confirm('Dự án hiện tại có thay đổi chưa lưu. Vẫn tạo dự án mới?')) return;
    S = C.blank(); filePath = null; dirty = false; if (api) api.setDirty(false);
    go('project'); const n = $('#p-name'); if (n) n.select();
  }
  async function openProject() {
    if (dirty && !confirm('Dự án hiện tại có thay đổi chưa lưu. Vẫn mở dự án khác?')) return;
    if (!api) { $('#file-in').click(); return; }
    try { const r = await api.openProject(); if (r) loadData(r.data, r.path); } catch (e) { toast('Không mở được file', true); }
  }
  async function saveProject(as) {
    const data = JSON.stringify({ app: APP, format: 1, ...S }, null, 2);
    if (api) {
      try { const p = await api.saveProject({ data, path: filePath, saveAs: as, name: fname() }); if (!p) return false; filePath = p; }
      catch (e) { toast('Không lưu được file', true); return false; }
    } else download(fname() + '.camproj', new Blob([data], { type: 'application/json' }));
    dirty = false; if (api) api.setDirty(false); autosave(); renderHead();
    toast('Đã lưu dự án' + (filePath ? ': ' + filePath : '')); return true;
  }
  async function exportPdf() {
    reportRefresh();
    if (!api) { window.print(); return; }
    try { const p = await api.exportPdf({ name: fname() + '-report-' + R.k }); if (p) toast('Đã xuất PDF: ' + p); }
    catch (e) { toast('Xuất PDF không thành công', true); }
  }
  async function printReport() { reportRefresh(); if (api) await api.print(); else window.print(); }
  async function saveWorkbook(wb, name) {
    const X = window.XLSX;
    if (!api) { X.writeFile(wb, name + '.xlsx'); return; }
    try { const bytes = new Uint8Array(X.write(wb, { type: 'array', bookType: 'xlsx' })); const pth = await api.exportXlsx({ name, bytes }); if (pth) toast('Đã xuất Excel: ' + pth); }
    catch (e) { toast('Xuất Excel không thành công', true); }
  }
  async function exportXlsx() {
    const X = window.XLSX; if (!X) { toast('Thiếu thư viện Excel', true); return; }
    const x = R, m = x.m, p = S.project, wb = X.utils.book_new();
    const sum = [[(p.reportTitle || DEF_TITLE).toUpperCase()], [], ['Dự án', p.name], ['Chủ đầu tư / Khách hàng', p.customer], ['Địa điểm', p.site], ['Mã hồ sơ', p.code], ['Ngày lập', fmtDate(p.date)], ['Người lập', p.author], ['Phương pháp', m.name + ' · ' + m.product], [],
      ['Tổng số camera', x.cams], ['Băng thông ghi tối đa (Mbps)', round(x.bw, 2)], ['Dung lượng mỗi ngày (GB)', round(x.dayGB, 1)], ['Số ngày lưu', x.days], ['Archive (TB)', round(x.arch, 2)], ['Dự phòng (%)', x.hr], ['Dung lượng cần (TB)', round(x.need, 2)],
      ['Dung lượng mỗi ổ (TB)', x.hdd], ['RAID', C.RAID[S.st.raid]], ['Số ổ dữ liệu', x.dk.d], ['Số ổ chẵn lẻ / nhân bản', x.dk.p], ['Tổng số ổ', x.dk.n], ['Dung lượng thô (TB)', x.raw], ...(x.nvr ? [['Số NVR', x.nvr]] : []),
      [], ['So sánh phương pháp', 'Dung lượng/ngày (GB)', 'Dung lượng cần (TB)', 'Số ổ'], ...Object.values(ALL).map(o => [o.m.name, round(o.dayGB, 1), round(o.need, 2), o.dk.n]),
      [], ['Kết luận', p.conclusion || autoConclusion(x)], ...(p.notes ? [['Ghi chú', p.notes]] : [])];
    const ws1 = X.utils.aoa_to_sheet(sum); ws1['!cols'] = [{ wch: 32 }, { wch: 26 }, { wch: 22 }, { wch: 10 }];
    const head = ['Nhóm', 'Thiết bị', 'Hãng', 'Số lượng', 'Độ phân giải', 'FPS', 'Codec', 'Chất lượng', 'Chuyển động cảnh', 'Chế độ ghi', '% chuyển động', 'Giờ ghi/ngày', 'Bitrate TB (Mbps)', 'Băng thông tối đa (Mbps)', 'GB/ngày/cam', 'Tổng ' + x.days + ' ngày (TB)'];
    const rows = x.rows.map(r => [r.g.name, r.g.device ? r.g.device.model : '', r.g.device ? devBrand(r.g.device) : '', r.n, C.RES[r.g.res].n, C.num(r.g.fps, 1, 60), C.CODEC[r.g.codec], C.LV[r.g.q], C.LV[r.g.scene], C.MODE[r.g.mode], r.g.mode === 'cont' ? 100 : C.num(r.g.motion, 0, 100), C.num(r.g.hours, 0, 24), round(r.r.rate, 3), round(r.r.peak * r.n, 2), round(r.r.day, 2), round(r.r.day * r.n * x.days / 1000, 3)]);
    rows.push(['Tổng', '', '', x.cams, '', '', '', '', '', '', '', '', '', round(x.bw, 2), '', round(x.arch, 3)]);
    const ws2 = X.utils.aoa_to_sheet([head, ...rows]); ws2['!cols'] = head.map((h, i) => ({ wch: i === 0 ? 28 : i === 1 ? 22 : i === 4 ? 18 : Math.max(10, h.length + 2) }));
    X.utils.book_append_sheet(wb, ws1, 'Tổng hợp'); X.utils.book_append_sheet(wb, ws2, 'Camera');
    const devs = x.rows.filter(r => r.g.device);
    if (devs.length) {
      const dh = ['Nhóm', 'Số lượng', 'Model', 'Tên sản phẩm', 'Hãng', 'Loại', 'MP', 'FPS tối đa', 'Bảo hành', 'Trang sản phẩm'];
      const ws3 = X.utils.aoa_to_sheet([dh, ...devs.map(r => { const dv = r.g.device; return [r.g.name, r.n, dv.model, dv.name, devBrand(dv), devCat(dv), dv.mp ?? '', dv.maxFps ?? '', devWarranty(dv), dv.url]; })]);
      ws3['!cols'] = [{ wch: 28 }, { wch: 9 }, { wch: 22 }, { wch: 36 }, { wch: 14 }, { wch: 22 }, { wch: 6 }, { wch: 10 }, { wch: 20 }, { wch: 50 }];
      X.utils.book_append_sheet(wb, ws3, 'Thiết bị');
    }
    await saveWorkbook(wb, fname() + '-' + x.k);
  }

  function pickDevice(i, p) {
    const g = S.groups[i]; if (!g || !p) { go('cameras'); return; }
    const s = p.specs || {};
    g.device = C.cleanDevice({ id: p.id, brand: p.brand, model: p.model, name: p.name, category: p.category, mp: s.mp, maxFps: s.maxFps, url: p.url });
    const extra = [];
    if (p.category !== 'nvr') {
      const r = C.resForMp(s.mp); if (r && r !== g.res) { g.res = r; extra.push('độ phân giải ' + C.RES[r].n); }
      if (isFinite(+s.maxFps) && +s.maxFps > 0 && +g.fps > +s.maxFps) { g.fps = +s.maxFps; extra.push('FPS ' + g.fps); }
    }
    go('cameras'); changed();
    toast(`Đã chọn ${p.model} cho “${g.name || 'Nhóm ' + (i + 1)}”` + (extra.length ? ' · cập nhật ' + extra.join(', ') : ''));
  }

  async function act(a, i) {
    switch (a) {
      case 'add': S.groups.push(C.newGroup(S.groups.length + 1)); camRows(); changed(); { const f = $('#g' + (S.groups.length - 1) + '-name'); if (f) { f.focus(); f.select(); } } break;
      case 'dup': { const g = S.groups[+i]; if (g) { S.groups.splice(+i + 1, 0, { ...g, device: g.device ? { ...g.device } : null, name: g.name + ' (bản sao)' }); camRows(); changed(); } break; }
      case 'del': if (S.groups.length > 1 && S.groups[+i]) { S.groups.splice(+i, 1); camRows(); changed(); } break;
      case 'pickdev': if (D && S.groups[+i]) { D.pick(+i); go('devices'); } break;
      case 'cleardev': { const g = S.groups[+i]; if (g) { g.device = null; camRows(); changed(); } break; }
      case 'new': return newProject();
      case 'open': return openProject();
      case 'save': return saveProject(false);
      case 'saveas': return saveProject(true);
      case 'pdf': return exportPdf();
      case 'print': return printReport();
      case 'xlsx': return exportXlsx();
    }
  }

  /* ---------- events ---------- */
  document.addEventListener('click', e => {
    if (D && D.onClick(e)) return;
    const t = e.target.closest('[data-nav],[data-m],[data-act],[data-days]'); if (!t || t.disabled) return;
    if (t.dataset.nav) return go(t.dataset.nav);
    if (t.dataset.m) return setMethod(t.dataset.m);
    if (t.dataset.days) { S.st.days = +t.dataset.days; const f = $('#st-days'); if (f) f.value = S.st.days; changed(); return; }
    act(t.dataset.act, t.dataset.i);
  });
  document.addEventListener('keydown', e => {
    const t = e.target;
    if ((e.key === 'Enter' || e.key === ' ') && t.matches && t.matches('[role=radio][data-m]')) { e.preventDefault(); setMethod(t.dataset.m); return; }
    if (e.key === 'Enter' && t.matches && t.matches('#paper .ed:not(.ml)')) { e.preventDefault(); t.blur(); return; }
    if (!api && (e.ctrlKey || e.metaKey)) {
      const k = e.key.toLowerCase();
      if (k === 's') { e.preventDefault(); saveProject(e.shiftKey); }
      else if (k === 'o') { e.preventDefault(); openProject(); }
      else if (k === 'e') { e.preventDefault(); exportPdf(); }
    }
  });
  function onEdit(e) {
    const t = e.target, d = t.dataset || {};
    if (d.bind !== undefined) { if (applyBind(d.bind, t.innerText)) changed(); return; }
    if (d.g !== undefined) {
      const g = S.groups[+d.g]; if (!g) return;
      g[d.k] = t.value;
      if (d.k === 'mode') { const mo = $('#g' + d.g + '-motion'); if (mo) mo.disabled = t.value === 'cont'; }
      changed();
    } else if (d.st) { S.st[d.st] = d.st === 'raid' ? t.value : (+t.value || 0); changed(); }
    else if (d.o) { S.o[S.m][d.o] = t.type === 'checkbox' ? t.checked : t.value; changed(); }
    else if (d.p) { S.project[d.p] = t.value; changed(); }
  }
  document.addEventListener('input', e => { if (D && D.onInput(e)) return; onEdit(e); });
  // Leaving a report field: rebuild the paper so totals and the reformatted value show (focus moves on to the next field).
  document.addEventListener('focusout', e => {
    if (paperBusy || !e.target.matches || !e.target.matches('#paper .ed')) return;
    setTimeout(paperRender, 0);
  });
  $('#file-in').addEventListener('change', e => {
    const f = e.target.files[0]; if (!f) return;
    const rd = new FileReader(); rd.onload = () => loadData(String(rd.result), null, f.name); rd.readAsText(f); e.target.value = '';
  });

  if (D) {
    D.init({
      ic, toast, api,
      getGroups: () => S.groups,
      onPick: pickDevice,
      onPickCancel: () => go('cameras'),
      saveXlsx: saveWorkbook,
      onData: () => { if (view === 'report') reportRefresh(); }
    });
    // Newer catalog downloaded earlier with "Cập nhật danh mục" replaces the bundled snapshot.
    if (api && api.catalogOverrides) api.catalogOverrides().then(o => {
      if (!o || !Object.keys(o).length) return;
      const base = Object.assign({}, window.CATALOG_DATA || {});
      for (const [b, d] of Object.entries(o)) if (d && Array.isArray(d.products) && (!base[b] || String(d.fetchedAt || '') >= String(base[b].fetchedAt || ''))) base[b] = d;
      D.setData(base); if (view === 'devices') renderView();
    }).catch(() => { /* keep bundled data */ });
  }

  if (api) {
    api.onMenu(async a => {
      if (a.startsWith('nav:')) return go(a.slice(4));
      if (a === 'save-close') { if (await saveProject(false)) api.quit(); return; }
      act(a);
    });
    api.onLoadFile(f => loadData(f.data, f.path));
    api.setDirty(dirty);
  }

  renderNav(); renderActs(); renderView();
})();
