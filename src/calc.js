/* Calculation engine: four vendor-style storage methods. Pure functions, no DOM. */
(function (root) {
  'use strict';

  const RES = {
    '1MP': { n: '1MP (1280×720)', mp: 0.9, b: 2.0, cap: 2048 },
    '2MP': { n: '2MP (1920×1080)', mp: 2.1, b: 4.0, cap: 4096 },
    '3MP': { n: '3MP (2048×1536)', mp: 3.1, b: 5.0, cap: 5120 },
    '4MP': { n: '4MP (2560×1440)', mp: 3.7, b: 6.0, cap: 6144 },
    '5MP': { n: '5MP (2592×1944)', mp: 5.0, b: 7.5, cap: 8192 },
    '6MP': { n: '6MP (3072×2048)', mp: 6.3, b: 9.0, cap: 10240 },
    '8MP': { n: '8MP (3840×2160)', mp: 8.3, b: 11, cap: 12288 },
    '12MP': { n: '12MP (4000×3000)', mp: 12, b: 15, cap: 16384 }
  };
  const LV = { low: 'Thấp', med: 'Trung bình', high: 'Cao' };
  const CODEC = { h264: 'H.264', h265: 'H.265' };
  const MODE = { cont: 'Liên tục', mot: 'Theo chuyển động' };
  const RAID = { none: 'Không RAID', r5: 'RAID 5', r6: 'RAID 6', r10: 'RAID 10' };
  const RAID_INFO = {
    none: 'Không có ổ dự phòng. Hỏng 1 ổ là mất dữ liệu trên ổ đó.',
    r5: 'Mỗi nhóm tối đa 8 ổ, 1 ổ chẵn lẻ. Chịu được hỏng 1 ổ mỗi nhóm.',
    r6: 'Mỗi nhóm tối đa 12 ổ, 2 ổ chẵn lẻ. Chịu được hỏng 2 ổ mỗi nhóm.',
    r10: 'Nhân bản toàn bộ: số ổ gấp đôi. Ghi nhanh, an toàn cao.'
  };
  const HDDS = [2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24];

  const Q = { low: .6, med: 1, high: 1.5 }, SC = { low: .6, med: 1, high: 1.6 }, CO = { h264: 1, h265: .6 };
  const SEC = { '360': .6, '480': 1.0, '720': 2.0 };
  const ZS = { off: ['Tắt', 0], low: ['Thấp (mặc định)', .2], med: ['Trung bình', .3], high: ['Cao', .4], higher: ['Rất cao', .5], extreme: ['Cực đại', .6] };
  const ZADJ = { low: 1.15, med: 1, high: .75 }, DGOP = { low: .15, med: .1, high: .05 }, DFPS = { low: .15, med: .05, high: 0 };
  const NIGHT = { good: ['Đủ sáng', 1], ir: ['Hồng ngoại (IR)', 1.3], dark: ['Thiếu sáng, nhiễu', 2] };
  const VBR = { low: .5, med: .7, high: .9 }, Q2 = { low: .75, med: 1, high: 1.5 };
  const WS = { off: ['Tắt', 0], low: ['Thấp', .2], med: ['Trung bình', .3], high: ['Cao', .45] }, WADJ = { low: 1.2, med: 1, high: .7 };

  const nf = (x, d) => { x = isFinite(x) ? x : 0; try { return x.toLocaleString('vi-VN', { minimumFractionDigits: d, maximumFractionDigits: d }); } catch (e) { return x.toFixed(d); } };
  const tb = x => x < 1 ? nf(x * 1000, 0) + ' GB' : nf(x, x >= 100 ? 0 : x >= 10 ? 1 : 2) + ' TB';
  const pct = x => nf(x * 100, 0) + '%';
  const mb = x => nf(x, x >= 100 ? 0 : x >= 10 ? 1 : 2) + ' Mbps';
  const num = (v, lo, hi) => { v = parseFloat(v); if (!isFinite(v)) v = 0; return Math.min(hi, Math.max(lo, v)); };
  const pick = (obj, k, d) => Object.prototype.hasOwnProperty.call(obj, k) ? k : d;

  const base = g => RES[g.res].b * (num(g.fps, 1, 60) / 30) ** .8 * Q[g.q] * SC[g.scene] * CO[g.codec];
  const share = g => g.mode === 'cont' ? 1 : num(g.motion, 0, 100) / 100;
  const gb = (mbps, h, sh) => mbps * 450 * num(h, 0, 24) * sh / 1000; // Mbps -> GB/day

  const sDay = R => `Dung lượng/ngày = Σ bitrate × 3600 × giờ ghi × tỉ lệ ghi ÷ 8 = <b>${tb(R.dayGB / 1000)}/ngày</b> cho ${R.cams} camera.`;
  const sArch = R => `Lưu ${R.days} ngày: ${tb(R.dayGB / 1000)} × ${R.days} = <b>${tb(R.arch)}</b>; cộng dự phòng ${nf(R.hr, 0)}% → ${tb(R.arch + R.head)}.`;
  const sDisk = R => `Ổ ${R.hdd} TB: ${R.dk.d} ổ dữ liệu${R.dk.p ? ' + ' + R.dk.p + ' ổ ' + (R.st.raid === 'r10' ? 'nhân bản' : 'chẵn lẻ') : ''} (${RAID[R.st.raid]}) = <b>${R.dk.n} ổ</b>, ${nf(R.raw, 0)} TB thô.`;
  const map2 = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v[0]]));

  const METHODS = {
    nx: {
      name: 'Network Optix', product: 'Nx Witness VMS', tag: 'Ghi 2 luồng · dự trữ hệ thống',
      desc: 'Ghi đồng thời luồng chính và luồng phụ (low-res). Nx Server giữ lại một phần mỗi ổ làm vùng dự trữ, nên dung lượng ổ phải lớn hơn archive.',
      features: ['Ghi song song luồng chính và luồng phụ', 'Chế độ Motion + Lo-Res', 'Cộng vùng dự trữ của Nx Server trên mỗi ổ'],
      ref: 'Nx System Calculator',
      cols: ['Luồng chính', 'Luồng phụ', 'GB/ngày/cam'], parts: ['Luồng chính', 'Luồng phụ'],
      options: [
        { k: 'sec', label: 'Ghi luồng phụ', type: 'select', options: { off: 'Không ghi', '360': '360p', '480': '480p', '720': '720p' } },
        { k: 'secFps', label: 'FPS luồng phụ', type: 'number', min: 1, max: 30, unit: 'fps' },
        { k: 'rsv', label: 'Dự trữ hệ thống Nx', type: 'number', min: 0, max: 50, unit: '%' },
        { k: 'lores', label: 'Ghi luồng phụ liên tục khi nhóm ghi theo chuyển động (Motion + Lo-Res)', type: 'check' }
      ],
      grp(g, o) {
        const p = base(g), s = o.sec === 'off' ? 0 : SEC[o.sec] * (num(o.secFps, 1, 30) / 30) ** .8 * CO[g.codec] * SC[g.scene];
        const sh = share(g), shs = (o.lores && g.mode === 'mot') ? 1 : sh, a = gb(p, g.hours, sh), b = gb(s, g.hours, shs);
        return { rate: p + s, peak: p + s, day: a + b, parts: [a, b], cols: [mb(p), s ? mb(s) : '—', nf(a + b, 1)] };
      },
      extra(o, x) { const r = num(o.rsv, 0, 50) / 100; return { nm: 'Dự trữ Nx ' + nf(r * 100, 0) + '%', tb: x / (1 - r) - x }; },
      steps(R) {
        const o = R.o, r = num(o.rsv, 0, 50) / 100, ah = R.arch + R.head;
        return [
          'Luồng chính: bitrate ước tính theo độ phân giải, FPS, codec, chất lượng và mức chuyển động của cảnh (xem bảng chi tiết).',
          o.sec === 'off' ? 'Không ghi luồng phụ.' : `Luồng phụ ${o.sec}p @ ${num(o.secFps, 1, 30)} fps ghi song song${o.lores ? ', chạy liên tục cả với nhóm ghi theo chuyển động' : ''}: chiếm <b>${tb(R.parts[1].tb)}</b> (${pct(R.parts[1].tb / (R.arch || 1))} archive).`,
          sDay(R), sArch(R),
          `Nx Server giữ ${nf(r * 100, 0)}% mỗi ổ làm vùng dự trữ (ghi đè khi chạm ngưỡng): ${tb(ah)} ÷ ${nf(1 - r, 2)} = <b>${tb(R.need)}</b>.`,
          sDisk(R)
        ];
      },
      notes: ['Tỉ lệ dự trữ thực tế tùy phiên bản Nx (thường khoảng 10% ổ, có mức tối thiểu cho mỗi ổ).', 'Tắt ghi luồng phụ ở camera không cần xem lại nhanh để giảm dung lượng.', 'Hanwha Wisenet WAVE dùng nền tảng Nx nên cũng tính theo cách này.']
    },
    axis: {
      name: 'Axis', product: 'Axis Communications', tag: 'Ngày/đêm · Zipstream',
      desc: 'Tách bitrate ban ngày và ban đêm (cảnh tối nhiễu làm bitrate tăng), rồi giảm theo mức Zipstream và Dynamic GOP/FPS.',
      features: ['Bitrate ban ngày và ban đêm riêng', 'Zipstream từ Thấp đến Cực đại', 'Dynamic GOP, Dynamic FPS'],
      ref: 'AXIS Site Designer',
      cols: ['Ban ngày', 'Ban đêm', 'Zipstream giảm', 'GB/ngày/cam'], parts: ['Video'],
      options: [
        { k: 'zs', label: 'Zipstream', type: 'select', options: map2(ZS) },
        { k: 'nightH', label: 'Số giờ ban đêm', type: 'number', min: 0, max: 24, unit: 'giờ' },
        { k: 'night', label: 'Điều kiện ban đêm', type: 'select', options: Object.fromEntries(Object.entries(NIGHT).map(([k, v]) => [k, v[0] + ' (×' + nf(v[1], 1) + ')'])) },
        { k: 'dgop', label: 'Dynamic GOP', type: 'check' },
        { k: 'dfps', label: 'Dynamic FPS', type: 'check' }
      ],
      grp(g, o) {
        const b = base(g), z = ZS[o.zs][1] * ZADJ[g.scene], f = Math.max(.2, (1 - z) * (1 - (o.dgop ? DGOP[g.scene] : 0)) * (1 - (o.dfps ? DFPS[g.scene] : 0)));
        const ns = num(o.nightH, 0, 24) / 24, day = b * f, night = b * NIGHT[o.night][1] * f, avg = day * (1 - ns) + night * ns, d = gb(avg, g.hours, share(g));
        return { rate: avg, peak: Math.max(day, night), day: d, pre: d / f, parts: [d], cols: [mb(day), mb(night), pct(1 - f), nf(d, 1)] };
      },
      steps(R) {
        const o = R.o;
        return [
          'Bitrate ban ngày ước tính từ độ phân giải, FPS, codec, chất lượng và mức chuyển động của cảnh.',
          `Ban đêm ${num(o.nightH, 0, 24)} giờ/ngày, ${NIGHT[o.night][0].toLowerCase()}: bitrate ×${nf(NIGHT[o.night][1], 1)}.`,
          `Zipstream ${ZS[o.zs][0].toLowerCase()}${o.dgop ? ' + Dynamic GOP' : ''}${o.dfps ? ' + Dynamic FPS' : ''}: giảm trung bình <b>${pct(R.saved)}</b> (cảnh tĩnh giảm nhiều hơn cảnh đông).`,
          sDay(R), sArch(R), sDisk(R)
        ];
      },
      notes: ['Mức giảm của Zipstream phụ thuộc cảnh; cảnh đông người, xe giảm ít.', 'Giả định giờ đêm phân bố đều trong thời gian ghi.']
    },
    adv: {
      name: 'Advidia', product: 'Đầu ghi NVR', tag: 'Bitrate cấu hình NVR',
      desc: 'Kiểu tính của đầu ghi NVR: lấy bitrate cấu hình cho mỗi kênh, MiB/giờ = kbps × 3600 ÷ 8 ÷ 1024, tính theo đơn vị nhị phân như NVR hiển thị.',
      features: ['Bitrate cấu hình theo kênh (CBR/VBR)', 'Smart codec H.264+ / H.265+', 'Đơn vị MiB/GiB/TiB, tính số NVR'],
      ref: 'Phụ lục “HDD Capacity Calculation” của NVR',
      cols: ['Bitrate cấu hình', 'Bitrate TB', 'MiB/giờ', 'GiB/ngày/cam'], parts: ['Video'],
      options: [
        { k: 'rc', label: 'Kiểu bitrate', type: 'select', options: { vbr: 'VBR (thay đổi)', cbr: 'CBR (cố định)' } },
        { k: 'bays', label: 'Số khe HDD mỗi NVR', type: 'number', min: 1, max: 64, unit: 'khe' },
        { k: 'smart', label: 'Smart codec (H.264+ / H.265+)', type: 'check' }
      ],
      grp(g, o) {
        const cap = RES[g.res].cap * (g.codec === 'h265' ? .5 : 1) * (o.smart ? (g.codec === 'h265' ? .5 : .6) : 1) * Q2[g.q] * (num(g.fps, 1, 60) / 25) ** .8;
        const avg = o.rc === 'cbr' ? cap : cap * VBR[g.scene], mibh = avg * 3600 / 8 / 1024, gib = mibh * num(g.hours, 0, 24) * share(g) / 1024;
        return { rate: avg / 1000, peak: cap / 1000, day: gib * 1.073741824, gib, parts: [gib * 1.073741824], cols: [nf(cap, 0) + ' kbps', nf(avg, 0) + ' kbps', nf(mibh, 0), nf(gib, 1)] };
      },
      steps(R) {
        const o = R.o, tib = R.need * 1e12 / 2 ** 40, per = R.hdd * 1e12 / 2 ** 40, bays = Math.max(1, num(o.bays, 1, 64));
        return [
          `Bitrate cấu hình mỗi kênh theo độ phân giải (VD 2MP: 4096 kbps H.264, H.265 bằng ½${o.smart ? ', smart codec giảm thêm' : ''}), chỉnh theo FPS và chất lượng.`,
          o.rc === 'cbr' ? 'CBR: luôn ghi đúng bitrate cấu hình.' : 'VBR: bitrate trung bình bằng 50 / 70 / 90% mức cấu hình với cảnh ít / vừa / nhiều chuyển động.',
          `MiB/giờ = kbps × 3600 ÷ 8 ÷ 1024; dung lượng = số kênh × giờ ghi × MiB/giờ = <b>${nf(R.gibDay, 0)} GiB/ngày</b> cho ${R.cams} kênh.`,
          `Lưu ${R.days} ngày = ${nf(R.gibDay * R.days / 1024, 1)} TiB; cộng dự phòng ${nf(R.hr, 0)}% → <b>${nf(tib, 1)} TiB</b> (≈ ${tb(R.need)}).`,
          `Ổ ${R.hdd} TB trên NVR hiện ${nf(per, 2)} TiB → ${R.dk.d} ổ dữ liệu${R.dk.p ? ' + ' + R.dk.p + ' ổ chẵn lẻ' : ''} = <b>${R.dk.n} ổ</b>, tức <b>${R.nvr} NVR</b> loại ${bays} khe.`
        ];
      },
      notes: ['Sát thực tế nhất khi dùng đúng bitrate đang cấu hình trên camera.', 'NVR hiển thị đơn vị nhị phân: ổ 1 TB ≈ 0,91 TiB.', 'Advidia không công bố công cụ tính công khai; đây là cách tính chuẩn của NVR.']
    },
    hw: {
      name: 'Hanwha Vision', product: 'Wisenet', tag: 'WiseStream · ghi sự kiện',
      desc: 'Bitrate theo độ phức tạp cảnh, giảm theo mức WiseStream; ghi sự kiện cộng thêm thời gian ghi trước và sau sự kiện.',
      features: ['Bitrate theo độ phức tạp cảnh', 'WiseStream Thấp / Trung bình / Cao', 'Cộng thời gian ghi trước/sau sự kiện'],
      ref: 'Wisenet Toolbox / DesignPro',
      cols: ['Trước WiseStream', 'WiseStream giảm', 'Bitrate ghi', 'GB/ngày/cam'], parts: ['Video'],
      options: [
        { k: 'ws', label: 'WiseStream', type: 'select', options: map2(WS) },
        { k: 'pp', label: 'Ghi trước/sau sự kiện', type: 'number', min: 0, max: 200, unit: '+%' }
      ],
      grp(g, o) {
        const b = base(g), w = Math.min(.7, WS[o.ws][1] * WADJ[g.scene]), r = b * (1 - w), sh = g.mode === 'mot' ? Math.min(1, share(g) * (1 + num(o.pp, 0, 200) / 100)) : 1, d = gb(r, g.hours, sh);
        return { rate: r, peak: r, day: d, pre: gb(b, g.hours, sh), parts: [d], cols: [mb(b), pct(w), mb(r), nf(d, 1)] };
      },
      steps(R) {
        const o = R.o, ev = R.rows.some(x => x.g.mode === 'mot');
        return [
          'Bitrate ước tính theo độ phân giải, FPS, codec, chất lượng và độ phức tạp cảnh.',
          `WiseStream ${WS[o.ws][0].toLowerCase()}: giảm trung bình <b>${pct(R.saved)}</b> (cảnh tĩnh giảm nhiều hơn).`,
          ev ? `Nhóm ghi theo sự kiện: thời gian ghi cộng thêm ${nf(num(o.pp, 0, 200), 0)}% cho đoạn trước/sau sự kiện.` : 'Tất cả nhóm ghi liên tục.',
          sDay(R), sArch(R), sDisk(R)
        ];
      },
      notes: ['Mức giảm của WiseStream thay đổi theo chuyển động và độ phức tạp cảnh.', 'Nếu dùng Wisenet WAVE (ghi 2 luồng), chọn phương pháp Network Optix.']
    }
  };

  function disks(need, hdd, raid) {
    let d = need > 0 ? Math.ceil(need / hdd - 1e-9) : 0, p = 0;
    if (!d) return { d: 0, p: 0, n: 0 };
    if (raid === 'r5') { d = Math.max(d, 2); p = Math.ceil(d / 7); }
    else if (raid === 'r6') { d = Math.max(d, 2); p = 2 * Math.ceil(d / 10); }
    else if (raid === 'r10') { p = d; }
    return { d, p, n: d + p };
  }

  function run(S, k) {
    const m = METHODS[k], o = S.o[k], st = S.st;
    const days = Math.round(num(st.days, 1, 3650)), hr = num(st.hr, 0, 100), hdd = num(st.hdd, 1, 100);
    const rows = S.groups.map(g => ({ g, n: Math.round(num(g.n, 0, 100000)), r: m.grp(g, o) }));
    const sum = f => rows.reduce((s, x) => s + f(x) * x.n, 0);
    const parts = m.parts.map((nm, i) => ({ nm, cls: 'c' + i, tb: sum(x => x.r.parts[i]) * days / 1000 }));
    const dayGB = sum(x => x.r.day), arch = dayGB * days / 1000, head = arch * hr / 100;
    parts.push({ nm: 'Dự phòng ' + nf(hr, 0) + '%', cls: 'c2', tb: head });
    let need = arch + head;
    if (m.extra) { const e = m.extra(o, need); e.cls = 'c3'; parts.push(e); need += e.tb; }
    const pre = sum(x => x.r.pre != null ? x.r.pre : x.r.day);
    const dk = disks(need, hdd, st.raid);
    const R = {
      k, m, o, st, rows, parts, days, hr, hdd, dayGB, arch, head, need, dk,
      bw: sum(x => x.r.peak), cams: rows.reduce((s, x) => s + x.n, 0),
      saved: pre ? 1 - dayGB / pre : 0, gibDay: sum(x => x.r.gib || 0), raw: dk.n * hdd, usable: dk.d * hdd
    };
    if (k === 'adv') R.nvr = Math.ceil(dk.n / Math.max(1, num(o.bays, 1, 64)));
    return R;
  }

  const OPT_DEF = { nx: { sec: '360', secFps: 10, lores: true, rsv: 10 }, axis: { zs: 'low', dgop: false, dfps: false, nightH: 12, night: 'ir' }, adv: { rc: 'vbr', smart: false, bays: 8 }, hw: { ws: 'med', pp: 15 } };
  const newGroup = (i) => ({ name: 'Nhóm ' + i, n: 10, res: '2MP', fps: 15, codec: 'h265', q: 'med', scene: 'med', mode: 'cont', motion: 30, hours: 24 });
  const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

  function sample() {
    return {
      project: { name: 'Tòa nhà văn phòng mẫu', customer: 'Công ty ABC (mẫu)', site: 'TP. Hồ Chí Minh', author: '', date: today(), code: 'CCTV-001', reportTitle: '', notes: '', conclusion: '' },
      m: 'nx',
      groups: [
        { name: 'Ngoài trời, tường rào', n: 24, res: '4MP', fps: 20, codec: 'h265', q: 'med', scene: 'high', mode: 'cont', motion: 30, hours: 24 },
        { name: 'Hành lang, văn phòng', n: 40, res: '2MP', fps: 15, codec: 'h265', q: 'med', scene: 'low', mode: 'mot', motion: 30, hours: 24 },
        { name: 'Cổng, bãi xe', n: 6, res: '8MP', fps: 25, codec: 'h265', q: 'high', scene: 'med', mode: 'cont', motion: 50, hours: 24 }
      ],
      st: { days: 30, hdd: 8, raid: 'r5', hr: 10 },
      o: JSON.parse(JSON.stringify(OPT_DEF))
    };
  }
  function blank() {
    const s = sample();
    s.project = { name: 'Dự án mới', customer: '', site: '', author: '', date: today(), code: '', reportTitle: '', notes: '', conclusion: '' };
    s.groups = [newGroup(1)];
    return s;
  }

  /* Device picked from the product catalog, stored as a small snapshot in the project file. */
  function cleanDevice(d) {
    if (!d || typeof d !== 'object' || !d.id || !d.model) return null;
    const s = (x, n = 160) => x == null ? '' : String(x).slice(0, n);
    return { id: s(d.id), brand: s(d.brand, 20), model: s(d.model), name: s(d.name), category: s(d.category, 20), mp: isFinite(+d.mp) ? +d.mp : null, maxFps: isFinite(+d.maxFps) ? +d.maxFps : null, url: s(d.url, 400) };
  }
  const resForMp = mp => {
    if (!isFinite(+mp) || +mp <= 0) return null;
    let best = null, dist = Infinity;
    for (const [k, v] of Object.entries(RES)) { const dd = Math.abs(v.mp - mp); if (dd < dist) { dist = dd; best = k; } }
    return best;
  };

  /* Validate a loaded project so bad files cannot break the engine. */
  function sanitize(v) {
    if (!v || typeof v !== 'object' || !Array.isArray(v.groups)) throw new Error('invalid');
    const d = sample(), out = { project: {}, m: pick(METHODS, v.m, 'nx'), groups: [], st: {}, o: {} };
    for (const k of Object.keys(d.project)) out.project[k] = String((v.project && v.project[k]) ?? (k === 'date' ? d.project.date : '')).slice(0, 2000);
    out.groups = v.groups.slice(0, 500).map((g, i) => {
      g = g || {}; const n = newGroup(i + 1);
      return {
        name: String(g.name ?? n.name).slice(0, 120), n: num(g.n ?? n.n, 0, 100000), res: pick(RES, g.res, '2MP'), fps: num(g.fps ?? n.fps, 1, 60),
        codec: pick(CO, g.codec, 'h265'), q: pick(LV, g.q, 'med'), scene: pick(LV, g.scene, 'med'), mode: pick(MODE, g.mode, 'cont'),
        motion: num(g.motion ?? 30, 0, 100), hours: num(g.hours ?? 24, 0, 24), device: cleanDevice(g.device)
      };
    });
    if (!out.groups.length) out.groups.push(newGroup(1));
    const st = v.st || {};
    out.st = { days: num(st.days ?? 30, 1, 3650), hdd: HDDS.includes(+st.hdd) ? +st.hdd : 8, raid: pick(RAID, st.raid, 'r5'), hr: num(st.hr ?? 10, 0, 100) };
    for (const k of Object.keys(OPT_DEF)) {
      const src = (v.o && v.o[k]) || {}, o = {};
      for (const opt of METHODS[k].options) {
        const def = OPT_DEF[k][opt.k], x = src[opt.k];
        o[opt.k] = opt.type === 'check' ? (x === undefined ? def : !!x) : opt.type === 'select' ? pick(opt.options, String(x), def) : num(x ?? def, opt.min, opt.max);
      }
      out.o[k] = o;
    }
    return out;
  }

  root.Calc = { RES, LV, CODEC, MODE, RAID, RAID_INFO, HDDS, METHODS, run, sample, blank, sanitize, newGroup, num, cleanDevice, resForMp, fmt: { nf, tb, pct, mb } };
})(typeof window !== 'undefined' ? window : globalThis);
