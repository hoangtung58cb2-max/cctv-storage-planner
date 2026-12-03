# CCTV Storage Planner

Phần mềm Windows tính dung lượng lưu trữ camera theo 4 phương pháp: Network Optix, Axis, Advidia, Hanwha Vision.

## Cài đặt

Tải bản mới nhất ở mục [Releases](../../releases).

**Bộ cài** `CCTV-Storage-Planner-Setup-1.1.0.exe`
1. Chạy file cài đặt. Nếu Windows hiện "Windows protected your PC", bấm **More info → Run anyway** (phần mềm chưa ký số).
2. Cài vào `%LOCALAPPDATA%\Programs\CCTV Storage Planner`, không cần quyền Administrator.
3. Có shortcut ngoài Desktop và Start Menu. File dự án `.camproj` mở bằng double-click.
4. Gỡ cài đặt: Settings → Apps → CCTV Storage Planner → Uninstall.

**Bản portable** `CCTV-Storage-Planner-1.1.0-portable-win64.zip`: giải nén, chạy `CCTV Storage Planner.exe`.

Yêu cầu: Windows 10/11 64-bit.

## Chức năng

| Màn hình | Nội dung |
|---|---|
| Thông tin dự án | Tên dự án, khách hàng, địa điểm, mã hồ sơ, người lập, tiêu đề report, kết luận |
| Danh sách camera | Bảng nhóm camera: thiết bị, số lượng, độ phân giải (kèm pixel), FPS, codec, chất lượng, chuyển động, chế độ ghi, giờ ghi. Cột tên và cột kết quả luôn hiện khi cuộn ngang |
| Thiết bị | Danh mục camera và đầu ghi Axis, Hanwha Vision, Advidia: hình ảnh, mô tả, bảo hành, hỗ trợ. Lọc theo hãng, loại, độ phân giải; sắp xếp theo loại và hãng. So sánh tối đa 6 sản phẩm (nền vàng nhạt = tương đương, vàng đậm = khác nhau, chữ đậm ▲ = tốt hơn), xuất Excel |
| Lưu trữ & RAID | Số ngày lưu, ổ cứng, RAID 5/6/10, % dự phòng; số ổ đề xuất |
| Phương pháp tính | Chọn hãng, tùy chọn riêng của từng hãng, so sánh 4 phương pháp |
| Report | Báo cáo A4 theo phương pháp đã chọn, sửa trực tiếp được; xuất PDF, Excel, in |

Phím tắt: Ctrl+N mới, Ctrl+O mở, Ctrl+S lưu, Ctrl+E xuất PDF, Ctrl+P in, Ctrl+1…6 chuyển màn hình.

**Chọn thiết bị cho nhóm camera:** ở Danh sách camera bấm “Chọn thiết bị” → danh mục mở ở chế độ chọn → bấm “Chọn” trên sản phẩm. Độ phân giải tự đặt theo MP của thiết bị, FPS giảm về mức tối đa của thiết bị nếu đang cao hơn. Thiết bị in trong report (mục “Thiết bị đề xuất”) và trong file Excel.

**Sửa trên report:** chữ có gạch chân chấm sửa được trực tiếp (tên dự án, khách hàng, địa điểm, người lập, ngày lập, mã hồ sơ, tiêu đề, số ngày lưu, % dự phòng, tên nhóm, số lượng, FPS, giờ ghi, ghi chú, kết luận). Giá trị sửa được ghi vào dự án, nên các màn hình khác, các con số tính toán và file Excel cập nhật theo. Kết luận để trống thì phần mềm tự viết theo kết quả tính.

**Dữ liệu thiết bị:** lấy từ website công khai của các hãng tại thời điểm build (ngày cập nhật ghi ở đầu màn hình Thiết bị). Hình ảnh sản phẩm tải trực tuyến từ website hãng, cần mạng Internet. Nút “Cập nhật danh mục” tải lại danh mục mới nhất và lưu trong `%APPDATA%\CCTV Storage Planner\catalog`. Thông số có thể thiếu hoặc khác datasheet; luôn kiểm tra datasheet chính thức trước khi chốt.

Kết quả là ước tính theo cách tính đặc trưng của từng hãng, không phải công cụ chính thức. Đối chiếu với Nx System Calculator, AXIS Site Designer, Wisenet Toolbox và đo bitrate thực tế trước khi chốt cấu hình.

## Build lại

Cần Node.js 20+ và NSIS 3 (`makensis`).

```bash
npm install
node catalog/fetchers/axis.js    # (tùy chọn) tải lại danh mục từng hãng vào catalog/data/
npm run pack:win                 # gộp catalog/data vào src/catalog-data.js, tạo dist/win-unpacked
makensis build/installer.nsi     # tạo dist/CCTV-Storage-Planner-Setup-<version>.exe
```

Chạy thử khi phát triển: `npm start`.

Cấu trúc: `main.js` (cửa sổ, menu, lưu file, PDF, cập nhật danh mục), `preload.js` (cầu nối an toàn), `src/calc.js` (công thức 4 phương pháp), `src/app.js` (giao diện), `src/devices.js` (danh mục, so sánh thiết bị), `catalog/fetchers/*.js` (tải danh mục từ website hãng, xem `catalog/SCHEMA.md`), `scripts/build-catalog.js`, `src/styles.css`, `build/installer.nsi` (bộ cài tiếng Việt), `build/after-pack.js` (gắn icon vào exe).
