# Hướng dẫn cài đặt Tự động gạch nợ & Quản lý học phí nhiều tháng (v2.1)

Hệ thống gồm 2 phần kết nối trực tiếp với nhau qua file **Google Sheets** của bạn:
1. **Trang web cho học sinh (`index.html`, `styles.css`, `app.js`)**: Học sinh nhập tên (hoặc Mã HS như `HP01`), hệ thống tự động đếm các tháng chưa đóng, cho phép chọn đóng toàn bộ hoặc đóng từ tháng cũ nhất, tạo mã **VietQR** điền sẵn số tiền & nội dung chuẩn, và **tự động báo "Đã đóng đủ" ngay sau khi chuyển khoản**.
2. **Trình tự động hóa trên Google Sheets (`google-apps-script/Code.gs`)**:
   - **Kết nối trực tiếp SePay bằng API Token (Khuyên dùng số 1)**: Google Sheets chủ động kéo giao dịch mới từ SePay mỗi phút 24/7 — **không cần cấu hình Webhook phức tạp, không bị lỗi `302 Redirect` của Google Apps Script, không bị lỗi nhầm link `/dev` và `/exec`**.
   - Đầu mỗi tháng tự động mở thêm cột tháng mới.
   - Chống gạch nợ nhầm thông minh: nếu bạn đã tự gõ `x` tay cho tháng 11, giao dịch tháng 11 khi đối soát sẽ chỉ gắn ghi chú biên lai vào ô tháng 11 chứ không bao giờ nhảy nhầm sang tháng 12.

---

## Bước 1: Cập nhật mã `Code.gs` mới vào Google Sheets (1 phút)

1. Mở file Google Sheets của bạn → chọn **Tiện ích mở rộng (Extensions) → Apps Script**.
2. Xóa toàn bộ code cũ trong cửa sổ đó, **sao chép toàn bộ nội dung file [`google-apps-script/Code.gs`](google-apps-script/Code.gs)** mới dán vào và bấm **Lưu (Ctrl + S)**.
3. Tải lại (F5) trang Google Sheets để làm mới menu **`🎓 Quản lý Học phí`**.

---

## Bước 2: Kết nối SePay bằng API Token — Ổn định 100%, không cần Webhook (1 phút)

1. Đăng nhập [my.sepay.vn](https://my.sepay.vn) *(đảm bảo công tắc **Test mode** ở thanh menu trái đang **TẮT** để nhận giao dịch thật từ MBBank)*.
2. Vào mục **Cấu hình Công ty → API Access → + Thêm API**:
   - Đặt tên bất kỳ (ví dụ: `Google Sheets Học Phí`), trạng thái **Active / Hoạt động**, bấm **Thêm**.
   - **Copy mã API Token** vừa hiện ra.
3. Quay lại file Google Sheets của bạn, bấm menu:
   **`🎓 Quản lý Học phí → 🔑 2. Kết nối SePay bằng API Token (Khuyên dùng - Ổn định 100%)`**
4. Dán mã API Token vừa copy vào ô và bấm **OK** *(nếu Google hỏi cấp quyền kết nối mạng lần đầu cho `UrlFetchApp`, bấm **Allow / Cho phép**, rồi dán lại Token một lần nữa)*.
5. Ngay lập tức, hệ thống sẽ kiểm tra kết nối trực tiếp với SePay, hỏi bạn có muốn đối soát bù các giao dịch gần đây không và **tự động bật lịch quét ngầm 1 phút/lần 24/7**!

> **Kiểm tra trạng thái bất cứ lúc nào:** Bấm **`🎓 Quản lý Học phí → 🔍 Kiểm tra chẩn đoán kết nối SePay & Ngân hàng`** để xem danh sách số tài khoản MBBank đang liên kết trên SePay và giao dịch tiền vào mới nhất mà SePay nhận được.

---

## Bước 3 (Tùy chọn phụ trợ): Cài thêm Webhook chuẩn `/exec` nếu muốn tốc độ 3 giây

Khi đã làm xong **Bước 2 (API Token)** ở trên thì hệ thống đã tự động 100% trong vòng <= 1 phút. Nếu bạn muốn tăng tốc lên tức thì (3–5 giây ngay lúc học sinh vừa bấm chuyển khoản):

1. Trong cửa sổ **Apps Script**, bấm **Triển khai (Deploy) → Tùy chọn triển khai mới (New deployment)** → chọn **Ứng dụng web (Web app)** (*Thực thi dưới tên: Tôi*, *Quyền truy cập: Bất kỳ ai*) → bấm **Triển khai**.
2. Copy **URL ứng dụng web** ở hộp thoại hiện ra *(bắt buộc kết thúc bằng đuôi `/exec`, **tuyệt đối không dùng** link có đuôi `/dev`)*.
3. Quay lại Google Sheets, bấm **`🎓 Quản lý Học phí → 🔗 Cấu hình Webhook phụ trợ (SePay / Casso)`**, dán link `/exec` vừa copy vào ô trên để nhận link đầy đủ có đuôi `?secret=...` và dán vào mục **Webhooks** trên SePay (Sự kiện: *Tiền vào*, Tắt mục *"Bỏ qua giao dịch không có mã"*).

---

## Quy ước nhập liệu trên bảng `HocSinh`

| Giá trị trong ô tháng | Ý nghĩa trên trang đóng học phí |
| :--- | :--- |
| **Để trống** | **Chưa đóng** — tự động tính bằng mức `cost` mặc định của học sinh đó. |
| **`x`** | **Đã đóng đủ** (hệ thống tự động điền `x` kèm ghi chú biên lai ngày giờ khi tiền vào MBBank). |
| **`-`** hoặc **`nghỉ`** | **Miễn thu / Nghỉ học tháng đó** — không tính vào số tháng nợ. |
| **Một con số** (VD: `350000`) | **Số tiền riêng hoặc số tiền còn thiếu của tháng đó**. |
