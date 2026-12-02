---
title: "Lưu và truy vấn dữ liệu chuỗi thời gian: TimescaleDB và downsampling"
description: Khi nào cần database chuỗi thời gian và khi nào Postgres thường là đủ. Giải thích hypertable, nén, retention, continuous aggregate và downsampling trong TimescaleDB, những bẫy khi gộp dữ liệu, và cách đưa bảng lớn có sẵn sang TimescaleDB mà không downtime.
pubDate: 2026-12-02
tags: [backend, architecture]
draft: false
---

Trong bài [thu thập dữ liệu từ hàng nghìn thiết bị](/blog/thu-thap-du-lieu-thiet-bi-mqtt-go/), collector ghi khoảng 1.000 bản đo mỗi giây vào một "time-series database". Bài này nói tiếp phần đó: dữ liệu chuỗi thời gian là gì, vì sao bảng Postgres thông thường gặp khó với nó, TimescaleDB giải quyết thế nào, và quan trọng nhất: **chỗ nào thật sự cần loại database này**.

## Dữ liệu chuỗi thời gian là gì

Là dữ liệu mà mỗi dòng là **một phép đo tại một thời điểm**:

| time | device_id | temperature | humidity |
|---|---|---|---|
| 2026-12-02 08:00:00 | temp-0042 | 4.1 | 81 |
| 2026-12-02 08:00:05 | temp-0042 | 4.2 | 80 |
| 2026-12-02 08:00:05 | temp-0043 | 3.8 | 79 |

Nó có những đặc điểm khác hẳn dữ liệu nghiệp vụ như đơn hàng hay người dùng:

- **Chỉ thêm vào, gần như không sửa.** Nhiệt độ lúc 8 giờ đã đo thì không thay đổi. Một đơn hàng thì đổi trạng thái hàng chục lần.
- **Khối lượng rất lớn và tăng đều.** 5.000 thiết bị, 5 giây một lần là khoảng 86 triệu dòng mỗi ngày, hơn 2,5 tỷ dòng mỗi tháng.
- **Truy vấn luôn theo khoảng thời gian**: "nhiệt độ trung bình mỗi giờ của kho này trong 7 ngày qua", hiếm khi là "lấy dòng có id = 123".
- **Dữ liệu cũ mất dần giá trị chi tiết.** Hôm qua cần từng giây để điều tra sự cố; năm ngoái chỉ cần trung bình mỗi giờ để xem xu hướng.

## Vì sao một bảng Postgres thường gặp khó

Bảng `readings` bình thường với index trên `(device_id, time)` chạy tốt trong vài tuần đầu. Sau vài tháng, với vài tỷ dòng:

- **Index phình to hơn RAM.** Mỗi lần insert phải cập nhật index; index không còn nằm gọn trong bộ nhớ thì insert chậm dần.
- **Xóa dữ liệu cũ rất đắt.** `DELETE FROM readings WHERE time < now() - interval '30 days'` phải xóa hàng trăm triệu dòng, sinh rất nhiều WAL, để lại bảng đầy "dòng chết" chờ vacuum, và có thể làm chậm cả database trong nhiều giờ.
- **Truy vấn tổng hợp quét quá nhiều.** Dashboard "trung bình mỗi giờ trong 90 ngày" phải đọc lại hàng tỷ dòng mỗi lần mở.
- **Tốn dung lượng.** Mỗi dòng lặp lại `device_id`, và giá trị đo lưu dạng hàng (row) nén kém.

Mỗi vấn đề này có cách xử lý riêng trong Postgres thuần (partition theo thời gian, bảng tổng hợp tự viết, job xóa partition cũ). TimescaleDB gói những cách đó thành tính năng có sẵn.

## TimescaleDB: Postgres với thêm các tính năng cho chuỗi thời gian

TimescaleDB là một **extension của Postgres**, không phải một database riêng. Bạn vẫn dùng SQL, vẫn JOIN được với bảng `devices` hay `warehouses`, vẫn dùng driver, công cụ backup và kiến thức Postgres sẵn có. Đây là lý do chính để chọn nó khi hệ thống đã chạy Postgres.

### Hypertable: tự chia bảng theo thời gian

```sql
CREATE TABLE readings (
  time        timestamptz NOT NULL,
  device_id   text        NOT NULL,
  seq         bigint      NOT NULL,
  temperature double precision,
  humidity    double precision,
  UNIQUE (device_id, seq, time)   -- khử trùng bản tin gửi lại
);

SELECT create_hypertable('readings', by_range('time', INTERVAL '1 day'));
```

Với ứng dụng, `readings` vẫn là một bảng. Bên dưới, TimescaleDB tự chia nó thành nhiều bảng con gọi là **chunk**, mỗi chunk chứa một ngày dữ liệu.

```
readings (hypertable)
 ├─ chunk 2026-11-30   ← cũ, đã nén
 ├─ chunk 2026-12-01   ← cũ, đã nén
 └─ chunk 2026-12-02   ← đang ghi, index nhỏ, nằm gọn trong RAM
```

Lợi ích đến từ việc này:

- Ghi mới chỉ chạm vào chunk hôm nay, index nhỏ, insert luôn nhanh.
- Truy vấn "7 ngày qua" chỉ đọc 7 chunk, bỏ qua phần còn lại.
- Xóa dữ liệu cũ là **xóa nguyên chunk**, tương đương xóa một bảng: tức thì, không sinh hàng triệu dòng chết.

Chọn kích thước chunk sao cho chunk đang ghi cùng index của nó nằm gọn trong bộ nhớ. Một ngày là điểm bắt đầu hợp lý; dữ liệu rất lớn thì giảm xuống vài giờ.

### Nén: giảm dung lượng nhiều lần

Chunk cũ không còn được ghi thêm có thể được nén theo cột: các giá trị của cùng một thiết bị được xếp cạnh nhau, và dữ liệu đo thường thay đổi chậm nên nén rất tốt.

```sql
ALTER TABLE readings SET (
  timescaledb.compress,
  timescaledb.compress_segmentby = 'device_id',
  timescaledb.compress_orderby   = 'time DESC'
);
SELECT add_compression_policy('readings', INTERVAL '7 days');
```

Chunk cũ hơn 7 ngày được nén tự động. `segmentby = 'device_id'` nghĩa là gom dữ liệu theo thiết bị, nên câu hỏi "dữ liệu của thiết bị X" vẫn đọc nhanh trên chunk đã nén. Tỷ lệ nén thực tế phụ thuộc dữ liệu, cần đo trên dữ liệu của chính bạn. (Các bản TimescaleDB gần đây gọi tính năng này là "columnstore" với tên hàm mới, nhưng ý tưởng giống nhau.)

Đánh đổi: chunk đã nén khó sửa hơn. Cập nhật hay xóa từng dòng trong đó chậm hơn nhiều, và một số thay đổi schema bị hạn chế. Vì vậy chỉ nén dữ liệu đã "đóng", không còn bị sửa.

### Retention: tự xóa dữ liệu hết hạn

```sql
SELECT add_retention_policy('readings', INTERVAL '30 days');
```

Chunk cũ hơn 30 ngày bị xóa tự động, bằng cách xóa nguyên chunk như đã nói ở trên.

## Downsampling: giữ xu hướng, bỏ chi tiết

Đây là phần quan trọng nhất. Bạn không cần giữ dữ liệu từng 5 giây trong 3 năm, nhưng vẫn cần biết nhiệt độ kho lạnh năm ngoái thay đổi theo mùa ra sao. **Downsampling** là gộp dữ liệu chi tiết thành dữ liệu thưa hơn: từng giây thành từng phút, từng phút thành từng giờ.

Một chính sách lưu trữ điển hình:

```
Dữ liệu gốc (5 giây)    giữ 30 ngày    điều tra sự cố, xem chi tiết
       ↓ gộp
Mỗi giờ                 giữ 1 năm      dashboard, báo cáo tuần/tháng
       ↓ gộp
Mỗi ngày                giữ mãi        xu hướng dài hạn, so sánh theo năm
```

Dung lượng giảm hàng trăm lần, mà dashboard dài hạn còn nhanh hơn vì đọc ít dòng hơn.

### Continuous aggregate: bảng tổng hợp tự cập nhật

TimescaleDB làm việc này bằng **continuous aggregate**, một dạng materialized view tự làm mới phần dữ liệu mới:

```sql
CREATE MATERIALIZED VIEW readings_hourly
WITH (timescaledb.continuous) AS
SELECT time_bucket('1 hour', time) AS bucket,
       device_id,
       avg(temperature) AS avg_temp,
       min(temperature) AS min_temp,
       max(temperature) AS max_temp,
       sum(temperature) AS sum_temp,
       count(*)         AS samples
FROM readings
GROUP BY bucket, device_id
WITH NO DATA;

SELECT add_continuous_aggregate_policy('readings_hourly',
  start_offset      => INTERVAL '3 days',
  end_offset        => INTERVAL '1 hour',
  schedule_interval => INTERVAL '30 minutes');
```

Cứ 30 phút, TimescaleDB tính lại các giờ trong khoảng từ 3 ngày trước tới 1 giờ trước. Nó chỉ tính lại phần thay đổi, không quét lại toàn bộ lịch sử. Bảng mỗi ngày có thể xây tiếp trên bảng mỗi giờ (continuous aggregate lồng nhau), không cần đọc lại dữ liệu gốc.

### Những bẫy khi gộp dữ liệu

**Trung bình của trung bình là sai.** Giờ thứ nhất có 720 mẫu trung bình 4°C, giờ thứ hai thiết bị mất mạng chỉ có 10 mẫu trung bình 10°C. Trung bình hai giờ là gần 4,1°C, không phải 7°C. Vì vậy bảng tổng hợp lưu `sum` và `count`, rồi tầng trên tính `sum(sum_temp) / sum(samples)`, đừng lấy `avg(avg_temp)`.

**Không gộp được percentile.** p95 của mỗi giờ không ghép được thành p95 của cả ngày. Nếu cần percentile dài hạn, phải dùng cấu trúc dữ liệu xấp xỉ có thể gộp (TimescaleDB Toolkit có `percentile_agg`), hoặc chấp nhận chỉ có percentile trong khoảng còn dữ liệu gốc.

**Giữ min và max, không chỉ trung bình.** Kho lạnh trung bình 4°C mỗi giờ nhưng có 10 phút lên 12°C là hàng hỏng. Trung bình che mất điều đó; `max` thì không.

**Dữ liệu đến muộn.** Thiết bị mất mạng 2 ngày rồi gửi lại cả loạt. Nếu `start_offset` chỉ là 3 giờ, các giờ đó đã được tính xong và sẽ không được tính lại, bảng tổng hợp thiếu dữ liệu. Đặt `start_offset` bằng khoảng thời gian thiết bị có thể mất mạng lâu nhất mà vẫn gửi bù.

**Retention xóa dữ liệu gốc trước khi kịp gộp.** Nếu dữ liệu gốc bị xóa sau 30 ngày mà cửa sổ làm mới của bảng tổng hợp lại với tới khoảng đã bị xóa, lần làm mới đó có thể tính lại từ dữ liệu trống và làm mất phần tổng hợp. Quy tắc: **cửa sổ làm mới của bảng tổng hợp phải nằm gọn trong thời gian giữ dữ liệu gốc** (ở đây 3 ngày so với 30 ngày).

## Đưa bảng có sẵn sang TimescaleDB mà không downtime

Phần này nối với bài [database migration không downtime](/blog/database-migration-khong-downtime/). Trường hợp hay gặp: bảng `readings` thông thường đã có vài trăm triệu dòng, giờ muốn chuyển sang hypertable.

`create_hypertable` có tùy chọn `migrate_data => true` để chuyển bảng có dữ liệu. Nhưng nó **khóa bảng và sao chép toàn bộ dữ liệu** trong một lần. Với bảng lớn, đó là hàng giờ không ghi được, đúng thứ bài migration đã cảnh báo.

Cách an toàn là **expand-contract**, giống quy trình trong bài migration:

```
1. Expand    Tạo hypertable mới readings_v2 (rỗng), cạnh bảng cũ
2. Dual write Collector ghi vào cả hai bảng
3. Backfill  Copy dữ liệu cũ sang readings_v2 theo lô, từng ngày một,
             nghỉ giữa các lô để không làm nghẽn database
             (khóa duy nhất + ON CONFLICT DO NOTHING để chạy lại an toàn)
4. Kiểm tra  So số dòng và vài phép tổng hợp giữa hai bảng theo từng ngày
5. Chuyển đọc Dashboard và API đọc từ readings_v2
6. Contract  Ngừng ghi vào bảng cũ, giữ vài ngày phòng khi cần quay lại,
             rồi xóa
```

Thêm continuous aggregate vào bảng đã có nhiều dữ liệu cũng cần cẩn thận: tạo với `WITH NO DATA` như ví dụ trên để lệnh tạo xong ngay, rồi tính phần lịch sử bằng `refresh_continuous_aggregate` theo từng khoảng thời gian nhỏ, thay vì để nó tính toàn bộ lịch sử trong một lần.

## Ứng dụng hay dùng

- **IoT và thiết bị**: cảm biến nhiệt độ, độ ẩm, đồng hồ điện nước, máy móc trong nhà máy.
- **Theo dõi phương tiện**: vị trí GPS của xe giao hàng, tốc độ, nhiên liệu.
- **Giám sát hệ thống**: CPU, RAM, độ trễ, số request của server và ứng dụng.
- **Tài chính**: giá cổ phiếu, tỷ giá, giá crypto theo từng giây.
- **Năng lượng**: sản lượng điện mặt trời, mức tiêu thụ theo từng giờ.
- **Phân tích sản phẩm**: lượt xem, lượt bấm, sự kiện người dùng theo thời gian.

## Chỗ nào thật sự cần, chỗ nào không

**Cần** khi hội đủ phần lớn các dấu hiệu sau:

- Dữ liệu **chỉ thêm vào**, gắn với thời điểm, hầu như không sửa.
- Khối lượng lớn và **tăng liên tục**: hàng chục triệu dòng mỗi ngày trở lên.
- Truy vấn chủ yếu là **khoảng thời gian và tổng hợp** (trung bình, min, max theo giờ, theo ngày).
- Có nhu cầu **xóa dữ liệu cũ** định kỳ và **giữ bản tóm tắt** lâu dài.

**Không cần** trong những trường hợp này:

- **Dữ liệu nghiệp vụ**: đơn hàng, người dùng, tồn kho. Chúng bị sửa liên tục và truy vấn theo id; đó là việc của bảng Postgres thông thường.
- **Khối lượng nhỏ**: vài triệu dòng hay vài chục triệu dòng mỗi tháng. Bảng Postgres có index phù hợp (BRIN trên cột thời gian rất nhẹ cho dữ liệu chỉ thêm vào), cộng partition theo tháng nếu cần, là đủ. Thêm một extension là thêm một thứ phải nâng cấp và vận hành.
- **Metric hạ tầng**: CPU, RAM, request của server. Prometheus (và Grafana) đã làm tốt việc này, không cần tự lưu.
- **Log dạng văn bản**: cần tìm kiếm theo nội dung thì dùng Loki hoặc Elasticsearch, không phải database chuỗi thời gian.
- **Phân tích trên khối lượng cực lớn**, truy vấn ad-hoc trên hàng chục tỷ dòng: ClickHouse thường phù hợp hơn.

**Chọn TimescaleDB hay database chuỗi thời gian khác?** TimescaleDB đáng chọn nhất khi hệ thống **đã dùng Postgres** và cần JOIN dữ liệu đo với dữ liệu nghiệp vụ, ví dụ "nhiệt độ trung bình của các kho thuộc khách hàng X". InfluxDB hợp khi chỉ cần lưu metric mà không cần SQL hay JOIN. ClickHouse hợp khi bài toán thiên về phân tích trên khối lượng rất lớn.

Trước khi quyết định, kiểm tra nền tảng bạn dùng có hỗ trợ không: không phải dịch vụ Postgres được quản lý nào cũng cài được TimescaleDB, và một số tính năng như nén và continuous aggregate dùng giấy phép riêng của Timescale, không phải Apache. Điều này ảnh hưởng tới việc bạn có tự host hay dùng cloud nào được.
