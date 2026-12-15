---
title: "SQLite: database tưởng chỉ để chơi, nhưng bạn đang dùng nó hàng chục lần mỗi ngày"
description: "SQLite thường bị xem là database cho bài tập hay prototype. Thực tế nó có trong điện thoại, trình duyệt, ứng dụng nhắn tin, máy tính, ô tô, và giờ cả production của Rails 8. Bài viết giải thích SQLite khác Postgres ở đâu, vì sao nó có mặt ở khắp nơi, những chỗ backend developer dùng được nó, cấu hình cần bật, và giới hạn cần biết - kèm ví dụ Go."
pubDate: 2026-12-15
tags: [golang, ruby, backend, architecture]
draft: false
---

## Database mà ai cũng xem thường

Hỏi một backend developer về SQLite, câu trả lời thường là: "Cái đó để làm bài tập, chạy test, hoặc làm prototype. Lên production thì dùng Postgres."

Trong khi đó, hôm nay, trước khi mở laptop, bạn có lẽ đã dùng SQLite vài chục lần mà không biết:

- **Điện thoại.** Android có SQLite sẵn trong hệ điều hành, là cách mặc định để ứng dụng lưu dữ liệu. Danh bạ, tin nhắn, lịch sử cuộc gọi, rất nhiều ứng dụng bạn cài đều lưu trong các file SQLite. iOS cũng vậy: Core Data, framework lưu trữ phổ biến của Apple, mặc định chạy trên SQLite.
- **Ứng dụng nhắn tin.** Tin nhắn hiển thị ngay khi mở app, kể cả khi mất mạng, vì chúng được lưu sẵn trong một database trên máy. Với nhiều ứng dụng, đó là SQLite. Trên Mac, tin nhắn iMessage nằm trong một file SQLite tên `chat.db`.
- **Trình duyệt.** Chrome và Firefox lưu lịch sử duyệt web, bookmark, cookie trong các file SQLite trong thư mục profile. Bạn mở được chúng bằng công cụ dòng lệnh `sqlite3` và truy vấn lịch sử của chính mình bằng SQL.
- **Máy tính.** Rất nhiều ứng dụng desktop, từ trình quản lý ảnh tới trình đọc email, dùng SQLite để lưu dữ liệu và chỉ mục tìm kiếm.
- **Ngôn ngữ lập trình.** Python có module `sqlite3` trong thư viện chuẩn, không cần cài gì. PHP cũng có sẵn.

Trang chủ của SQLite cho rằng đây là database engine được triển khai nhiều nhất thế giới, với ước tính hơn một nghìn tỉ database đang được sử dụng. Con số đó khó kiểm chứng chính xác, nhưng chỉ cần đếm số điện thoại và trình duyệt đang chạy là thấy nó không quá xa.

Vậy vì sao một database "để chơi" lại ở khắp nơi?

## SQLite khác Postgres ở đâu

Khác biệt lớn nhất không nằm ở tính năng SQL, mà ở **kiến trúc**.

```
Postgres, MySQL                         SQLite

┌──────────┐   mạng / socket   ┌─────────────┐     ┌────────────────────────┐
│ Ứng dụng │ ────────────────► │ Server DB   │     │ Ứng dụng               │
└──────────┘                   │ (process    │     │  └─ thư viện SQLite    │
                               │  riêng)     │     │      đọc ghi trực tiếp │
                               └──────┬──────┘     └───────────┬────────────┘
                                      ▼                        ▼
                                 file dữ liệu            1 file: app.db
```

- **Không có server.** SQLite là một thư viện được nhúng thẳng vào ứng dụng. Mỗi câu truy vấn là một lời gọi hàm trong cùng process, không có mạng, không có kết nối, không có xác thực.
- **Một file duy nhất.** Toàn bộ database, gồm bảng, index, dữ liệu, nằm trong một file. Sao lưu là copy file. Gửi database cho người khác là gửi file.
- **Không cần cấu hình.** Không cài đặt, không tạo user, không mở port. Mở file là dùng.
- **Vẫn là database thật.** Transaction ACID đầy đủ, index, join, view, trigger, CTE, window function, JSON, full-text search.

Hai điểm khiến nó được tin dùng ở những nơi quan trọng:

- **Kiểm thử cực kỳ kỹ.** Dự án SQLite duy trì bộ test lớn hơn mã nguồn nhiều lần, đạt độ phủ nhánh 100% theo tiêu chuẩn kiểm thử dùng trong phần mềm hàng không. Đây là lý do nó được dùng trong cả những hệ thống nhúng mà lỗi phần mềm có hậu quả lớn.
- **Định dạng file ổn định.** Đội phát triển cam kết giữ tương thích định dạng file lâu dài. File SQLite tạo ra hôm nay vẫn đọc được sau nhiều năm. Thư viện Quốc hội Mỹ còn đưa SQLite vào danh sách định dạng khuyến nghị để lưu trữ dữ liệu lâu dài.

Nói cách khác, SQLite không cạnh tranh với Postgres. Nó cạnh tranh với **`fopen()`**: thay vì tự định nghĩa định dạng file JSON, CSV hay nhị phân để lưu dữ liệu ứng dụng, dùng một file SQLite và có sẵn transaction, truy vấn, index.

## Những chỗ backend developer dùng được SQLite

### 1. Bộ đệm offline cho thiết bị và gateway

Trong bài [Thu thập dữ liệu từ hàng nghìn thiết bị qua MQTT](/blog/thu-thap-du-lieu-thiet-bi-mqtt-go/), gateway đặt tại nhà máy gom dữ liệu từ cảm biến rồi gửi lên server. Mạng nhà máy chập chờn, có lúc mất kết nối vài giờ.

Nếu giữ dữ liệu trong RAM thì gateway khởi động lại là mất. Ghi ra file JSON thì phải tự xử lý ghi dở dang, file hỏng, đọc lại từ đâu. SQLite giải quyết gọn:

- Dữ liệu cảm biến ghi vào bảng `outbox` trong file SQLite trên gateway, trong transaction.
- Có mạng thì đọc theo lô, gửi lên server, gửi thành công thì xóa.
- Mất điện giữa chừng, file vẫn nhất quán. Khởi động lại thì gửi tiếp từ chỗ dở.

Đây chính là [transactional outbox](/blog/outbox-pattern-golang/), chỉ khác là chạy trên một thiết bị nhỏ, không cần server database nào.

### 2. Công cụ dòng lệnh và ứng dụng desktop

Một CLI nội bộ cần nhớ cấu hình, cache kết quả gọi API, lịch sử thao tác. Một file SQLite trong `~/.config/tên-tool/` tốt hơn hẳn một đống file JSON: truy vấn được, cập nhật từng phần được, không lo hai lệnh chạy cùng lúc ghi đè lên nhau.

### 3. Test và môi trường local

Đây là cách dùng phổ biến nhất, nhưng có một cái bẫy: **SQLite và Postgres khác nhau đủ nhiều để test xanh trên SQLite mà vẫn lỗi trên Postgres.** Kiểu dữ liệu, cách xử lý ngày giờ, so sánh chuỗi, cú pháp `ON CONFLICT`, các hàm JSON đều có khác biệt. Nếu production dùng Postgres, test tích hợp nên chạy trên Postgres thật, ví dụ bằng container. SQLite phù hợp cho test của những thành phần mà production cũng dùng SQLite.

### 4. Phân tích dữ liệu nhanh

Nhận được file CSV vài trăm nghìn dòng từ đội kinh doanh, cần trả lời "doanh thu theo tỉnh tháng này". Thay vì viết script, import vào SQLite và viết SQL:

```bash
sqlite3 sales.db
```

```sql
.mode csv
.import orders.csv orders
SELECT province, SUM(total) FROM orders GROUP BY province ORDER BY 2 DESC;
```

### 5. Production cho ứng dụng vừa và nhỏ

Đây là thay đổi đáng chú ý nhất vài năm gần đây. Rails 8 đưa SQLite trở thành lựa chọn dùng được cho production, kèm bộ Solid Queue, Solid Cache và Solid Cable chạy trên database thay vì cần thêm Redis. Ý tưởng là một ứng dụng với vài nghìn người dùng không cần một cụm Postgres, một Redis, một hàng đợi riêng. Một máy chủ, một file SQLite, sao lưu liên tục ra object storage là đủ.

Hệ sinh thái xung quanh cũng phát triển: Litestream sao lưu liên tục file SQLite lên S3, libSQL và Turso mở rộng SQLite cho mô hình nhiều bản sao, Cloudflare D1 chạy SQLite ở edge.

## Dùng SQLite trong Go

Có hai driver phổ biến:

- `github.com/mattn/go-sqlite3`: bọc thư viện C gốc, cần cgo. Nhanh, ổn định lâu năm, nhưng build chéo nền tảng phức tạp hơn.
- `modernc.org/sqlite`: chuyển mã SQLite sang Go thuần, không cần cgo. Build ra một binary tĩnh dễ dàng, hợp với CLI và gateway.

Phần quan trọng hơn chọn driver là **cấu hình khi mở database**. Giá trị mặc định của SQLite ưu tiên tương thích với phiên bản cũ, không phải ưu tiên hiệu năng hay an toàn cho ứng dụng nhiều goroutine:

```go
import (
    "database/sql"
    _ "modernc.org/sqlite"
)

func openDB(path string) (*sql.DB, error) {
    db, err := sql.Open("sqlite", path)
    if err != nil {
        return nil, err
    }
    pragmas := []string{
        "PRAGMA journal_mode = WAL",   // đọc không chặn ghi, ghi không chặn đọc
        "PRAGMA synchronous = NORMAL", // an toàn với WAL, nhanh hơn FULL nhiều
        "PRAGMA busy_timeout = 5000",  // chờ tối đa 5s khi DB đang bị khóa, thay vì lỗi ngay
        "PRAGMA foreign_keys = ON",    // mặc định TẮT, phải bật cho từng kết nối
    }
    for _, p := range pragmas {
        if _, err := db.Exec(p); err != nil {
            return nil, err
        }
    }
    return db, nil
}
```

Vì sao từng dòng:

- **`journal_mode = WAL`**: chế độ mặc định khóa cả database khi ghi, mọi truy vấn đọc phải chờ. Chế độ WAL cho phép nhiều goroutine đọc trong khi một goroutine đang ghi. Đây là thay đổi quan trọng nhất.
- **`busy_timeout`**: không có dòng này, hai goroutine cùng ghi thì một bên nhận lỗi `database is locked` ngay lập tức.
- **`foreign_keys = ON`**: rất nhiều người tưởng khóa ngoại đã hoạt động vì đã khai báo trong `CREATE TABLE`. Thực tế SQLite **không kiểm tra** khóa ngoại nếu chưa bật dòng này.

Một lưu ý với `database/sql`: các PRAGMA như `foreign_keys` và `busy_timeout` áp dụng **theo từng kết nối**, còn `database/sql` tự mở thêm kết nối khi cần. Chạy `db.Exec` một lần như trên chỉ áp cho một kết nối. Cách chắc chắn là truyền PRAGMA qua chuỗi kết nối theo cú pháp của driver đang dùng, để mọi kết nối mới đều được cấu hình. Cú pháp này khác nhau giữa hai driver, nên đọc tài liệu của driver.

## Giới hạn cần biết trước khi dùng

**Chỉ một tiến trình ghi tại một thời điểm.** Đây là giới hạn quan trọng nhất. Nhiều luồng đọc song song thoải mái, nhưng các lệnh ghi được xếp hàng. Với transaction ngắn, SQLite vẫn xử lý được rất nhiều lượt ghi mỗi giây. Nhưng ứng dụng có nhiều lượt ghi đồng thời liên tục, hoặc có transaction ghi kéo dài, sẽ bị nghẽn. Mẹo hay dùng: một kết nối riêng cho ghi, giới hạn `SetMaxOpenConns(1)`, và một pool riêng cho đọc.

**Một máy, một file.** SQLite không có replication sẵn như Postgres. Nhiều server ứng dụng không chia sẻ được một file SQLite. Và **không đặt file SQLite trên ổ mạng** như NFS: cơ chế khóa file trên ổ mạng thường không đáng tin, dẫn tới hỏng dữ liệu.

**Kiểu dữ liệu lỏng.** Mặc định, cột khai báo `INTEGER` vẫn nhận được chuỗi `'abc'` mà không báo lỗi. Từ phiên bản 3.37, có thể tạo bảng với từ khóa `STRICT` để SQLite kiểm tra kiểu nghiêm ngặt như các database khác.

```sql
CREATE TABLE readings (
    device_id TEXT NOT NULL,
    value     REAL NOT NULL,
    ts        INTEGER NOT NULL
) STRICT;
```

**Thay đổi schema hạn chế.** `ALTER TABLE` của SQLite hỗ trợ ít thao tác hơn Postgres. Một số thay đổi, như đổi kiểu cột, phải tạo bảng mới, copy dữ liệu, rồi đổi tên.

## Khi nào chọn SQLite, khi nào không

| Tình huống | SQLite | Postgres, MySQL |
|---|---|---|
| Dữ liệu trên thiết bị, ứng dụng mobile, desktop | ✓ | |
| Bộ đệm offline trên gateway, thiết bị IoT | ✓ | |
| CLI, công cụ nội bộ cần lưu trạng thái | ✓ | |
| Phân tích nhanh file CSV, dữ liệu một lần | ✓ | |
| Ứng dụng web nhỏ, một server, ít ghi đồng thời | ✓ | ✓ |
| Nhiều server ứng dụng cùng ghi vào một database | | ✓ |
| Ghi đồng thời cao, transaction ghi dài | | ✓ |
| Cần replication, failover tự động, phân quyền user ở tầng database | | ✓ |

Câu hỏi để quyết định không phải là "SQLite có đủ mạnh không", mà là **"dữ liệu này có cần được nhiều máy cùng truy cập qua mạng không"**. Nếu không, SQLite thường là lựa chọn đơn giản hơn, ít thứ phải vận hành hơn, và đáng tin hơn những gì người ta nghĩ.
