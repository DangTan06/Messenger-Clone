# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Người dùng chính:** Sinh viên, kỹ sư phần mềm, giảng viên hoặc người đánh giá kỹ thuật sử dụng ứng dụng trong bối cảnh đồ án, demo trực tiếp và kiểm thử bảo mật trên laptop cá nhân (RAM 16 GB, chạy bằng CPU, không cần GPU hay Internet sau khi cài đặt).
- **Tình huống sử dụng:** Trình diễn và kiểm chứng toàn bộ vòng đời ứng dụng chat realtime (đăng ký/đăng nhập, chat 1-1, chat nhóm, gửi file/ảnh, tìm kiếm, thu hồi tin nhắn, trò chuyện với AI Assistant hướng dẫn sử dụng app) đồng thời đối chiếu các cơ chế bảo mật thực tế (mã hóa AES-256-GCM at rest, xoay vòng refresh token, chống IDOR/CSRF/XSS, xác thực nội bộ AI service).

## Product Purpose

Messener Fake là ứng dụng nhắn tin realtime giống Messenger tích hợp Trợ lý AI tự huấn luyện bằng Machine Learning (`scikit-learn`), chạy hoàn toàn local và offline. Sản phẩm chứng minh khả năng xây dựng một hệ thống nhắn tin đầy đủ chức năng, giao diện 100% tiếng Việt, đáp ứng tiêu chuẩn bảo mật nghiêm ngặt mà không gửi dữ liệu người dùng ra dịch vụ bên ngoài.

Thành công có nghĩa là:
- Nhắn tin 1-1 và nhóm hoạt động mượt mà theo thời gian thực (trạng thái gửi/nhận/đã xem, typing, online/offline, reaction, reply, thu hồi xóa thật dữ liệu, đính kèm file/ảnh được mã hóa).
- AI Assistant phân loại intent chính xác và trả lời khớp 100% với giao diện, nút bấm và tính năng thực tế của ứng dụng, không bịa tính năng, không dùng LLM bên ngoài.
- Vượt qua toàn bộ kiểm thử chức năng và rà soát bảo mật (encryption at rest, không lưu plaintext trong SQLite hay `server/uploads/`, kiểm tra quyền chặt chẽ, `npm audit` / `pip-audit`).

## Positioning

- **100% Local & Offline ML:** Không gọi Ollama, OpenAI, Gemini, Anthropic hay bất kỳ mô hình pretrained/API bên ngoài nào; toàn bộ mô hình phân loại ý định (TF-IDF + LogisticRegression) tự huấn luyện từ dataset JSON của dự án và chạy trên CPU.
- **Bảo mật ưu tiên quyền riêng tư:** Tin nhắn, tên file gốc, file đính kèm và avatar đều được mã hóa AES-256-GCM phía server (encryption at rest với HKDF-SHA256 tách khóa và AAD ràng buộc metadata); Access token chỉ giữ trong RAM (Zustand), Refresh token lưu cookie `HttpOnly` xoay vòng có phát hiện tái sử dụng; không analytics, không CDN bên ngoài.

## Operating Context

- **Môi trường vận hành:** Chạy cục bộ trên máy tính cá nhân (`client` cổng `5173`, `server` cổng `3001` bind mặc định `127.0.0.1`, `ai-service` cổng `8000` bind `127.0.0.1`), chỉ mở mạng LAN khi cấu hình tường minh biến `HOST` trong `.env`.
- **Thiết bị & trình duyệt:** Màn hình desktop (bố cục 3 cột: danh sách hội thoại, khung chat, thông tin hội thoại) và responsive cho màn hình nhỏ hơn / mobile web; kiểm thử thường dùng nhiều tab trình duyệt song song với các tài khoản khác nhau để kiểm chứng realtime và phân quyền.
- **Quy trình đánh giá:** Kiểm thử tự động (crypto, auth, bảo mật, AI evaluation) kết hợp trải nghiệm trực tiếp trên trình duyệt và đối chiếu bảng kiểm bảo mật cuối cùng.

## Capabilities and Constraints

- **Tính năng đã xác nhận:**
  - Đăng ký/đăng nhập (username + mật khẩu tối thiểu 8 ký tự, `bcrypt` cost 12), hồ sơ (tên hiển thị, upload avatar mã hóa), đăng xuất, đăng xuất mọi thiết bị, xóa tài khoản và toàn bộ dữ liệu.
  - Chat 1-1 và chat nhóm (tạo nhóm, thêm/xóa thành viên theo quyền admin, đổi tên nhóm), gửi văn bản/emoji/ảnh/file (whitelist phần mở rộng + MIME + magic bytes, ảnh <= 2 MB cho avatar, file <= 10 MB), trạng thái đã gửi/đã nhận/đã xem, typing indicator, badge tin chưa đọc, reaction, reply, thu hồi tin nhắn (xóa thật ciphertext và file, chỉ giữ dấu "đã thu hồi"), cuộn vô hạn tin cũ, tìm kiếm người dùng và tin nhắn (giải mã trong RAM trong phạm vi hội thoại có quyền), Optimistic UI (`clientMessageId`) và tự kết nối lại khi mất mạng.
  - Hội thoại cố định `"AI Assistant"` tạo sẵn khi đăng ký; trong nhóm chỉ kích hoạt bot khi nhắc `@ai`; streaming hiệu ứng phản hồi (`ai:chunk`, `ai:done`, `ai:error`), timeout 3000 ms không làm gián đoạn chat thường.
  - Chế độ sáng/tối (dark/light mode), skeleton loading, xử lý lỗi rõ ràng.
- **Ràng buộc bất biến (từ `AGENTS.md`):**
  - Toàn bộ giao diện và phản hồi bot bằng **tiếng Việt**.
  - Không dùng `dangerouslySetInnerHTML`, không CDN font/script ngoài, không analytics.
  - Không tuyên bố là E2EE (đây là server-side encryption at rest) và không tuyên bố xóa vật lý tuyệt đối trên SSD.
  - Câu trả lời của AI Assistant chỉ viết sau khi giao diện hoàn thiện (Giai đoạn 4) để khớp chính xác tên nút và tính năng thực tế; tuyệt đối không hướng dẫn chia sẻ mật khẩu hay token.
  - Phát triển theo 5 giai đoạn tuần tự, dừng chờ xác nhận sau mỗi giai đoạn.

## Brand Commitments

- **Tên sản phẩm:** Messener Fake.
- **Ngôn ngữ & giọng điệu:** 100% tiếng Việt; thân thiện, rõ ràng, tự nhiên, dễ hiểu (cả trên giao diện lẫn câu trả lời của AI Assistant).
- **Bản sắc nội bộ:** Không phụ thuộc tài nguyên thương hiệu hay font ngoài mạng; toàn bộ tài nguyên tự host.

## Evidence on Hand

- Quy đặc tả & quy tắc bất biến tại `AGENTS.md`.
- Giai đoạn 1 đã hoàn thành và kiểm thử (16/16 unit & integration tests đạt): monorepo `/client` + `/server`, SQLite schema 8 bảng + seed `ai-assistant`, CryptoService AES-256-GCM + HKDF-SHA256, Auth API xoay vòng refresh token cookie, giao diện đăng nhập/đăng ký cơ bản.
- Chưa có dữ liệu demo sản xuất, chứng thực khách hàng hay chỉ số người dùng thực tế — không tự bịa số liệu hay đánh giá giả.

## Product Principles

1. **Realtime mượt mà, phản hồi rõ ràng:** Mọi tương tác nhắn tin (gửi, nhận, đã xem, gõ phím, mất kết nối, AI đang trả lời) phải cho người dùng phản hồi tức thì và trạng thái minh bạch.
2. **Bảo mật là mặc định, không đánh đổi để làm nhanh:** Không lưu plaintext trong DB/ổ đĩa, không lưu access token ở browser storage, kiểm tra quyền trên mọi API và socket event.
3. **Trung thực về năng lực và giới hạn:** Cả ứng dụng, README và AI Assistant đều nói đúng những gì hệ thống thực sự có và làm được — không giả lập tính năng không tồn tại.
4. **Hoạt động độc lập hoàn toàn trên máy người dùng:** Không gọi dịch vụ bên ngoài, không tải tài nguyên từ CDN, tự vận hành ổn định trên laptop phổ thông bằng CPU.

## Accessibility & Inclusion

- Giao diện tiếng Việt chuẩn dấu Unicode (NFC), hiển thị rõ ràng ở cả hai chế độ sáng và tối.
- Thao tác đầy đủ bằng bàn phím (điều hướng hội thoại, gửi tin nhắn, đóng modal) và phản hồi lỗi truy cập được (`role="alert"`, nhãn form rõ ràng) cho môi trường desktop lẫn màn hình thu gọn.
