---
title: "UUIDv7 hay UUIDv4: khi nào dùng loại nào, vì sao, và đánh đổi gì"
description: "UUIDv4 ngẫu nhiên hoàn toàn, UUIDv7 bắt đầu bằng timestamp nên tăng dần theo thời gian. Khác biệt nhỏ đó quyết định index database phình to hay gọn, insert nhanh hay chậm, và ID có làm lộ thông tin hay không. Bài viết giải thích cấu trúc hai loại, vì sao chúng ảnh hưởng tới B-tree, các đánh đổi, và lựa chọn cho từng bài toán thực tế - kèm code Go và Ruby."
pubDate: 2026-12-09
tags: [golang, ruby, backend, architecture]
draft: false
---

## Vì sao lại phải chọn

Bảng `orders` của một hệ thống ecommerce dùng UUIDv4 làm khóa chính từ ngày đầu. Lý do rất hợp lý: ID sinh được ở bất kỳ đâu, không cần hỏi database, không lộ số lượng đơn như ID tự tăng (`/orders/1024` cho đối thủ biết bạn mới có hơn một nghìn đơn).

Vài năm sau, bảng có vài trăm triệu dòng, và đội bắt đầu thấy những triệu chứng khó giải thích:

- Insert chậm dần dù số đơn mỗi giây không tăng nhiều.
- Index khóa chính to hơn hẳn so với tính toán, và cache hit ratio của database giảm.
- WAL (log ghi của Postgres) sinh ra nhiều hơn mức hợp lý, replica bị trễ vào giờ cao điểm.

Nguyên nhân không nằm ở số lượng đơn, mà ở **tính ngẫu nhiên của UUIDv4**. UUIDv7 ra đời để giải quyết đúng vấn đề này, nhưng nó cũng mang theo những đánh đổi riêng.

## Cấu trúc hai loại

Cả hai đều dài 128 bit, cùng định dạng chuỗi `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`, cùng kiểu `uuid` trong database. Khác nhau ở cách điền 128 bit đó.

**UUIDv4**: 122 bit ngẫu nhiên, 6 bit còn lại đánh dấu version và variant.

```
f47ac10b-58cc-4372-a567-0e02b2c3d479
└──────────── gần như toàn bộ là ngẫu nhiên ───────────┘
```

**UUIDv7** (chuẩn hóa trong RFC 9562, năm 2024): 48 bit đầu là **Unix timestamp tính bằng mili giây**, phần còn lại chủ yếu là ngẫu nhiên.

```
019388a4-7c3e-7a1b-9f2d-3c4e5a6b7c8d
└──────────┘
 48 bit timestamp (ms)    phần còn lại: version, variant, ~74 bit ngẫu nhiên
```

Hệ quả: **UUIDv7 sinh sau thì lớn hơn UUIDv7 sinh trước** (trong phạm vi độ chính xác mili giây). Sắp xếp theo ID gần như là sắp xếp theo thời gian tạo. UUIDv4 thì không có thứ tự nào.

## Vì sao thứ tự lại quan trọng: B-tree

Index khóa chính trong Postgres hay MySQL là một **B-tree**: dữ liệu được sắp theo khóa và chia thành các trang (page) 8KB hoặc 16KB.

**Insert UUIDv4** giống như chèn từng tờ giấy vào một chồng hồ sơ đã sắp theo bảng chữ cái, mỗi tờ một chữ cái ngẫu nhiên:

```
Trang index:  [a..c] [d..f] [g..i] [j..l] [m..o] [p..r] [s..u] [v..z]
Insert v4:       ↑             ↑      ↑                    ↑
              rải rác khắp nơi
```

- Mỗi insert rơi vào một trang ngẫu nhiên. Với bảng lớn, trang đó thường **không có trong bộ nhớ**, phải đọc từ đĩa.
- Trang đầy thì bị **tách đôi** (page split), mỗi nửa chỉ đầy khoảng một nửa. Index phình to với nhiều khoảng trống.
- Trong Postgres, lần đầu một trang bị sửa sau mỗi checkpoint, **cả trang được ghi vào WAL**. Insert rải rác thì gần như insert nào cũng chạm một trang "lần đầu", nên WAL lớn lên nhiều.

**Insert UUIDv7** giống như ghi thêm vào cuối một cuốn sổ:

```
Trang index:  [cũ] [cũ] [cũ] [cũ] [cũ] [cũ] [cũ] [mới nhất]
Insert v7:                                          ↑ ↑ ↑ ↑
                                         luôn rơi vào cuối
```

- Insert luôn rơi vào vài trang cuối, những trang này **luôn nằm sẵn trong bộ nhớ**.
- Trang được lấp đầy rồi mới sang trang mới, index gọn.
- WAL nhỏ hơn vì cùng một trang được sửa nhiều lần giữa hai checkpoint.

Đây cũng là cách ID tự tăng (`bigserial`) hoạt động. UUIDv7 lấy được ưu điểm về index của ID tự tăng, mà vẫn giữ được khả năng sinh ID ở bất kỳ đâu của UUID.

**MySQL InnoDB bị ảnh hưởng nặng hơn Postgres.** InnoDB lưu **cả dòng dữ liệu** theo thứ tự khóa chính (clustered index), nên UUIDv4 làm phân mảnh cả bảng, không chỉ index. Postgres lưu dữ liệu tách khỏi index (heap), nên chỉ index bị ảnh hưởng. Nhưng mọi index phụ có chứa khóa chính, hay các bảng khác có foreign key trỏ tới nó, vẫn chịu cùng vấn đề.

Mức chênh lệch cụ thể phụ thuộc vào kích thước bảng so với RAM. Bảng vài trăm nghìn dòng nằm gọn trong bộ nhớ thì gần như không thấy khác biệt. Bảng lớn hơn nhiều so với bộ nhớ thì khác biệt rất rõ. Nên đo trên dữ liệu của chính bạn thay vì tin một con số benchmark chung.

## Đánh đổi của UUIDv7

### Lộ thời điểm tạo

Ai có ID là biết bản ghi được tạo lúc nào, chính xác tới mili giây. Đọc ra chỉ mất một dòng code:

```go
id, _ := uuid.Parse("019388a4-7c3e-7a1b-9f2d-3c4e5a6b7c8d")
ms := int64(binary.BigEndian.Uint64(append([]byte{0, 0}, id[:6]...)))
createdAt := time.UnixMilli(ms) // thời điểm tạo
```

Với đơn hàng, chuyện này thường không sao. Nhưng có những trường hợp đây là rò rỉ thông tin thật:

- **ID người dùng công khai**: lộ ngày đăng ký của từng tài khoản.
- **ID tài liệu, hồ sơ y tế, hồ sơ pháp lý**: thời điểm tạo có thể là thông tin nhạy cảm.
- **Đối thủ thu thập ID từ URL công khai** theo thời gian: ước lượng được tốc độ tăng trưởng, giờ cao điểm.

### Dễ đoán hơn, nhưng vẫn không đoán được

UUIDv7 có khoảng 74 bit ngẫu nhiên, ít hơn 122 bit của UUIDv4. Biết thời điểm tạo, không gian cần đoán nhỏ đi, nhưng 74 bit vẫn là con số không thể dò hết. Vấn đề thật không nằm ở đây, mà ở chỗ: **không UUID nào nên được dùng làm bí mật**. Link đặt lại mật khẩu, token mời, API key phải dùng chuỗi ngẫu nhiên từ nguồn ngẫu nhiên an toàn, đủ dài, và có thời hạn. Không dùng UUIDv4, càng không dùng UUIDv7.

### Hot spot trên database phân tán

Trên Postgres hay MySQL một node, "mọi insert rơi vào trang cuối" là ưu điểm. Trên database phân tán theo khoảng khóa như CockroachDB, YugabyteDB hay Spanner, đó lại là nhược điểm: mọi insert rơi vào **cùng một khoảng khóa**, tức cùng một node. Một node bị quá tải trong khi các node khác rảnh. Tài liệu của các hệ này đều khuyên tránh khóa chính tăng dần, và UUIDv4 phân tán tải đều tự nhiên.

### Thứ tự không tuyệt đối

- **Trong cùng một mili giây**, thứ tự giữa các ID phụ thuộc thư viện. RFC cho phép dùng một phần bit làm bộ đếm để giữ thứ tự trong một process, nhưng không thư viện nào bắt buộc phải làm vậy.
- **Giữa nhiều server**, đồng hồ lệch nhau vài mili giây là chuyện bình thường. ID từ server A có thể nhỏ hơn ID từ server B dù được tạo sau.

Nên **không dùng thứ tự UUIDv7 cho logic cần thứ tự chính xác**, ví dụ thứ tự xử lý giao dịch. Với những việc đó, dùng sequence của database hoặc một cột thời gian riêng có ràng buộc rõ ràng.

## Sinh ID trong Go và Ruby

Go, với thư viện `github.com/google/uuid` (có `NewV7` từ bản 1.6.0):

```go
import "github.com/google/uuid"

idV4 := uuid.New()             // UUIDv4
idV7, err := uuid.NewV7()      // UUIDv7
```

Ruby, từ bản 3.3:

```ruby
SecureRandom.uuid      # UUIDv4
SecureRandom.uuid_v7   # UUIDv7
```

Postgres từ bản 18 có hàm `uuidv7()` dùng trực tiếp làm giá trị mặc định:

```sql
CREATE TABLE orders (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    ...
);
```

Với Postgres cũ hơn, sinh ID ở tầng ứng dụng. Sinh ở ứng dụng còn có lợi: biết ID trước khi insert, dùng được ngay cho outbox, log và idempotency key.

## Các bài toán và lựa chọn

### Bảng ghi nhiều, đọc theo thời gian: UUIDv7

**Ví dụ:** `orders`, `payments`, `events`, `audit_logs`, `outbox`.

Bảng tăng liên tục, phần lớn truy vấn đọc dữ liệu gần đây ("đơn trong 7 ngày qua"). UUIDv7 giữ index gọn, insert vào trang nóng. Truy vấn theo khoảng thời gian cũng hưởng lợi vì dữ liệu gần đây nằm cạnh nhau trong index.

Với bảng `outbox` trong [pattern transactional outbox](/blog/outbox-pattern-golang/), UUIDv7 còn giúp worker đọc sự kiện gần đúng theo thứ tự tạo bằng `ORDER BY id`. Đây là "gần đúng", đủ cho việc xếp hàng xử lý, nhưng không đủ cho logic cần thứ tự tuyệt đối như đã nói ở trên.

### ID công khai mà thời điểm tạo là thông tin nhạy cảm: UUIDv4

**Ví dụ:** ID người dùng xuất hiện trong URL profile, ID hồ sơ khách hàng, ID tài liệu nội bộ có link chia sẻ.

Một lựa chọn thường gặp là **dùng hai ID**: khóa chính nội bộ là UUIDv7 (hoặc `bigint`) để database chạy nhanh, và một cột `public_id` là UUIDv4 để xuất hiện ngoài URL và API. Bên ngoài không biết gì về thời điểm tạo, bên trong vẫn có index gọn.

```sql
CREATE TABLE customers (
    id        uuid PRIMARY KEY,            -- UUIDv7, chỉ dùng nội bộ và foreign key
    public_id uuid NOT NULL UNIQUE,        -- UUIDv4, dùng trong URL và API
    ...
);
```

Đánh đổi: thêm một index unique, thêm một bước tra cứu ở API. Với bảng khách hàng, thường ít ghi hơn nhiều so với bảng đơn hàng, chi phí này nhỏ.

### Database phân tán theo khoảng khóa: UUIDv4

**Ví dụ:** dịch vụ chạy trên CockroachDB hoặc Spanner, nhận hàng chục nghìn insert mỗi giây.

Ở đây UUIDv4 là lựa chọn đúng vì nó phân tán insert đều trên các node. Nếu vẫn muốn khóa có thứ tự cho truy vấn theo thời gian, các hệ này có cơ chế riêng (index hash-sharded trong CockroachDB, chẳng hạn), cần đọc tài liệu của hệ cụ thể.

### Token, link bí mật: không dùng UUID

**Ví dụ:** link đặt lại mật khẩu, link mời vào workspace, API key.

Dùng chuỗi ngẫu nhiên từ `crypto/rand` (Go) hoặc `SecureRandom.urlsafe_base64(32)` (Ruby), lưu **bản băm** trong database, có thời hạn và chỉ dùng một lần. UUID không được thiết kế cho mục đích này.

### Idempotency key từ client: loại nào cũng được

**Ví dụ:** client gửi `Idempotency-Key` khi tạo thanh toán để retry an toàn.

Key chỉ cần duy nhất. Client sinh v4 hay v7 đều ổn. Nếu bảng lưu idempotency key lớn và chỉ giữ dữ liệu gần đây, UUIDv7 giúp việc xóa key cũ theo khoảng ID hiệu quả hơn, nhưng không đáng để bắt client phải đổi.

### Bảng đang dùng UUIDv4: không cần migrate dữ liệu cũ

**Ví dụ:** bảng `orders` ở đầu bài, vài trăm triệu dòng UUIDv4.

Không cần viết lại ID cũ. Việc đó phải sửa mọi foreign key, mọi URL đã gửi cho khách, mọi log. Chỉ cần **đổi cách sinh ID cho dòng mới** sang UUIDv7. Cả hai đều là kiểu `uuid`, cùng tồn tại được trong một cột.

Dòng mới bắt đầu dồn vào cuối index. Phần index cũ vẫn phân mảnh, nhưng không còn bị chèn thêm. Theo thời gian, phần lớn insert và truy vấn chạm vào vùng UUIDv7. Nếu muốn thu gọn phần cũ, có thể `REINDEX CONCURRENTLY` vào giờ thấp điểm.

Một lưu ý: code nào đang giả định ID không có thứ tự, ví dụ dùng `ORDER BY id` để lấy mẫu ngẫu nhiên, sẽ đổi hành vi. Tìm và sửa trước khi chuyển.

## Còn ID tự tăng thì sao

`bigint` tự tăng vẫn là lựa chọn tốt nhất về hiệu năng: 8 byte thay vì 16, index nhỏ hơn, so sánh nhanh hơn. Nó hợp khi ID **chỉ dùng nội bộ** và mọi bản ghi đều được tạo qua một database.

UUID, v4 hay v7, đáng giá khi cần một trong những điều sau:

- Sinh ID trước khi chạm vào database: ở client, ở service khác, khi xử lý offline.
- Gộp dữ liệu từ nhiều database hoặc nhiều region mà không lo trùng.
- Không để lộ số lượng bản ghi qua ID.

## Bảng chọn nhanh

| Bài toán | Lựa chọn | Lý do chính |
|---|---|---|
| Bảng ghi nhiều trên Postgres, MySQL | UUIDv7 | Index gọn, insert vào trang nóng, WAL nhỏ |
| Event, log, outbox | UUIDv7 | Sắp gần đúng theo thời gian tạo |
| ID công khai, thời điểm tạo nhạy cảm | UUIDv4, hoặc v7 nội bộ + v4 công khai | Không lộ thời điểm tạo |
| CockroachDB, Spanner, YugabyteDB | UUIDv4 | Tránh dồn insert vào một node |
| Token, link bí mật, API key | Chuỗi ngẫu nhiên riêng | UUID không phải bí mật |
| Idempotency key | Loại nào cũng được | Chỉ cần duy nhất |
| ID nội bộ, một database | `bigint` tự tăng | Nhỏ và nhanh nhất |
| Bảng v4 sẵn có | Đổi sang v7 cho dòng mới | Không cần migrate dữ liệu cũ |
