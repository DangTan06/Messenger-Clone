# Messener Fake — Ứng dụng Chat Realtime & Trợ lý AI ML Nội bộ (Local & Offline)

**Messener Fake** là ứng dụng nhắn tin thời gian thực giống Messenger với giao diện 3 cột hoàn toàn bằng tiếng Việt, tích hợp chatbot **AI Assistant** tự huấn luyện bằng Machine Learning (`scikit-learn`), hoạt động **100% local và offline** trên CPU mà không sử dụng bất kỳ LLM hay dịch vụ AI bên ngoài nào.

---

## 1. Kiến trúc Monorepo & Công nghệ cố định

| Thư mục | Công nghệ | Cổng mặc định |
|---|---|---|
| `/client` | React + TypeScript (strict) + Vite + TailwindCSS + Zustand + `socket.io-client` | `5173` |
| `/server` | Node.js + Express + TypeScript + Socket.IO + `better-sqlite3` + `bcrypt` + JWT + `multer` + `zod` + `helmet` + `express-rate-limit` + `cookie-parser` + `cors` | `3001` (bind `127.0.0.1`) |
| `/ai-service` | Python 3.12+ + FastAPI + `uvicorn` + `scikit-learn` + `joblib` + `pydantic` + `tzdata` | `8000` (bind `127.0.0.1`) |

---

## 2. Tính năng chính

- **Tài khoản & Phiên an toàn:** Đăng ký/đăng nhập (username + mật khẩu ≥ 8 ký tự, `bcrypt` cost 12), đổi tên hiển thị, đổi ảnh đại diện mã hóa, đăng xuất, đăng xuất mọi thiết bị, xóa tài khoản & toàn bộ dữ liệu.
- **Chat 1-1 & Chat nhóm realtime:** Tạo nhóm, đổi tên nhóm, thêm/xóa thành viên (phân quyền Admin), tự rời nhóm, trạng thái online/offline & lần hoạt động cuối, trạng thái `Đã gửi / Đã nhận / Đã xem`, typing indicator, badge tin chưa đọc.
- **Tương tác phong phú:** Gửi văn bản, emoji, hình ảnh (`png/jpg/webp/gif`), tệp đính kèm (`pdf/txt/zip/docx/xlsx`, tối đa 10 MB), reaction, reply trích dẫn, thu hồi tin nhắn xóa thật dữ liệu & tệp, cuộn vô hạn tin cũ, tìm kiếm người dùng & tìm kiếm tin nhắn (giải mã trong RAM trong phạm vi hội thoại có quyền), Optimistic UI (`clientMessageId`) chống gửi trùng và tự kết nối lại.
- **Trợ lý AI nội bộ (`AI Assistant`):**
  - Tự động tạo hội thoại riêng **AI Assistant** cho mỗi tài khoản mới; trong nhóm chỉ phản hồi khi nhắc `@ai` (không phân biệt hoa/thường).
  - Mô hình phân loại ý định (15 intents, 460 mẫu câu tiếng Việt có dấu & không dấu) huấn luyện bằng `scikit-learn` (`FeatureUnion(word 1-2 + char_wb 2-5 TF-IDF)` + `LogisticRegression` balanced), trả lời theo ngữ cảnh, điền `{time}/{date}` múi giờ `Asia/Ho_Chi_Minh`, hiệu ứng streaming `ai:chunk` / `ai:done` / `ai:error` không chặn luồng chat thường.

---

## 3. Hướng dẫn cài đặt & chạy Local

### Yêu cầu môi trường
- **Node.js** 20+ (khuyến nghị Node 22/24) và `npm`
- **Python** 3.12+ (hỗ trợ chạy trên laptop RAM 16 GB bằng CPU, không cần GPU)
- Không cần Internet sau khi cài đặt dependencies và huấn luyện xong model.

### Bước 1: Cài đặt phụ thuộc Node.js
```bash
npm --prefix server install
npm --prefix client install
```
*(Trên Windows PowerShell nếu chặn script `.ps1`, thay `npm` bằng `npm.cmd`.)*

### Bước 2: Cài đặt môi trường Python cho AI Service
```bash
python -m venv ai-service/.venv
```

- **Windows (PowerShell):**
  ```powershell
  ai-service\.venv\Scripts\python.exe -m pip install -r ai-service\requirements.txt
  ```
- **Linux / macOS:**
  ```bash
  ai-service/.venv/bin/python -m pip install -r ai-service/requirements.txt
  ```

### Bước 3: Sinh secret & khóa mã hóa an toàn
Chạy script sau để sinh ngẫu nhiên `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `AI_INTERNAL_TOKEN` (64 ký tự hex ≥ 32 ký tự) và `MESSAGE_ENCRYPTION_KEY` (Base64 của đúng 32 bytes ngẫu nhiên) bằng `crypto.randomBytes` rồi ghi vào `.env` (**không in secret ra màn hình**):
```bash
npm run generate-secrets
```
*(Xem [.env.example](.env.example) để biết danh sách đầy đủ biến cấu hình. Server sẽ từ chối khởi động nếu thiếu secret hoặc còn dùng giá trị mẫu.)*

### Bước 4: Huấn luyện và đánh giá Model AI
- **Windows:**
  ```powershell
  ai-service\.venv\Scripts\python.exe ai-service\train.py
  ai-service\.venv\Scripts\python.exe ai-service\evaluate.py
  ```
- **Linux / macOS:**
  ```bash
  ai-service/.venv/bin/python ai-service/train.py
  ai-service/.venv/bin/python ai-service/evaluate.py
  ```
Model được lưu tại `ai-service/models/intent_model.joblib`, báo cáo đánh giá & confusion matrix được xuất vào `ai-service/reports/`.

### Bước 5: Khởi chạy ứng dụng

**Chạy đồng thời cả 3 service từ thư mục gốc:**
```bash
npm run dev:all
```

Hoặc chạy từng service trong 3 terminal riêng:
1. **AI Service (cổng `8000`, chỉ bind `127.0.0.1`):**
   ```powershell
   cd ai-service
   .\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
   ```
2. **Backend Server (cổng `3001`, mặc định bind `127.0.0.1`):**
   ```bash
   npm run dev:server
   ```
3. **Frontend Client (cổng `5173`):**
   ```bash
   npm run dev:client
   ```

Mở trình duyệt tại **http://localhost:5173** để sử dụng.
*(Chỉ đặt `HOST=0.0.0.0` và cập nhật `CLIENT_ORIGIN` trong `.env` nếu bạn chủ động muốn mở ứng dụng ra mạng LAN nội bộ.)*

### Chạy kiểm thử tự động
```bash
# Bộ test bảo mật, crypto AES-256-GCM, auth, Socket.IO, upload, AI & xóa tài khoản
npm --prefix server test

# Kiểm thử độc lập FastAPI AI Service (/docs, X-Internal-Token, APP_ENV=production)
ai-service\.venv\Scripts\python.exe ai-service\test_service.py

# Kiểm tra biên dịch TypeScript strict & build client
npm --prefix client run build
```

---

## 4. Kiến trúc bảo mật & Giới hạn cần biết

### Cơ chế bảo mật đã triển khai
- **Xác thực & Phiên:** Access Token JWT (15 phút) **chỉ giữ trong RAM (Zustand)**, không lưu `localStorage`/`sessionStorage`. Refresh Token lưu trong cookie `HttpOnly`, `SameSite=Strict`, `Secure` (production), `path=/api/auth` (7 ngày), xoay vòng mỗi lần refresh; DB chỉ lưu `SHA-256` hash; phát hiện dùng lại token cũ → thu hồi toàn bộ phiên của người dùng. Khóa đăng nhập sai 5 lần / 15 phút theo cặp `(IP + username)`. Kiểm tra `Origin` chống CSRF cho `/refresh` và `/logout`.
- **Mã hóa lưu trữ phía máy chủ (Encryption at Rest — AES-256-GCM):**
  - Chỉ dùng module `node:crypto` chuẩn, tách riêng khóa mã hóa `MESSAGE_ENCRYPTION_KEY` khỏi JWT secret.
  - Dẫn xuất 2 khóa 32-byte độc lập cho `message` và `attachment` bằng `HKDF-SHA256`.
  - Mỗi bản mã dùng IV ngẫu nhiên 12 bytes, Auth Tag 16 bytes, và AAD ràng buộc chặt với metadata (`messageId`/`attachmentId`, `conversationId`, `senderId`/`uploaderId`, `encryptionVersion`).
  - SQLite (`messages`, `attachments`) và `server/uploads/` **chỉ lưu ciphertext**; tên file gốc và avatar đều được mã hóa; `uploads` không bao giờ được phục vụ dạng static.
  - Tìm kiếm tin nhắn chỉ giải mã trong RAM các hội thoại người dùng có quyền, không tạo chỉ mục plaintext và không ghi log từ khóa.
- **Bảo mật HTTP, Socket.IO & Upload:** `helmet` (CSP chặt không inline script, `nosniff`, `frameguard: deny`), CORS đúng `CLIENT_ORIGIN`, giới hạn body JSON 100 KB, rate limit toàn cục/auth/upload/socket, Socket.IO xác thực JWT ngay handshake + ngắt khi hết hạn + kiểm tra membership mọi sự kiện; upload kiểm tra **extension + MIME + magic bytes** trong RAM (`multer.memoryStorage()`), chặn tuyệt đối `svg/html/js/exe/bat/sh`.
- **Bảo mật AI Service:** Chỉ bind `127.0.0.1`, mọi request `/predict` và `/reload` yêu cầu `X-Internal-Token` (`hmac.compare_digest`), tắt `/docs` & `/openapi.json` khi `APP_ENV=production`, chỉ nạp `.joblib` từ `models/`, log low-confidence mặc định tắt (nếu bật chỉ ghi metadata, giới hạn 1 MB xoay vòng).

### Lưu ý trung thực về giới hạn hệ thống
1. **Encryption at Rest — KHÔNG phải E2EE:** Tin nhắn và tệp được mã hóa ở phía máy chủ khi lưu trữ (`encryption at rest`), không phải mã hóa đầu cuối (End-to-End Encryption). Máy chủ vẫn giải mã dữ liệu trong RAM sau khi kiểm tra quyền thành viên để gửi cho client hoặc tìm kiếm.
2. **Sao lưu và quản lý khóa (`MESSAGE_ENCRYPTION_KEY`):** Phiên bản đầu hỗ trợ một khóa đang hoạt động (`MESSAGE_ENCRYPTION_KEY_ID=v1`). **Hãy sao lưu riêng biệt** 3 thành phần: file SQLite (`server/data/messenger.db`), thư mục ciphertext (`server/uploads/`), và giá trị `MESSAGE_ENCRYPTION_KEY` trong `.env`. Nếu mất khóa, dữ liệu đã mã hóa sẽ không thể giải mã được. Không tự ý thay đổi `MESSAGE_ENCRYPTION_KEY` khi chưa có quy trình migration giải mã bằng khóa cũ và mã hóa lại bằng khóa mới.
3. **Giới hạn xóa vật lý trên ổ SSD:** Khi thu hồi tin nhắn hoặc xóa tài khoản, hệ thống xóa thật ciphertext/IV/tag, xóa tệp `.enc` trên đĩa, bật `PRAGMA secure_delete=ON` và thực hiện `PRAGMA wal_checkpoint(TRUNCATE)`. Tuy nhiên, do cơ chế wear-leveling của bộ điều khiển ổ cứng SSD, ứng dụng phần mềm không thể cam kết xóa vật lý tuyệt đối trên flash storage.
4. **Chưa tích hợp quét virus (Antivirus):** Upload tệp đã kiểm tra whitelist phần mở rộng, MIME, magic bytes và dung lượng, nhưng chưa tích hợp trình quét mã độc (như ClamAV) — không nên mở trực tiếp tệp từ nguồn không tin cậy ngoài phạm vi demo/nội bộ.
5. **Không có tính năng quên mật khẩu qua email/SMS:** Ứng dụng chạy hoàn toàn local/offline và băm mật khẩu một chiều bằng `bcrypt` cost 12 nên không thể gửi OTP hay xem lại mật khẩu cũ.
