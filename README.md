# Trợ Lý Học Tập & Cá Nhân

Ứng dụng Windows cho sinh viên: nhắc việc, lập kế hoạch, ghi thu chi và xem lịch học trong một cửa sổ. App chạy ngầm ở khay hệ thống để nhắc đúng giờ. Dữ liệu chỉ nằm trên máy bạn, không cần tài khoản.

## Tải về

**[Tải bản mới nhất cho Windows](https://github.com/HielChun08022007/Daily-Planner-App/releases/latest)**

Trong phần **Assets**, tải file `.exe` rồi mở, không cần cài đặt. File chưa được ký số, nên Windows có thể hiện cảnh báo ở lần mở đầu tiên.

![Trang Nhắc việc](docs/images/tasks.png)

## Tính năng

### Nhắc việc
- Deadline một lần, hoặc thói quen lặp lại hàng ngày hay từ thứ 2 đến thứ 6.
- Một deadline đặt được nhiều mốc nhắc: từ 7 ngày trước cho tới đúng giờ.
- Đến giờ, app hiện thông báo Windows và thanh nhắc có nút **Hoàn thành** / **Báo lại**.
- Mở app sau khi tắt, bạn thấy danh sách những lời nhắc đã lỡ.
- Xóa nhầm thì bấm **Hoàn tác** trong 6 giây.

### Kế hoạch
- Kế hoạch theo ngày hoặc theo tuần, có checklist và phần trăm tiến độ.
- Kế hoạch cũ chưa xong được gom lại để bạn chuyển sang hôm nay hoặc tuần này.

![Trang Kế hoạch](docs/images/planner.png)

### Chi tiêu
- Ghi nhanh số tiền bằng cách gõ tắt: `50k`, `1,5tr`, `1tr2`.
- Lịch thu chi theo tháng, báo cáo theo tháng và theo năm.
- Hạn mức ngày, tháng và từng danh mục, có cảnh báo khi sắp vượt.
- Tự thêm, sửa hoặc ẩn danh mục.

![Trang Chi tiêu](docs/images/expenses.png)

### Lịch học
- Xem lịch theo tuần, theo tiết hoặc theo giờ, và nhảy tới ngày bất kỳ.
- Nhập thời khóa biểu bằng cách dán từ MyBK (ĐH Bách Khoa TP.HCM) hoặc từ tệp `.ics`.
- Thêm lịch thi, buổi học bù, ngày nghỉ; báo khi hai môn trùng giờ.
- Sửa được giờ của từng tiết.

![Trang Lịch học](docs/images/schedule.png)

### Dùng hằng ngày
- Giao diện sáng, tối, hoặc theo Windows.
- **Ctrl+N** để thêm mới ở trang đang mở.
- Khung giờ yên lặng để không bị nhắc lúc nghỉ.
- Tự sao lưu mỗi ngày, giữ 7 bản gần nhất, khôi phục ngay trong app.

![Giao diện tối](docs/images/dark.png)

## Chạy từ mã nguồn

Cần Windows và [Node.js](https://nodejs.org) 22 hoặc 24. Với Node.js 26, `npm start` hiện chưa chạy được vì bước cài đặt giải nén Electron bị thiếu tệp.

```powershell
npm.cmd ci
npm.cmd start
```

Đóng gói thành file `.exe`, kết quả nằm trong thư mục `dist`:

```powershell
npm.cmd run build
```

## Dữ liệu của bạn

- Mọi thứ nằm trong `%APPDATA%\tro-ly-hoc-tap-desktop\data.json`, bản sao lưu ở thư mục `backups` bên cạnh. Các tệp này không mã hóa.
- Mã của app không gửi dữ liệu của bạn ra mạng.
- Chuyển sang máy khác bằng **Xuất JSON backup** và **Nhập JSON backup** trong trang Cài đặt.

## Nên biết

- App phải đang chạy, dù chỉ ở khay hệ thống, thì mới nhắc được. Có thể bật **Tự khởi động cùng Windows** trong Cài đặt.
- Bấm **X** là thu xuống khay. Muốn tắt hẳn, chuột phải vào biểu tượng ở khay rồi chọn **Thoát hẳn**.
- Giao diện chỉ có tiếng Việt, tiền tính bằng đồng.

## Cấu trúc mã

| Thư mục | Nội dung |
|---|---|
| `electron/` | Cửa sổ, khay hệ thống, bộ nhắc việc, lưu dữ liệu và sao lưu |
| `app/src/dashboard/` | Khung chính của giao diện |
| `app/src/modules/` | Năm trang: nhắc việc, kế hoạch, chi tiêu, lịch học, cài đặt |
| `app/src/shared/`, `app/src/styles/` | Hàm dùng chung, màu sắc và kiểu chữ |
| `build/` | Ghi tên, phiên bản và biểu tượng vào file `.exe` |

Viết bằng Electron và JavaScript thuần, không dùng framework giao diện. Có một bản tiện ích cho trình duyệt ở [personal-productivity-extension](https://github.com/HielChun08022007/personal-productivity-extension).
