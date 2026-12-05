---
title: "Tình huống: web bán hàng Go có 1 container API và 1 container worker, traffic tăng đột biến thì scale thế nào?"
description: Một web bán hàng viết bằng Go chạy 1 container API và 1 container worker, traffic và số job tăng mạnh trong đợt sale. Bài viết đi qua cách tìm nút thắt trước khi scale, scale API và worker theo hai tín hiệu khác nhau, tách hàng đợi theo độ ưu tiên, tính tổng kết nối database, bảo vệ hệ thống khi vượt sức, kèm cấu hình minh họa và những sai lầm hay gặp.
pubDate: 2026-12-05
tags: [golang, backend, architecture]
draft: true
---

## Tình huống

Một web bán hàng viết bằng Go, deploy theo kiểu trong bài [CI/CD cho Go service không dùng Kubernetes](/blog/cicd-go-service-github-actions-vm/): một VM, Docker, Caddy phía trước. Có hai container:

- **api**: phục vụ web và app: xem sản phẩm, giỏ hàng, đặt hàng.
- **worker**: xử lý job nền bằng một hàng đợi trên Redis (Asynq, xem bài [background job trong Go](/blog/golang-background-job/)): trừ kho, gửi email xác nhận, đẩy đơn sang hãng vận chuyển, đồng bộ với kế toán.

Cùng máy hoặc máy bên cạnh là Postgres và Redis.

Ngày thường mọi thứ ổn. Rồi công ty chạy một đợt sale lớn: traffic tăng gấp 10, số đơn mỗi phút tăng gấp 15, và mỗi đơn sinh ra 4–5 job. Sau 20 phút:

- Trang sản phẩm mất 3–4 giây mới tải xong, đôi khi lỗi 502.
- Hàng đợi job dồn lên 40.000 job. Khách đặt hàng xong nửa tiếng mới nhận email.
- Có đơn đã thanh toán nhưng chưa được trừ kho, nên một số sản phẩm bị bán quá số lượng.

Phản xạ đầu tiên là "tăng số container lên". Nhưng tăng cái gì, bao nhiêu, và có làm tình hình tệ hơn không, phụ thuộc vào việc **đang nghẽn ở đâu**.

## Bước 0: tìm nút thắt trước khi scale

Scale sai chỗ không chỉ vô ích mà còn có hại. Nếu database đang là nút thắt, thêm container API nghĩa là thêm kết nối và thêm truy vấn đổ vào đúng chỗ đang nghẽn.

Những con số cần xem, theo thứ tự:

| Nhìn vào | Dấu hiệu | Nghĩa là |
|---|---|---|
| CPU của container api | gần 100% số CPU được cấp | API thiếu CPU, thêm bản sao API có ích |
| Độ trễ p99 của API, tách theo endpoint | chậm đều mọi endpoint, hay chỉ endpoint đụng DB | chậm đều: thiếu CPU; chỉ endpoint có DB: DB là nút thắt |
| Thời gian chờ lấy kết nối từ pool DB | tăng cao | pool quá nhỏ, hoặc DB trả lời chậm |
| CPU, số kết nối, truy vấn chậm của Postgres | CPU cao, nhiều truy vấn chờ khóa | DB là nút thắt, thêm API sẽ tệ hơn |
| Độ dài hàng đợi, **tuổi của job cũ nhất** theo từng queue | tăng liên tục | worker xử lý không kịp |
| Thời gian xử lý một job | tăng | worker đang chờ một thứ chậm (DB, API bên ngoài) |
| Lỗi 429 từ dịch vụ email, hãng vận chuyển | tăng | nút thắt ở bên ngoài, thêm worker vô ích |

Trong tình huống trên, giả sử đo ra:

- CPU container api ở mức trần, trong khi Postgres mới dùng 40% CPU. **API thiếu CPU.**
- Hàng đợi tăng đều, worker chạy hết mức đồng thời được cấu hình, Postgres vẫn còn chịu được. **Worker thiếu sức xử lý.**
- Job trừ kho nằm **chung hàng đợi** với 30.000 job gửi email. **Thiết kế hàng đợi sai**, và đây mới là lý do bán quá số lượng.

Ba vấn đề, ba cách xử lý khác nhau.

## API và worker scale theo hai tín hiệu khác nhau

Đây là lý do tách API và worker thành hai container ngay từ đầu: chúng chịu tải theo hai kiểu khác nhau.

- **API** chịu tải theo **số request mỗi giây**, cần trả lời trong vài trăm mili-giây. Thiếu sức thì người dùng thấy ngay: trang chậm, lỗi. Tín hiệu để scale: CPU, độ trễ p99, số request đang xử lý.
- **Worker** chịu tải theo **số job trong hàng đợi**. Job chờ vài giây hay vài phút thường chấp nhận được, nhưng chờ cả giờ thì không. Tín hiệu để scale: độ dài hàng đợi và tuổi của job cũ nhất.

Scale chung một kiểu cho cả hai là lãng phí: đợt sale có thể làm API quá tải trong khi worker vẫn thừa sức, hoặc ngược lại khi có một đợt import hàng loạt.

## Scale API

### Trong một container: dùng đúng số CPU được cấp

Trước khi thêm bản sao, kiểm tra một container đã dùng đúng tài nguyên của nó chưa:

- **`GOMAXPROCS` khớp với giới hạn CPU** của container. Ở các bản Go cũ, Go nhìn thấy toàn bộ CPU của máy (ví dụ 16) dù container chỉ được cấp 2, và tạo quá nhiều luồng tranh nhau 2 CPU, gây throttling. Từ Go 1.25, runtime tự đọc giới hạn CPU của cgroup; với bản cũ hơn, đặt `GOMAXPROCS` bằng biến môi trường hoặc dùng thư viện `automaxprocs`.
- **`GOMEMLIMIT`** đặt khoảng 80–90% giới hạn RAM của container, để GC làm việc tích cực hơn khi gần chạm trần thay vì để container bị OOM kill.
- **Timeout của HTTP server và của từng request xuống DB**, để request chậm không giữ goroutine và kết nối DB mãi.

### Nhiều bản sao trên một VM

API không giữ trạng thái trong bộ nhớ (session, giỏ hàng nằm ở Redis và DB), nên chạy nhiều bản sao phía sau Caddy là được:

```yaml
# docker-compose.yml (trích)
api:
  image: ghcr.io/acme/shop-api:${SHA}
  deploy:
    replicas: 4
    resources:
      limits: { cpus: "1.5", memory: 1g }
  environment:
    DB_MAX_CONNS: "20"
    GOMEMLIMIT: "900MiB"
```

Caddy cân bằng tải giữa các bản sao và tự loại bản sao không trả lời `/ready`:

```
reverse_proxy {
	dynamic a api 8080        # lấy danh sách bản sao qua DNS nội bộ của Docker
	lb_policy least_conn
	health_uri /ready
	health_interval 5s
}
```

`least_conn` gửi request mới tới bản sao đang xử lý ít request nhất, hợp hơn chia đều khi có những request chậm hơn hẳn (thanh toán, tìm kiếm).

Bao nhiêu bản sao là đủ? Đo một bản sao chịu được bao nhiêu request mỗi giây trước khi p99 vượt ngưỡng (bằng load test, ví dụ k6), rồi chia tải đỉnh dự kiến cho con số đó, cộng thêm khoảng 30–50% dự phòng. Trên một VM, tổng giới hạn CPU của các container không nên vượt quá số CPU của máy, và phải chừa phần cho Postgres, Redis và Caddy nếu chúng chạy chung máy.

### Giảm tải trước khi thêm máy

Với web bán hàng, phần lớn request là **đọc**: xem sản phẩm, xem giá, xem tồn kho. Cache những thứ này giảm tải cho cả API lẫn DB nhiều hơn là thêm bản sao. Cache trong đợt sale có những bẫy riêng, như nhiều key cùng hết hạn một lúc làm DB bị dội, hay giá thay đổi mà cache chưa cập nhật. Hai bài [cache stampede trong flash sale](/blog/golang-cache-stampede-flash-sale/) và [cache invalidation cho flash sale](/blog/cache-invalidation-flashsale/) đi sâu vào phần này.

## Scale worker

### Tách hàng đợi theo độ ưu tiên

Đây là sửa chữa quan trọng nhất trong tình huống này, quan trọng hơn cả việc thêm worker. Khi mọi job nằm chung một hàng đợi, job trừ kho phải xếp sau 30.000 job gửi email. Đơn đã thanh toán mà chưa trừ kho thì khách khác vẫn mua được, và hàng bị bán quá số lượng.

Chia job thành các hàng đợi theo hậu quả khi bị trễ:

| Hàng đợi | Job | Trễ bao lâu thì có vấn đề |
|---|---|---|
| `critical` | trừ kho, xác nhận thanh toán | vài giây |
| `default` | đẩy đơn sang hãng vận chuyển, email xác nhận | vài phút |
| `low` | đồng bộ kế toán, báo cáo, email marketing | vài giờ |

Sau đó, **chạy worker riêng cho hàng đợi `critical`**, thay vì một worker xử lý tất cả theo tỷ lệ ưu tiên. Lý do: dù có ưu tiên, nếu mọi luồng xử lý của worker đang bận với các job email chậm (mỗi job chờ API email 2 giây), job trừ kho mới tới vẫn phải đợi có luồng rảnh. Worker riêng nghĩa là `critical` luôn có sức xử lý dành riêng, không bị job khác chiếm.

```yaml
worker-critical:
  image: ghcr.io/acme/shop-api:${SHA}
  command: ["/app", "worker", "--queues=critical", "--concurrency=10"]
  deploy: { replicas: 2 }
  environment: { DB_MAX_CONNS: "10" }

worker-default:
  image: ghcr.io/acme/shop-api:${SHA}
  command: ["/app", "worker", "--queues=default:3,low:1", "--concurrency=30"]
  deploy: { replicas: 2 }
  environment: { DB_MAX_CONNS: "10" }
```

Cùng một image, khác lệnh chạy. Không cần build image riêng cho worker.

### Concurrency trong một worker hay thêm bản sao

Hai cách tăng sức xử lý:

- **Tăng `concurrency`** (số job một worker xử lý đồng thời): rẻ, vì job phần lớn thời gian là **chờ** I/O (gọi DB, gọi API bên ngoài), và goroutine chờ thì gần như không tốn gì.
- **Thêm bản sao worker**: cần khi một worker đã dùng hết CPU, hoặc để có dự phòng khi một container chết.

Thông thường: tăng concurrency trước, cho tới khi CPU của worker cao hoặc DB bắt đầu chịu áp lực, sau đó mới thêm bản sao. Với job nặng CPU (xử lý ảnh, tạo PDF), concurrency nên gần bằng số CPU được cấp.

### Giới hạn theo dịch vụ phía sau, không theo sức của worker

Thêm worker không làm dịch vụ email hay API của hãng vận chuyển nhanh hơn. Nếu dịch vụ email cho 50 email mỗi giây, 200 luồng worker gửi email chỉ tạo ra lỗi 429 hàng loạt, job lỗi bị retry, và hàng đợi càng dài thêm.

- Đặt **rate limit trong worker** cho từng dịch vụ bên ngoài, bằng đúng hạn mức của dịch vụ đó.
- Retry với **backoff và jitter**, để các job lỗi không cùng retry một lúc.
- Job vẫn lỗi sau số lần retry tối đa thì vào **dead queue** và có alert, không lặng lẽ biến mất.

### Job phải chạy đúng khi có nhiều worker

Một worker thì job vô tình được xử lý tuần tự. Nhiều worker, nhiều luồng đồng thời làm lộ ra các lỗi trước đó bị che:

- **Trừ kho phải nguyên tử**: `UPDATE stock SET qty = qty - $1 WHERE sku = $2 AND qty >= $1`, rồi kiểm tra số dòng bị ảnh hưởng. Không đọc số lượng lên, trừ trong code, rồi ghi lại: hai worker cùng đọc ra 1, cùng trừ thành 0, và một sản phẩm bị bán hai lần.
- **Job phải idempotent**: hàng đợi đảm bảo giao ít nhất một lần, nên một job có thể chạy hai lần khi worker chết giữa chừng. Email xác nhận gửi trùng còn chịu được; trừ kho trùng thì không. Dùng khóa chống trùng theo mã đơn.
- **Job định kỳ chỉ được lên lịch ở một nơi**: scheduler (cron) của hàng đợi chạy trong mọi bản sao worker thì mỗi job định kỳ bị tạo ra N lần. Tách scheduler thành một container riêng chỉ chạy một bản.

## Database: nút thắt chung của cả hai

API và worker cùng đổ vào một Postgres, nên mỗi lần scale cái gì cũng phải tính lại tổng kết nối:

```
api              4 bản sao × 20 kết nối = 80
worker-critical  2 bản sao × 10 kết nối = 20
worker-default   2 bản sao × 10 kết nối = 20
scheduler        1 bản     ×  2 kết nối =  2
                                   tổng = 122
dự phòng cho migration, admin, blue-green deploy (gấp đôi lúc chuyển bản)
Postgres max_connections = 200 → vẫn còn chỗ
```

Hai điểm hay bị bỏ qua:

- **Lúc deploy blue-green, số kết nối của API tăng gấp đôi** trong vài chục giây vì bản cũ và bản mới cùng chạy (xem bài [blue-green deploy](/blog/blue-green-deploy-vm-caddy-nginx/)).
- **Nhiều kết nối hơn không có nghĩa là nhanh hơn.** Postgres xử lý tốt nhất khi số truy vấn chạy đồng thời gần với số CPU của nó. Hàng trăm kết nối cùng chạy làm các truy vấn tranh nhau CPU và khóa. Khi tổng kết nối lớn, đặt **pgbouncer** ở giữa để gom chúng lại.

Nếu đo ra DB mới là nút thắt, các hướng xử lý là: tối ưu truy vấn chậm và thêm index, cache phần đọc, chuyển các truy vấn đọc nặng (báo cáo, tìm kiếm) sang read replica, và giảm tải ghi bằng cách gom nhiều thao tác nhỏ thành một. Thêm container API lúc đó chỉ làm tệ hơn.

## Bảo vệ hệ thống khi tải vượt quá sức

Scale có giới hạn. Một đợt sale có thể đẩy tải vượt quá mọi con số đã chuẩn bị. Lúc đó, mục tiêu là hệ thống **chậm có kiểm soát** thay vì sập hoàn toàn.

- **Rate limit ở proxy** theo IP hoặc theo người dùng, để bot hay một client lỗi không chiếm hết sức của hệ thống.
- **Giới hạn số request API xử lý đồng thời.** Khi vượt quá, trả 503 ngay lập tức thay vì nhận vào rồi để request chờ tới timeout. Trả lỗi nhanh tốt hơn treo lâu: người dùng thử lại được, và các request đang xử lý không bị kéo chậm theo.
- **Ưu tiên luồng mua hàng**: khi quá tải, tắt bớt tính năng phụ như gợi ý sản phẩm, số người đang xem, để dành sức cho giỏ hàng và thanh toán.
- **Hàng chờ (waiting room)** cho các đợt sale biết trước rất lớn: người dùng vào một trang chờ và được cho vào dần theo sức của hệ thống.
- **Circuit breaker** cho dịch vụ bên ngoài: hãng vận chuyển đang lỗi thì ngừng gọi một lúc, đưa job vào hàng đợi để thử lại sau, thay vì để mọi job treo chờ timeout.

## Scale trước sự kiện hay tự scale

Trên VM với Docker Compose không có tự scale. Với đợt sale **biết trước**, đó không phải vấn đề lớn:

```
1 tuần trước   load test với lưu lượng gấp 2–3 lần dự kiến, tìm nút thắt
1 ngày trước   tăng bản sao API và worker, tăng max_connections nếu cần,
               xin tăng hạn mức dịch vụ email và các API bên ngoài
Trong sự kiện  theo dõi p99, CPU, độ dài và tuổi hàng đợi, lỗi 429
Sau sự kiện    xử lý nốt hàng đợi, rồi giảm bản sao về mức thường
```

Với traffic tăng **không báo trước** và thường xuyên, tự scale bắt đầu đáng giá. Trên Kubernetes, API scale bằng HPA theo CPU hoặc số request, còn worker scale theo **độ dài hàng đợi** bằng KEDA. Trên Cloud Run, API tự scale theo số request đồng thời. Đó là một trong những dấu hiệu nên chuyển khỏi VM, như đã nói ở cuối bài CI/CD.

Khi giảm số bản sao worker, các worker bị dừng phải **xử lý nốt job đang chạy** hoặc trả job về hàng đợi trước khi thoát. Asynq có thời gian chờ khi tắt cho việc này; thời gian chờ của `docker stop` phải dài hơn thời gian đó, giống như phần graceful shutdown của API trong bài [errgroup](/blog/errgroup-trong-go/).

## Sai lầm hay gặp

- **Scale API khi DB đang là nút thắt.** Độ trễ tăng thêm, DB hết kết nối, có khi sập luôn. Luôn nhìn số liệu của DB trước khi thêm API.
- **Tăng concurrency worker lên rất cao "cho nhanh".** Hàng trăm job cùng ghi vào vài bảng, cùng tranh khóa trên cùng vài dòng tồn kho, và tổng tốc độ còn chậm hơn trước.
- **Chỉ nhìn độ dài hàng đợi, không nhìn tuổi job cũ nhất.** 10.000 job email trong hàng đợi có thể là bình thường; một job trừ kho đã chờ 5 phút thì không.
- **Một hàng đợi cho mọi loại job.** Job quan trọng chờ sau job không quan trọng, chính là nguyên nhân bán quá số lượng trong tình huống này.
- **Scheduler chạy trong mọi bản sao worker.** Mỗi job định kỳ chạy N lần, ví dụ N email nhắc thanh toán cho cùng một khách.
- **Quên giảm lại sau sự kiện.** Hệ thống chạy dư sức cả tháng, tốn tiền, và giữ nhiều kết nối DB không cần thiết.
