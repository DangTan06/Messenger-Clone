# AGENTS.md — Quy tắc bất biến & Cách làm việc

Tài liệu này lưu toàn bộ các quy tắc bất biến và cách làm việc bắt buộc phải tuân thủ xuyên suốt dự án Messenger-like Realtime Chat + Local ML AI Assistant.

---

## 1. Quy tắc bất biến

### Stack cố định (không tự ý thêm hoặc đổi)
- `/client`: React + TypeScript (strict) + Vite + TailwindCSS + Zustand + `socket.io-client`
- `/server`: Node.js + Express + TypeScript + Socket.IO + `better-sqlite3` + `bcrypt` + JWT + `multer` + `zod` + `helmet` + `express-rate-limit` + `cookie-parser` + `cors`
- `/ai-service`: Python 3.12 + FastAPI + `scikit-learn` + `joblib` (dataset bằng JSON); `requirements.txt` chỉ gồm `fastapi`, `uvicorn`, `scikit-learn`, `joblib`, `pydantic`, `tzdata`
- Cổng mặc định: `client` `5173`, `server` `3001`, `ai-service` `8000`
- Toàn bộ giao diện và câu trả lời của bot dùng tiếng Việt

### Ràng buộc AI (tuyệt đối)
- KHÔNG dùng Ollama, OpenAI, Anthropic, Gemini hoặc bất kỳ dịch vụ AI bên ngoài.
- KHÔNG dùng LLM pretrained, pretrained embeddings, hay thư viện NLP có tải model sẵn (`underthesea`, `PhoBERT`, `spaCy` model, `sentence-transformers`, `gensim` pretrained...).
- Chỉ dùng `scikit-learn` tự train từ dataset của dự án; tiền xử lý tiếng Việt dùng thư viện chuẩn của Python (`unicodedata`, `re`).
- Bot chỉ là Intent Classification + Response Retrieval, không sinh văn bản tự do.
- Không làm RAG, function calling, nhiều model.
- Không train lại model sau mỗi tin nhắn; chỉ train bằng `python train.py`.
- Không tự ý thêm LLM để "cải thiện" câu trả lời.
- Dữ liệu hội thoại của người dùng không bao giờ được gửi ra ngoài máy.
- AI phải chạy được trên laptop RAM 16 GB bằng CPU; không bắt buộc GPU, không tải model khi chạy và không cần Internet sau khi cài dependencies/train xong.
- Bot chỉ hướng dẫn người dùng sử dụng chính ứng dụng; nội dung câu trả lời phải khớp với giao diện và tính năng thực tế của app (viết ở Giai đoạn 4 sau khi UI xong). Không hướng dẫn người dùng chia sẻ mật khẩu hay token.

### Quy ước kỹ thuật
- Event Socket.IO: `message:send`, `message:new`, `message:read`, `message:update`, `typing:start`, `typing:stop`, `presence:update`, `ai:chunk`, `ai:done`, `ai:error`.
- Node gọi AI bằng `POST {AI_SERVICE_URL}/predict`, timeout `3000 ms` (`AbortController`); AI lỗi hoặc quá hạn thì phát `ai:error` và chat bình thường vẫn hoạt động.
- Cấu hình qua `.env` (có `.env.example` chỉ chứa giá trị mẫu, không chứa secret thật).
- Validate mọi đầu vào bằng `zod` (server) và `pydantic` (AI service), không tin dữ liệu từ client.

### Quy tắc bảo mật (bắt buộc, không được bỏ qua để làm nhanh)
- Secret không bao giờ nằm trong code hay git. Server từ chối khởi động nếu thiếu `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `AI_INTERNAL_TOKEN` hoặc `MESSAGE_ENCRYPTION_KEY`, hoặc nếu secret còn là giá trị mẫu/không đạt định dạng. Ba secret JWT/AI tối thiểu 32 ký tự; `MESSAGE_ENCRYPTION_KEY` phải là Base64 hợp lệ giải mã thành đúng 32 bytes. Cung cấp script sinh secret ngẫu nhiên bằng `crypto.randomBytes`; không ghi secret ra log.
- Mật khẩu: `bcrypt` cost 12, tối thiểu 8 ký tự, không bao giờ trả về hay ghi log mật khẩu hoặc hash.
- Thông báo đăng nhập sai luôn chung chung (`"Sai tài khoản hoặc mật khẩu"`), không tiết lộ tài khoản có tồn tại hay không.
- Mọi truy vấn SQL dùng tham số (prepared statements), tuyệt đối không nối chuỗi.
- Mọi API và mọi event socket đều kiểm tra quyền: người dùng chỉ đọc, gửi, sửa, xóa, tải file trong hội thoại mà họ là thành viên; kiểm tra quyền sở hữu khi sửa hoặc thu hồi tin nhắn; chỉ admin nhóm mới thêm/xóa thành viên.
- Không ghi log nội dung tin nhắn, mật khẩu/hash, token, cookie, encryption key hoặc dữ liệu nhạy cảm.

### Mã hóa tin nhắn và file (bắt buộc — Encryption at Rest phía server)
- Dùng `crypto` có sẵn của Node.js với `AES-256-GCM`; không tự viết thuật toán mật mã và không thêm thư viện crypto khác.
- `MESSAGE_ENCRYPTION_KEY` (Base64 của khóa gốc ngẫu nhiên 32 bytes) và `MESSAGE_ENCRYPTION_KEY_ID` (mặc định `v1`). Không dùng JWT secret làm khóa mã hóa.
- Dẫn xuất hai khóa riêng biệt cho message và attachment bằng `HKDF-SHA256` với context/purpose khác nhau.
- Mỗi lần mã hóa dùng IV ngẫu nhiên mới 12 bytes và Authentication Tag 16 bytes; không bao giờ tái sử dụng IV với cùng khóa.
- Dùng AAD để ràng buộc bản mã với metadata:
  - Message: `messageId`, `conversationId`, `senderId`, `encryptionVersion`.
  - Attachment: `attachmentId`, `uploaderId`/`ownerId`, `conversationId` (nếu có), `encryptionVersion`.
  - Mã hóa và giải mã phải tạo AAD giống hệt nhau.
- Bảng `messages` chỉ lưu `content_ciphertext`, `content_iv`, `content_auth_tag`, `encryption_key_id`, `encryption_version`; tuyệt đối không lưu plaintext.
- Tên file gốc nếu lưu phải được mã hóa; file vật lý trong `server/uploads` chỉ chứa ciphertext; avatar cũng phải mã hóa và chỉ tải qua endpoint có xác thực. Không phục vụ `uploads` dạng static.
- Dùng `multer` `memoryStorage`, kiểm tra extension/MIME/magic bytes và giới hạn dung lượng (avatar 2 MB, file 10 MB) trước khi mã hóa; giải phóng buffer plaintext khi có thể.
- Tìm kiếm tin nhắn: không LIKE/FTS trên ciphertext và không tạo chỉ mục plaintext; chỉ lấy bản ghi trong hội thoại được phép, giải mã trong RAM rồi tìm kiếm có giới hạn, phân trang; không log từ khóa.
- Thu hồi/xóa: xóa thật ciphertext/IV/tag và file tương ứng, giữ dòng đánh dấu "đã thu hồi"; bật `PRAGMA secure_delete=ON` và checkpoint WAL phù hợp.
- Không gửi khóa hoặc ciphertext cho client; ghi rõ trong README đây là encryption at rest (không phải E2EE) và không đảm bảo xóa vật lý tuyệt đối trên SSD.

### Bảo mật chi tiết khác
- **Phiên đăng nhập**: Access token (JWT, 15 phút) chỉ lưu trong RAM (Zustand), KHÔNG lưu `localStorage`/`sessionStorage`. Refresh token lưu trong cookie `httpOnly`, `SameSite=Strict`, `Secure` khi production, path giới hạn ở endpoint refresh, sống 7 ngày; xoay vòng mỗi lần refresh; DB chỉ lưu SHA-256 hash; phát hiện tái sử dụng token cũ thì thu hồi toàn bộ phiên của user. Giới hạn đăng nhập sai: tối đa 5 lần / 15 phút theo cặp IP + username.
- **HTTP/API**: `helmet` (CSP chặt, không inline script, `nosniff`, `frameguard`), CORS chỉ cho `CLIENT_ORIGIN`, kiểm tra header `Origin` chống CSRF cho endpoint dùng cookie (`refresh`, `logout`), rate limit toàn cục & riêng cho auth/upload, giới hạn JSON body (100 KB), lỗi chung không lộ stack trace, server mặc định bind `127.0.0.1` (chỉ mở LAN khi đặt `HOST` trong `.env`).
- **Socket.IO**: Xác thực JWT ngay handshake, ngắt khi token hết hạn; kiểm tra membership mỗi lần join room và gửi event; validate payload bằng `zod`; giới hạn tin nhắn 2000 ký tự; rate limit tin nhắn/typing; giới hạn số kết nối mỗi user; `maxHttpBufferSize` nhỏ; CORS chỉ cho `CLIENT_ORIGIN`.
- **Upload file**: Whitelist `png/jpg/webp/gif`, `pdf`, `txt`, `zip`, `docx`, `xlsx`; cấm `svg`, `html`, `js`, `exe`, `bat`, `sh`. Kiểm tra extension + MIME + magic bytes; lưu tên file dạng UUID, chống path traversal; trả header `X-Content-Type-Options: nosniff` và `Content-Disposition: attachment` cho file không phải ảnh.
- **Chống XSS & Quyền riêng tư**: Cấm `dangerouslySetInnerHTML`; link chỉ nhận dạng `http`/`https` với `rel="noopener noreferrer"`; không analytics, không CDN ngoài.
- **AI Service**: `uvicorn` bind `127.0.0.1`; mọi request `/predict` và `/reload` yêu cầu `X-Internal-Token` khớp `AI_INTERNAL_TOKEN` (so sánh bằng `hmac.compare_digest`); tắt `/docs` và `/openapi.json` khi `APP_ENV=production`; chỉ nạp `.joblib` từ `models/`; `logs/low_confidence.jsonl` mặc định tắt hoặc chỉ ghi metadata (intent, confidence, thời gian, độ dài — tuyệt đối không ghi plaintext/user), giới hạn 1 MB và xoay vòng.

---

## 2. Cách làm việc

1. **Làm việc trực tiếp trong workspace**: Tự tạo/sửa file, chạy lệnh và kiểm thử thực tế; không chỉ giải thích. Trước khi sửa file, kiểm tra thư mục, cấu trúc dự án và Git status; không ghi đè hoặc xóa dữ liệu hiện có khi chưa kiểm tra.
2. **Tuân thủ tuyệt đối tiến độ theo giai đoạn** (dừng sau mỗi giai đoạn, chờ người dùng xác nhận / nhắn `"tiếp tục"`):
   - **Bước 0**: Trình bày kế hoạch (cấu trúc monorepo, schema SQLite, danh sách API REST & Socket.IO events, mô hình xác thực/phân quyền). Chờ xác nhận trước khi vào Giai đoạn 1.
   - **Giai đoạn 1**: Monorepo, `.gitignore`, `.env.example`, script sinh secret, kiểm tra JWT/AI/encryption key khi khởi động, server Express + SQLite, Crypto Service AES-256-GCM + test crypto cơ bản, xác thực (access token + refresh cookie xoay vòng), trang login/register.
     - Khi xong Giai đoạn 1, bắt buộc nhắc người dùng: `"Hãy cài Impeccable (npx impeccable install ở thư mục gốc) và chạy /impeccable init trước khi sang giai đoạn 2."`
   - **Giai đoạn 2**: Socket.IO có xác thực và kiểm tra quyền, chat 1-1 realtime, online/offline, lịch sử tin nhắn, giao diện chat chính. (Nếu có thể, dùng trình duyệt để mở 2 tab / 2 tài khoản thử chat realtime.)
   - **Giai đoạn 3**: Chat nhóm, đã xem, typing, upload file an toàn (mã hóa AES-256-GCM trước khi ghi đĩa), reaction, reply, thu hồi, tin chưa đọc; bổ sung test file encryption và kiểm tra quyền download. (Thử nghiệm realtime 2 tab nếu có thể.)
   - **Giai đoạn 4**: AI Service (kèm `X-Internal-Token`, bind localhost): dataset (`intents.json` viết câu trả lời khớp UI thực tế), `train.py`, `evaluate.py`, FastAPI. Kiểm tra độc lập bằng `/docs` trước, báo kết quả đánh giá cho người dùng, sau đó mới tích hợp với Node.js và giao diện.
   - **Giai đoạn 5**: Tìm kiếm (giải mã trong RAM, chỉ trong hội thoại có quyền), xóa tài khoản, hoàn thiện giao diện, xử lý lỗi, README. Cuối cùng tự rà soát bảo mật đầy đủ, lập bảng kết quả (`đạt` / `chưa đạt` / `bằng chứng` / `cách sửa`), kiểm thử IDOR, upload giả mạo, AI không token, sửa ciphertext/tag/AAD, kiểm tra SQLite & uploads không có plaintext, mất/khôi phục key, chạy `npm audit` & `pip-audit`, sửa mọi mục chưa đạt.
3. **Kiểm thử & không bỏ sót**: Ghim phiên bản bằng lockfile, chạy test thực tế (unit test, integration/security test, trình duyệt), báo cáo trung thực mọi lỗi hoặc giới hạn.
