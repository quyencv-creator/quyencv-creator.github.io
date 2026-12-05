---
title: "Blue-green deploy trên một VM với Caddy hoặc Nginx: chuyển phiên bản không mất request"
description: Cách làm blue-green deploy cho Go service chạy bằng Docker trên VM, không cần Kubernetes - hai container ở hai port, chờ /ready, đổi upstream của reverse proxy, xả request đang dở rồi mới dừng bản cũ. Kèm sơ đồ trạng thái, smoke test, tự quay lại khi lỗi và những chỗ hay hỏng như job chạy trùng, connection pool gấp đôi.
pubDate: 2026-12-05
tags: [golang, devops, backend]
draft: false
---

Bài này là phần chi tiết của bước deploy trong bài [CI/CD cho Go service không dùng Kubernetes](/blog/cicd-go-service-github-actions-vm/). Bối cảnh: một hoặc vài VM, service Go chạy bằng Docker, phía trước là Caddy hoặc Nginx làm reverse proxy. Mục tiêu: mỗi lần deploy, người dùng không nhận lỗi 502, không có request nào bị cắt giữa chừng, và nếu bản mới hỏng thì quay lại bản cũ trong vài giây.

## Vì sao không chỉ `docker stop` rồi `docker run`

Cách deploy đơn giản nhất:

```bash
docker stop api && docker rm api
docker run -d --name api -p 8080:8080 ghcr.io/acme/api:$NEW_SHA
```

Giữa hai lệnh có một khoảng trống: container cũ đã dừng, container mới chưa khởi động xong. Mọi request tới trong khoảng đó nhận 502. Nếu service mất 10 giây để kết nối database và nạp cache, thì đó là 10 giây downtime mỗi lần deploy. Tệ hơn, nếu bản mới không khởi động được vì thiếu biến môi trường, service chết hẳn cho tới khi có người vào sửa tay.

Kubernetes giải quyết việc này bằng rolling update và readiness probe (xem bài [Kubernetes cho người mới](/blog/kubernetes-cho-nguoi-moi-probe-resource-rolling-update/)). Trên VM, **blue-green** đạt được điều tương tự với rất ít thành phần.

## Ý tưởng

Có hai "khe" cố định trên VM, gọi là **blue** và **green**, mỗi khe một port:

- blue: `127.0.0.1:8081`
- green: `127.0.0.1:8082`

Tại một thời điểm chỉ một khe nhận traffic từ proxy. Deploy là: chạy bản mới ở khe đang **rảnh**, chờ nó sẵn sàng, chuyển proxy sang khe đó, rồi mới dừng khe cũ. Khe nào đang chạy được ghi vào một file trạng thái để lần deploy sau biết khe nào rảnh.

Container chỉ lắng nghe trên `127.0.0.1`, không mở port ra ngoài. Mọi traffic từ internet đi qua proxy, nên proxy là chỗ duy nhất quyết định khe nào đang phục vụ.

## Sơ đồ trạng thái

**Trước khi deploy.** Blue đang chạy bản `a1b2c3`, green trống.

```
                 ┌──────────────┐
  Internet ────▶ │ Caddy :443   │
                 └──────┬───────┘
                        │ upstream = 127.0.0.1:8081
                        ▼
              ┌──────────────────┐     ┌──────────────────┐
              │ blue :8081       │     │ green :8082      │
              │ api:a1b2c3       │     │ (trống)          │
              │ ĐANG PHỤC VỤ     │     │                  │
              └──────────────────┘     └──────────────────┘

  /opt/api/active = blue
```

**Trong khi deploy, bước 1: khởi động bản mới ở khe rảnh.** Green chạy `d4e5f6`, nhưng chưa nhận traffic. Script gọi thẳng `127.0.0.1:8082/ready` cho tới khi trả 200.

```
                 ┌──────────────┐
  Internet ────▶ │ Caddy :443   │
                 └──────┬───────┘
                        │ upstream = 127.0.0.1:8081  (chưa đổi)
                        ▼
              ┌──────────────────┐     ┌──────────────────┐
              │ blue :8081       │     │ green :8082      │
              │ api:a1b2c3       │     │ api:d4e5f6       │
              │ ĐANG PHỤC VỤ     │     │ khởi động,       │
              └──────────────────┘     │ chờ /ready ◀─ script
                                       └──────────────────┘
```

**Trong khi deploy, bước 2: đổi upstream.** Proxy reload cấu hình. Request mới đi vào green; request đang dở trên blue vẫn được blue xử lý cho xong.

```
                 ┌──────────────┐
  Internet ────▶ │ Caddy :443   │
                 └──────┬───────┘
                        │ upstream = 127.0.0.1:8082  (đã đổi)
                        ├────────────────────────────┐
                        ▼ (chỉ request cũ còn dở)     ▼ (mọi request mới)
              ┌──────────────────┐     ┌──────────────────┐
              │ blue :8081       │     │ green :8082      │
              │ api:a1b2c3       │     │ api:d4e5f6       │
              │ XẢ REQUEST CŨ    │     │ ĐANG PHỤC VỤ     │
              └──────────────────┘     └──────────────────┘
```

**Sau khi deploy.** Smoke test qua proxy đạt, blue nhận SIGTERM, xử lý nốt rồi thoát. File trạng thái ghi green.

```
                 ┌──────────────┐
  Internet ────▶ │ Caddy :443   │
                 └──────┬───────┘
                        │ upstream = 127.0.0.1:8082
                        ▼
              ┌──────────────────┐     ┌──────────────────┐
              │ blue :8081       │     │ green :8082      │
              │ (đã dừng,        │     │ api:d4e5f6       │
              │  image giữ lại)  │     │ ĐANG PHỤC VỤ     │
              └──────────────────┘     └──────────────────┘

  /opt/api/active = green
```

Lần deploy sau làm ngược lại: bản mới chạy ở blue.

## Các bước trong script deploy

Script chạy trên VM, được GitHub Actions gọi qua SSH. Các phần quan trọng:

```bash
ACTIVE=$(cat /opt/api/active)                  # blue | green
if [ "$ACTIVE" = blue ]; then NEW=green; PORT=8082; else NEW=blue; PORT=8081; fi

docker run -d --name "api-$NEW" --env-file /opt/api/.env \
  -p "127.0.0.1:$PORT:8080" --restart unless-stopped \
  "ghcr.io/acme/api:$SHA"

# Chờ bản mới sẵn sàng, tối đa 60 giây
for i in $(seq 1 30); do
  curl -fsS "http://127.0.0.1:$PORT/ready" && break
  sleep 2
done || { docker rm -f "api-$NEW"; exit 1; }   # không bao giờ ready: hủy, bản cũ vẫn chạy
```

Nếu bản mới không bao giờ sẵn sàng, script xóa nó và thoát. Proxy chưa đổi gì, nên người dùng không bị ảnh hưởng. Đây là điểm khác biệt lớn nhất so với cách `stop` rồi `run`: **bản lỗi không bao giờ thay được bản đang chạy tốt**.

### Đổi upstream

Với Caddy, cấu hình proxy trỏ tới một file nhỏ chứa địa chỉ upstream:

```
# /etc/caddy/Caddyfile
api.example.com {
	import /etc/caddy/upstream.caddy
}

# /etc/caddy/upstream.caddy  (script ghi đè file này)
reverse_proxy 127.0.0.1:8082
```

Sau đó `caddy reload`. Caddy nạp cấu hình mới mà không đóng các kết nối đang mở. Với Nginx, ý tưởng giống hệt: một file `upstream.conf` được `include`, rồi `nginx -s reload`. Nginx tạo worker mới với cấu hình mới, worker cũ phục vụ nốt request đang dở rồi mới thoát.

Ghi file upstream nên làm theo kiểu **ghi ra file tạm rồi đổi tên** (`mv`), để proxy không bao giờ đọc phải một file ghi dở.

### Smoke test qua proxy

`/ready` chỉ cho biết bản mới khởi động được. Smoke test kiểm tra nó **phục vụ đúng** qua đường thật, tức đi qua proxy:

```bash
curl -fsS https://api.example.com/version | grep -q "$SHA" \
  && curl -fsS https://api.example.com/v1/health/deep \
  || rollback_proxy_to "$ACTIVE"
```

- `/version` trả về commit đang chạy: xác nhận proxy thật sự đã trỏ sang bản mới.
- Một endpoint kiểm tra sâu hơn: đọc được database, gọi được dịch vụ phụ thuộc quan trọng. Endpoint này chỉ dùng cho smoke test, không dùng cho readiness, vì lý do giải thích ở phần dưới.

Nếu smoke test lỗi, script **ghi lại upstream cũ, reload proxy**, rồi dừng bản mới. Container cũ chưa bị dừng nên việc quay lại chỉ mất một lần reload.

### Dừng bản cũ cho sạch

Chỉ dừng bản cũ khi smoke test đã đạt:

```bash
docker stop -t 30 "api-$ACTIVE"   # SIGTERM, chờ tối đa 30s rồi mới SIGKILL
docker rm "api-$ACTIVE"
echo "$NEW" > /opt/api/active
```

`docker stop` gửi SIGTERM. Service Go phải bắt tín hiệu này và tắt có thứ tự: ngừng nhận request mới, xử lý nốt request đang dở, đóng kết nối database, rồi thoát. Đó chính là phần graceful shutdown trong bài [defer](/blog/defer-trong-go/) và [errgroup](/blog/errgroup-trong-go/). Hai điều kiện để nó hoạt động:

- Container dùng `CMD` dạng exec form, để process Go là PID 1 và nhận được SIGTERM. Với shell form, SIGTERM rơi vào `/bin/sh` và không tới được app (lỗi này mô tả chi tiết trong bài [12 vấn đề Python trên production](/blog/loi-python-thuong-gap-production/), áp dụng y hệt cho Go).
- Thời gian chờ của `docker stop -t` phải **lớn hơn** thời gian graceful shutdown của app. App cho mình 25 giây để dọn dẹp mà `docker stop` chỉ chờ 10 giây (mặc định) thì app bị giết giữa chừng.

## Readiness và liveness trên VM

Cùng nguyên tắc như probe trong Kubernetes:

- `/ready`: service đã sẵn sàng nhận request chưa, ví dụ đã kết nối được database và nạp xong cấu hình. Script deploy dùng endpoint này để quyết định có chuyển traffic hay không.
- `/live`: process còn hoạt động không. Dùng cho uptime check và cho Docker `HEALTHCHECK` nếu muốn.

Không nhét kiểm tra dịch vụ bên ngoài (API đối tác, dịch vụ thanh toán) vào `/ready`. Nếu đối tác đang lỗi, bản mới sẽ không bao giờ ready và mọi lần deploy đều bị chặn, kể cả lần deploy để sửa chính lỗi liên quan tới đối tác đó.

## Những chỗ hay hỏng

### Job nền chạy trùng trong lúc chuyển

Trong vài giây tới vài chục giây, **cả hai bản cùng chạy**. HTTP thì không sao vì proxy chỉ gửi request cho một bên. Nhưng job nền trong process thì khác: outbox publisher, cron gửi email, worker đối soát thanh toán chạy ở **cả hai** container.

Cách xử lý, tùy loại job:

- Job đã idempotent (như [outbox](/blog/outbox-pattern-golang/) với khóa chống trùng): chạy trùng vài giây không gây hại.
- Job không được chạy trùng: dùng khóa phân tán, ví dụ Postgres advisory lock hay `SELECT ... FOR UPDATE SKIP LOCKED`, để tại một thời điểm chỉ một instance thực sự chạy.
- Tách job nền ra một container riêng, deploy theo kiểu dừng rồi chạy, nếu việc trễ vài giây là chấp nhận được.

### Kết nối database gấp đôi

Mỗi bản có connection pool riêng. Trong lúc chuyển, số kết nối tới database tăng gấp đôi. Pool 50 kết nối mỗi bản, `max_connections` của Postgres là 100, cộng thêm kết nối của các service khác: bản mới có thể không lấy được kết nối và không bao giờ ready. Tính `max_connections` theo **hai** bản cùng chạy, không phải một.

### RAM của VM

Hai container cùng chạy là gấp đôi RAM trong khoảng chuyển đổi. VM chỉ đủ RAM cho một bản thì bản mới bị OOM kill khi khởi động. Chừa lại đủ bộ nhớ cho cả hai.

### Migration không tương thích

Trong lúc chuyển, code cũ và code mới cùng chạy trên **cùng một database**. Migration nào làm code cũ hỏng (xóa cột, đổi tên cột) sẽ gây lỗi cho các request còn dở trên bản cũ, và làm việc quay lại bản cũ không còn tác dụng. Vì vậy migration phải theo expand-contract như trong bài [database migration không downtime](/blog/database-migration-khong-downtime/): mọi migration phải chạy được với **cả** phiên bản code trước lẫn phiên bản sau.

### Kết nối giữ lâu

WebSocket, SSE, gRPC streaming không kết thúc sau vài giây. Sau khi proxy đổi upstream, kết nối cũ vẫn bám vào bản cũ. Bản cũ cần một quy trình riêng khi nhận SIGTERM: báo client kết nối lại (client sẽ được proxy đưa sang bản mới), rồi đóng sau một khoảng thời gian có giới hạn.

### Trạng thái lưu trong bộ nhớ

Session, giỏ hàng hay rate limit lưu trong bộ nhớ của process sẽ mất khi chuyển sang bản mới. Trạng thái nào cần sống qua lần deploy phải nằm ngoài process: Redis, database.

### Hai lần deploy chạy chồng nhau

Hai người merge gần nhau, hai workflow cùng chạy script trên VM, cùng đọc file trạng thái `blue`, cùng khởi động green. Kết quả không đoán trước được. Phải đảm bảo chỉ một lần deploy chạy tại một thời điểm, bằng `concurrency` của GitHub Actions (xem bài CI/CD) và thêm một khóa trên chính VM (`flock`) cho chắc.
