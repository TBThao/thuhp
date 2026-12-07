# Hướng dẫn cài đặt Tự động gạch nợ & Quản lý học phí nhiều tháng

Hệ thống gồm 2 phần kết nối trực tiếp với nhau qua file **Google Sheets** của bạn:
1. **Trang web cho học sinh (`index.html`, `styles.css`, `app.js`)**: Học sinh nhập tên (hoặc Mã HS như `HP01`), hệ thống tự động đếm tất cả các tháng chưa đóng, cho phép chọn đóng toàn bộ hoặc đóng từng tháng (ưu tiên từ tháng cũ nhất), tạo mã **VietQR** điền sẵn số tiền & nội dung chuẩn, và **tự động nhảy sang "Đã đóng đủ" ngay sau khi chuyển khoản**.
2. **Trình tự động hóa trên Google Sheets (`google-apps-script/Code.gs`)**:
   - Tự động nâng cấp bảng cũ sang bảng nhiều tháng (`T11/2026`, `T12/2026`...) và sao lưu bản cũ.
   - Đầu mỗi tháng tự động mở thêm cột tháng mới.
   - Nhận **Webhook 24/7 từ SePay / Casso** để tự động điền `x` gạch nợ vào đúng các tháng học sinh vừa đóng và lưu nhật ký tại tab `LichSuGiaoDich`.

---

## Bước 1: Cài đặt Google Apps Script vào Google Sheets (3 phút)

1. Mở file Google Sheets danh sách học sinh của bạn.
2. Trên thanh menu, chọn **Tiện ích mở rộng (Extensions) → Apps Script**.
3. Xóa đoạn code mặc định `function myFunction() {}` đang có sẵn, sau đó **sao chép toàn bộ nội dung file [`google-apps-script/Code.gs`](google-apps-script/Code.gs)** dán vào và bấm **Lưu (Ctrl + S)**.
4. Tải lại (F5) trang Google Sheets của bạn. Sau vài giây, trên thanh công cụ sẽ xuất hiện menu mới tên là **`🎓 Quản lý Học phí`**.
5. Bấm **`🎓 Quản lý Học phí → 🚀 1. Khởi tạo & Nâng cấp bảng tính`**:
   - Lần đầu chạy, Google sẽ hỏi cấp quyền cho script của chính bạn: bấm **Xem lại quyền (Review permissions)** → chọn tài khoản Google của bạn → **Nâng cao (Advanced)** → **Đi tới dự án (Go to ...)** → **Cho phép (Allow)**.
   - Bấm lại **`🎓 Quản lý Học phí → 🚀 1. Khởi tạo & Nâng cấp bảng tính`** một lần nữa để hoàn tất nâng cấp!
   - Toàn bộ danh sách học sinh và cột ghi chú nợ `-1` cũ sẽ tự động chuyển thành bảng nhiều tháng (`id | name | class | cost | T11/2026 | T12/2026`), kèm bản sao lưu tại tab `SaoLuu_BanCu`.

---

## Bước 2: Quy ước nhập liệu siêu gọn trên Google Sheets

Trên tab đầu tiên (`HocSinh`), từ cột tháng (`T11/2026`, `T12/2026`...) trở đi, bạn có thể để tự động hoàn toàn hoặc chỉnh tay rất linh hoạt:

| Giá trị trong ô tháng | Ý nghĩa trên trang đóng học phí |
| :--- | :--- |
| **Để trống** | **Chưa đóng** — tự động tính bằng mức `cost` mặc định của học sinh đó. |
| **`x`** | **Đã đóng đủ** (hệ thống tự động điền `x` kèm ghi chú ngày giờ khi nhận chuyển khoản). |
| **`-`** hoặc **`nghỉ`** | **Miễn thu / Nghỉ học tháng đó** — không tính vào số tháng nợ (dùng cho học sinh mới vào giữa chừng hoặc xin nghỉ 1 tháng). |
| **Một con số** (VD: `350000`) | **Số tiền riêng hoặc số tiền còn thiếu của tháng đó** — dùng khi tháng đó học sinh học ít buổi nên thu mức khác `cost`, hoặc khi phụ huynh chuyển khoản thiếu một phần (hệ thống tự tính phần còn thiếu điền vào ô). |

> **Mẹo:** Khi muốn đổi Ngân hàng hoặc Số tài khoản nhận tiền, bạn chỉ cần sang tab **`CaiDat`** trong Google Sheets và chọn ngân hàng từ ô danh sách xổ xuống — trang web sẽ tự động đổi mã VietQR mà **không cần sửa code trên GitHub**.

---

## Bước 3: Triển khai Web App & Kết nối SePay / Casso tự động 100%

### 3.1. Triển khai Web App trên Apps Script
1. Mở lại cửa sổ **Apps Script** của file Sheet.
2. Ở góc phải trên cùng, bấm **Triển khai (Deploy) → Tùy chọn triển khai mới (New deployment)**.
3. Nhấn biểu tượng bánh răng ⚙️ bên cạnh "Chọn loại" → chọn **Ứng dụng web (Web app)**:
   - **Thực thi dưới tên (Execute as):** `Tôi (Me)`
   - **Ai có quyền truy cập (Who has access):** `Bất kỳ ai (Anyone)` *(Bắt buộc chọn Anyone để máy chủ SePay/Casso gửi được thông báo giao dịch vào)*.
4. Bấm **Triển khai (Deploy)**.
5. Quay lại Google Sheets, bấm menu **`🎓 Quản lý Học phí → 🔗 Xem URL & Mã bảo mật Webhook (SePay / Casso)`** và sao chép đường dẫn đầy đủ (có đuôi `?secret=...` ở cuối để bảo mật tuyệt đối).

### 3.2. Kiểm tra thử ngay trên Google Sheets
Trước khi nối ngân hàng thật, bạn có thể bấm:
**`🎓 Quản lý Học phí → 🧪 Giả lập giao dịch chuyển khoản`**
- Nhập thử nội dung: `HP01 T1126 T1226 DOAN GIA HY`
- Nhập thử số tiền: `1000000`
Bạn sẽ thấy các ô `T11/2026` và `T12/2026` của học sinh `HP01` lập tức chuyển sang **`x`** màu xanh lá, kèm chi tiết giao dịch trong tab `LichSuGiaoDich`!

### 3.3. Liên kết tài khoản ngân hàng với SePay (hoặc Casso)
> **Lưu ý thực tế về ngân hàng cá nhân:** Trên [SePay.vn](https://my.sepay.vn), các tài khoản **cá nhân** của **MBBank, VPBank, ACB, BIDV, VietinBank, TPBank, OCB, MSB, KienlongBank** liên kết trực tiếp qua app chỉ mất 2 phút và có gói miễn phí hàng tháng. Riêng **Vietcombank** trên SePay hiện yêu cầu gói OneQR Hộ kinh doanh/Doanh nghiệp — do đó nếu bạn dùng tài khoản cá nhân, cách nhanh và miễn phí nhất là liên kết 1 tài khoản **MBBank / VPBank / ACB / BIDV** vào SePay rồi chọn ngân hàng tương ứng ở ô `B2` tab **`CaiDat`** trên Google Sheets.

1. Đăng ký / đăng nhập [my.sepay.vn](https://my.sepay.vn) và liên kết tài khoản ngân hàng nhận học phí ở mục **Ngân hàng**.
2. Vào mục **Tích hợp WebHooks → + Thêm webhook**:
   - **Sự kiện:** `Có tiền vào`
   - **Tài khoản ngân hàng:** Chọn tài khoản nhận học phí của bạn
   - **Lọc theo mã thanh toán:** Chọn `Không lọc` (để kể cả phụ huynh quên mã nhưng gõ đúng tên con vẫn tự động gạch nợ được!)
   - **Gọi đến URL:** Dán đường dẫn `https://script.google.com/macros/s/.../exec?secret=...` đã lấy ở mục 3.1
   - **Kiểu chứng thực:** `Không chứng thực` (vì đã bảo mật bằng khóa `?secret=` riêng của bạn trên URL)
   - **Định dạng dữ liệu:** `JSON`
3. Bấm **Thêm** hoàn tất! Từ thời điểm này, mỗi khi học sinh quét mã QR chuyển khoản, bảng Google Sheets sẽ tự động đánh dấu `x` trong vòng 5–15 giây và màn hình điện thoại của học sinh cũng tự động báo **"🎉 Đã tự động ghi nhận thanh toán!"**.
