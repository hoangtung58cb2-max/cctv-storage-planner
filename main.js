'use strict';
const { app, BrowserWindow, Menu, ipcMain, dialog, shell, net } = require('electron');
const path = require('path');
const fs = require('fs');

const APP_NAME = 'CCTV Storage Planner';
let win = null;
let dirty = false;
let pendingFile = process.argv.slice(1).find(a => /\.camproj$/i.test(a)) || null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const f = argv.slice(1).find(a => /\.camproj$/i.test(a));
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      if (f) sendFile(f);
    }
  });
}

function sendFile(p) {
  try {
    const data = fs.readFileSync(p, 'utf8');
    win.webContents.send('load-file', { path: p, data });
  } catch (e) {
    dialog.showErrorBox(APP_NAME, 'Không mở được file:\n' + p);
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1100, minHeight: 680,
    title: APP_NAME, backgroundColor: '#f3f5f8', show: false,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.webContents.on('did-finish-load', () => { if (pendingFile) { sendFile(pendingFile); pendingFile = null; } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('close', e => {
    if (!dirty) return;
    const r = dialog.showMessageBoxSync(win, {
      type: 'question', buttons: ['Lưu', 'Không lưu', 'Hủy'], defaultId: 0, cancelId: 2, noLink: true,
      title: APP_NAME, message: 'Dự án có thay đổi chưa lưu.', detail: 'Bạn có muốn lưu trước khi thoát?'
    });
    if (r === 1) return;
    e.preventDefault();
    if (r === 0) win.webContents.send('menu', 'save-close');
  });
  win.on('closed', () => { win = null; });
}

const send = a => () => win && win.webContents.send('menu', a);
function buildMenu() {
  const tpl = [
    { label: 'Tệp', submenu: [
      { label: 'Dự án mới', accelerator: 'CmdOrCtrl+N', click: send('new') },
      { label: 'Mở dự án…', accelerator: 'CmdOrCtrl+O', click: send('open') },
      { type: 'separator' },
      { label: 'Lưu', accelerator: 'CmdOrCtrl+S', click: send('save') },
      { label: 'Lưu thành…', accelerator: 'CmdOrCtrl+Shift+S', click: send('saveas') },
      { type: 'separator' },
      { label: 'Xuất report PDF…', accelerator: 'CmdOrCtrl+E', click: send('pdf') },
      { label: 'Xuất Excel…', click: send('xlsx') },
      { label: 'In report…', accelerator: 'CmdOrCtrl+P', click: send('print') },
      { type: 'separator' },
      { label: 'Thoát', role: 'quit' }
    ] },
    { label: 'Chỉnh sửa', submenu: [
      { label: 'Hoàn tác', role: 'undo' }, { label: 'Làm lại', role: 'redo' }, { type: 'separator' },
      { label: 'Cắt', role: 'cut' }, { label: 'Sao chép', role: 'copy' }, { label: 'Dán', role: 'paste' }, { label: 'Chọn tất cả', role: 'selectAll' }
    ] },
    { label: 'Xem', submenu: [
      { label: 'Thông tin dự án', accelerator: 'CmdOrCtrl+1', click: send('nav:project') },
      { label: 'Danh sách camera', accelerator: 'CmdOrCtrl+2', click: send('nav:cameras') },
      { label: 'Thiết bị', accelerator: 'CmdOrCtrl+3', click: send('nav:devices') },
      { label: 'Lưu trữ & RAID', accelerator: 'CmdOrCtrl+4', click: send('nav:storage') },
      { label: 'Phương pháp tính', accelerator: 'CmdOrCtrl+5', click: send('nav:method') },
      { label: 'Report', accelerator: 'CmdOrCtrl+6', click: send('nav:report') },
      { type: 'separator' },
      { label: 'Phóng to', role: 'zoomIn' }, { label: 'Thu nhỏ', role: 'zoomOut' }, { label: 'Cỡ gốc', role: 'resetZoom' },
      { type: 'separator' }, { label: 'Toàn màn hình', role: 'togglefullscreen' }
    ] },
    { label: 'Trợ giúp', submenu: [
      { label: 'Giới thiệu', click: () => dialog.showMessageBox(win, {
        type: 'info', title: APP_NAME, message: APP_NAME + ' ' + app.getVersion(),
        detail: 'Tính dung lượng lưu trữ camera theo phương pháp Network Optix, Axis, Advidia và Hanwha Vision. Danh mục thiết bị Axis, Hanwha Vision, Advidia lấy từ website công khai của các hãng; hình ảnh tải trực tuyến.\n\nKết quả là ước tính theo cách tính đặc trưng của từng hãng, không phải công cụ chính thức. Nên đối chiếu với công cụ của hãng và đo bitrate thực tế trước khi chốt cấu hình.'
      }) }
    ] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

const FILTER = [{ name: 'Dự án CCTV Storage (*.camproj)', extensions: ['camproj'] }, { name: 'JSON', extensions: ['json'] }];

ipcMain.handle('open-project', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Mở dự án', filters: FILTER, properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  return { path: p, data: fs.readFileSync(p, 'utf8') };
});

ipcMain.handle('save-project', async (_e, { data, path: p, saveAs, name }) => {
  if (!p || saveAs) {
    const r = await dialog.showSaveDialog(win, { title: 'Lưu dự án', defaultPath: (name || 'du-an') + '.camproj', filters: FILTER });
    if (r.canceled || !r.filePath) return null;
    p = r.filePath;
  }
  fs.writeFileSync(p, data, 'utf8');
  return p;
});

ipcMain.handle('export-pdf', async (_e, { name }) => {
  const r = await dialog.showSaveDialog(win, { title: 'Xuất report PDF', defaultPath: (name || 'report') + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled || !r.filePath) return null;
  const buf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true });
  fs.writeFileSync(r.filePath, buf);
  shell.openPath(r.filePath);
  return r.filePath;
});

ipcMain.handle('export-xlsx', async (_e, { name, bytes }) => {
  const r = await dialog.showSaveDialog(win, { title: 'Xuất Excel', defaultPath: (name || 'bang-tinh') + '.xlsx', filters: [{ name: 'Excel', extensions: ['xlsx'] }] });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, Buffer.from(bytes));
  return r.filePath;
});

/* Product catalog: bundled snapshot in src/catalog-data.js; "Cập nhật danh mục" re-runs the fetchers
   (catalog/fetchers/<brand>.js) with Chromium networking and keeps the result in userData/catalog. */
const CAT_BRANDS = ['axis', 'hanwha', 'advidia'];
const catDir = () => path.join(app.getPath('userData'), 'catalog');
ipcMain.handle('catalog-overrides', () => {
  const out = {};
  for (const b of CAT_BRANDS) {
    try { const d = JSON.parse(fs.readFileSync(path.join(catDir(), b + '.json'), 'utf8')); if (d && Array.isArray(d.products) && d.products.length) out[b] = d; } catch (e) { /* none saved */ }
  }
  return out;
});
let catBusy = false;
ipcMain.handle('catalog-update', async (_e, brands) => {
  if (catBusy) throw new Error('Đang cập nhật');
  const list = Array.isArray(brands) ? CAT_BRANDS.filter(b => brands.includes(b)) : CAT_BRANDS;
  catBusy = true;
  const data = {}, errors = {};
  try {
    fs.mkdirSync(catDir(), { recursive: true });
    for (const b of list) {
      const log = msg => { if (win) win.webContents.send('catalog-progress', { brand: b, msg: String(msg).slice(0, 200) }); };
      try {
        const mod = require(path.join(__dirname, 'catalog', 'fetchers', b + '.js'));
        log('Bắt đầu tải…');
        const d = await mod.fetchCatalog({ fetch: (u, o) => net.fetch(u, o), log });
        if (!d || !Array.isArray(d.products) || !d.products.length) throw new Error('không lấy được sản phẩm nào');
        fs.writeFileSync(path.join(catDir(), b + '.json'), JSON.stringify(d));
        data[b] = d;
      } catch (e) { errors[b] = String((e && e.message) || e).slice(0, 200); }
    }
  } finally { catBusy = false; }
  return { data, errors };
});

ipcMain.handle('print', () => new Promise(res => win.webContents.print({ printBackground: true }, ok => res(ok))));
ipcMain.on('set-dirty', (_e, d) => { dirty = !!d; });
ipcMain.on('quit-now', () => { dirty = false; if (win) win.close(); });

app.whenReady().then(() => {
  buildMenu();
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
