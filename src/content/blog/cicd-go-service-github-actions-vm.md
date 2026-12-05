---
title: "CI/CD cho Go service không dùng Kubernetes: GitHub Actions và VM đủ chạy ổn định production"
description: Thiết kế pipeline CI/CD cho Go service chạy trên VM bằng GitHub Actions - kiểm tra mỗi PR, build image distroless gắn commit SHA, migration theo expand-contract, blue-green deploy có duyệt tay, rollback một nút bấm, bảo mật secret và action, vận hành sau deploy, những lỗi hay gặp và khi nào nên chuyển sang Kubernetes.
pubDate: 2026-12-05
tags: [golang, devops, backend]
draft: false
---

Không phải đội nào cũng cần Kubernetes. Một đội vài người, vài service Go, vài nghìn người dùng, chạy trên hai ba VM là hoàn toàn bình thường. Thứ họ cần không phải là cluster, mà là một quy trình deploy **lặp lại được, không downtime, quay lại được trong một phút**, và không phụ thuộc vào việc người deploy hôm nay có nhớ đủ các bước hay không.

Bài này thiết kế quy trình đó bằng GitHub Actions, Docker và một reverse proxy trên VM. Trọng tâm là luồng và lý do của từng quyết định; code chỉ là các đoạn trích ngắn.

## Toàn bộ luồng

```
 Dev mở PR
     │
     ▼
 ┌─────────────────────────────────────────────┐
 │ CI (mỗi PR)                                 │
 │ format · vet · lint · test -race ·          │
 │ govulncheck · integration test + Postgres   │
 └──────────────────┬──────────────────────────┘
                    │ xanh (bắt buộc bởi branch protection)
                    ▼
 Merge vào main
     │
     ▼
 ┌─────────────────────────────────────────────┐
 │ Build image                                 │
 │ multi-stage · distroless · non-root ·       │
 │ tag = commit SHA · đẩy lên GHCR             │
 └──────────────────┬──────────────────────────┘
                    ▼
 ┌─────────────────────────────────────────────┐
 │ Deploy staging (tự động)                    │
 │ migration → blue-green → smoke test         │
 └──────────────────┬──────────────────────────┘
                    ▼
 ┌─────────────────────────────────────────────┐
 │ Chờ duyệt tay (environment "production")    │
 └──────────────────┬──────────────────────────┘
                    ▼
 ┌─────────────────────────────────────────────┐
 │ Deploy production                           │
 │ migration → blue-green → smoke test         │
 │   smoke test lỗi → proxy tự trỏ về bản cũ   │
 └──────────────────┬──────────────────────────┘
                    ▼
 Ghi chú deploy · theo dõi 5xx, uptime, ổ đĩa

 Rollback: workflow_dispatch(tag) ─▶ blue-green với image cũ
```

Image được build **một lần** ở bước merge, và chính image đó đi qua staging rồi tới production. Không build lại cho production, vì build lại là có khả năng ra một thứ khác với thứ đã được kiểm tra trên staging.

## CI cho mỗi PR

### Các bước kiểm tra

Mỗi bước bắt một loại lỗi khác nhau, sắp từ rẻ tới đắt để lỗi đơn giản báo về sớm:

- **`gofmt` / `goimports`**: code chưa format thì CI fail. Không ai phải tranh luận về dấu cách trong review.
- **`go vet`**: lỗi mà compiler cho qua, ví dụ `Printf` sai số tham số, quên gọi `cancel` của context.
- **`golangci-lint`** với các linter như `errcheck` (bỏ qua error trả về, đúng kiểu [nuốt lỗi trong im lặng](/blog/nuot-loi-trong-im-lang/)) và `staticcheck` (code chết, API đã deprecated, lỗi logic hay gặp).
- **`go test -race`**: chạy test với race detector. Race condition gần như không thể tìm ra bằng đọc code, và trên production nó biểu hiện thành lỗi ngẫu nhiên không tái hiện được.
- **`govulncheck`**: tìm lỗ hổng đã biết trong dependency, nhưng chỉ báo những lỗ hổng mà code của bạn **thật sự gọi tới**, nên ít báo động giả hơn các công cụ quét theo danh sách package.

### Integration test với Postgres thật

Mock database cho biết code gọi đúng hàm, nhưng không cho biết câu SQL có chạy được không, migration có áp được không, constraint có chặn đúng không. GitHub Actions cho chạy một Postgres thật cạnh job bằng **service container**:

```yaml
services:
  postgres:
    image: postgres:16
    env:
      POSTGRES_PASSWORD: test
    ports: ["5432:5432"]
    options: >-
      --health-cmd "pg_isready -U postgres"
      --health-interval 5s --health-retries 10
```

`--health-cmd` khiến job chờ Postgres sẵn sàng rồi mới chạy test. Thiếu nó, test đầu tiên hay fail ngẫu nhiên vì database chưa khởi động xong. Test chạy migration thật lên database trống trước, nên CI cũng kiểm tra luôn bộ migration.

### Cache: CI chậm thì dev sẽ bỏ qua nó

Khi CI mất 15 phút, chuyện xảy ra rất đoán được: dev gộp nhiều thay đổi vào một PR để đỡ phải chờ, PR to khó review hơn, và người ta bắt đầu xin "merge trước, sửa CI sau". CI chậm làm suy yếu chính lý do nó tồn tại.

Hai loại cache quan trọng với Go:

- **Module cache**: các dependency đã tải. Không có nó, mỗi lần chạy lại tải lại toàn bộ.
- **Build cache**: kết quả biên dịch của từng package. Có nó, chỉ những package thay đổi mới phải biên dịch lại, và `go test` bỏ qua được các test của package không đổi.

`actions/setup-go` cache cả hai, khóa theo `go.sum`. Với Docker, `docker/build-push-action` dùng được cache của GitHub Actions (`cache-from: type=gha`) để không build lại các layer không đổi.

Mục tiêu hợp lý: CI cho một PR thông thường dưới 5 phút. Lint và test chạy thành các job song song thay vì nối tiếp.

### Branch protection

Bật branch protection cho `main`: bắt buộc các job CI đều xanh, bắt buộc ít nhất một người review, không cho push thẳng. Nếu thiếu bước này, mọi thứ ở trên chỉ là gợi ý: lúc gấp, người ta sẽ merge bỏ qua CI.

## Build image

### Multi-stage, distroless, không chạy bằng root

```dockerfile
FROM golang:1.25 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG VERSION COMMIT
RUN CGO_ENABLED=0 go build -trimpath \
    -ldflags "-s -w -X main.version=${VERSION} -X main.commit=${COMMIT}" \
    -o /out/api ./cmd/api

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/api /api
USER nonroot:nonroot
ENTRYPOINT ["/api"]
```

Lý do của từng lựa chọn:

- **Multi-stage**: stage đầu có cả Go toolchain (hàng trăm MB), stage cuối chỉ có binary. Image chạy production nhỏ và không chứa compiler.
- **Copy `go.mod` trước rồi `go mod download`**: layer dependency chỉ build lại khi `go.mod` đổi, không phải mỗi lần sửa một dòng code.
- **Distroless**: không có shell, không có package manager, không có `curl`. Kẻ tấn công có chiếm được process cũng rất khó làm gì tiếp. Cái giá là không `docker exec` vào để debug được; với Go điều đó ít khi cần, vì log, metric và pprof qua HTTP đã đủ.
- **`CGO_ENABLED=0`**: binary tĩnh, không phụ thuộc thư viện C, chạy được trên image `static`.
- **`nonroot`**: process không chạy bằng root trong container. Một lỗ hổng trong app không tự động thành quyền root.

### Exec form và SIGTERM

`ENTRYPOINT ["/api"]` là **exec form**: Docker chạy thẳng binary, binary là PID 1 và nhận được SIGTERM khi `docker stop`. Nếu viết shell form `ENTRYPOINT /api`, Docker chạy `/bin/sh -c /api`: shell là PID 1, SIGTERM gửi tới shell, shell không chuyển tiếp cho app. App không bao giờ biết mình sắp bị tắt, hết thời gian chờ thì bị SIGKILL, và các request đang dở bị cắt ngang. Bài [12 vấn đề Python trên production](/blog/loi-python-thuong-gap-production/) mô tả đúng lỗi này với uvicorn; với Go, toàn bộ phần graceful shutdown trong bài [defer](/blog/defer-trong-go/) và [errgroup](/blog/errgroup-trong-go/) trở nên vô dụng nếu SIGTERM không tới được process. (Image distroless không có shell nên shell form sẽ không chạy được ngay từ đầu, nhưng lỗi này vẫn hay gặp khi đổi base image.)

### Tag theo commit SHA, không dùng `latest`

```
ghcr.io/acme/api:3f9c2e1a8b...   ← commit SHA, không bao giờ thay đổi
```

`latest` là một nhãn trôi: hôm nay nó trỏ tới bản này, ngày mai tới bản khác. Với `latest`, bạn không trả lời được câu "production đang chạy code nào", không rollback được về "bản trước" một cách chắc chắn, và hai VM có thể kéo về hai bản khác nhau nếu deploy cách nhau vài phút. Tag theo commit SHA thì mỗi tag ứng với đúng một commit, mãi mãi.

Image được đẩy lên **GitHub Container Registry (GHCR)**, cùng chỗ với code và quyền truy cập theo repo, không cần quản lý thêm tài khoản registry.

### Nhúng version vào binary

`-ldflags "-X main.version=... -X main.commit=..."` ghi giá trị vào biến của chương trình lúc build. Service expose chúng ở `/version`:

```json
{ "version": "2026.12.05-1", "commit": "3f9c2e1a8b", "built_at": "2026-12-05T08:12:00Z" }
```

Lúc có sự cố, câu đầu tiên luôn là "production đang chạy bản nào?". `/version` trả lời trong một giây, và smoke test dùng chính endpoint này để xác nhận proxy đã trỏ đúng bản mới. Go có tự ghi thông tin commit vào binary khi build trong thư mục git, nhưng bên trong Docker build thường không có thư mục `.git`, nên truyền tường minh bằng `-ldflags` chắc chắn hơn.

## Deploy lên VM

### Environments, secrets và bước duyệt tay

GitHub **Environments** gom cấu hình theo môi trường: `staging` và `production`, mỗi cái có secret riêng (SSH key, địa chỉ VM). Job deploy khai báo `environment: production` thì mới đọc được secret của production.

Environment `production` được cấu hình **required reviewers**: job dừng lại chờ một người trong danh sách bấm duyệt. Đó là bước duyệt tay trong sơ đồ, và GitHub ghi lại ai đã duyệt, lúc nào. (Tính năng này với repo private phụ thuộc vào gói GitHub đang dùng, cần kiểm tra trước.)

### Không cho hai lần deploy chạy chồng

```yaml
concurrency:
  group: deploy-production
  cancel-in-progress: false
```

Hai lần merge gần nhau tạo hai workflow. Với `concurrency`, workflow sau phải chờ workflow trước xong. `cancel-in-progress: false` vì hủy một lần deploy đang chạy giữa chừng (đang chạy migration, đang đổi proxy) nguy hiểm hơn nhiều so với để nó chạy xong.

### Migration: chạy riêng, chạy trước, theo expand-contract

Migration chạy bằng **một container chạy một lần**, dùng chính image vừa build, **trước** khi deploy code mới:

```bash
docker run --rm --env-file /opt/api/.env \
  "ghcr.io/acme/api:$SHA" /api migrate up
```

Vì sao không chạy migration lúc app khởi động?

- **Nhiều instance cùng khởi động** (hai VM, hoặc blue và green) sẽ cùng chạy migration. Công cụ migration thường có khóa để tránh chạy đồng thời, nhưng instance thứ hai sẽ đứng chờ, và nếu migration lâu thì mọi instance mới đều kẹt ở bước khởi động.
- **Migration lỗi làm app không khởi động được**, và Docker cứ khởi động lại nó, chạy lại migration lỗi, lặp vô hạn.
- **App cần quyền sửa schema** (`ALTER`, `DROP`) trên database production. Tách migration ra thì app chỉ cần quyền đọc ghi dữ liệu; quyền sửa schema chỉ có ở bước migration.
- **Không quan sát được**: migration là một bước riêng trong workflow, có log riêng, có thể dừng toàn bộ deploy khi lỗi.

Vì migration chạy trước code mới, nên trong một khoảng thời gian **code cũ chạy trên schema mới**. Mọi migration phải tương thích ngược theo expand-contract trong bài [database migration không downtime](/blog/database-migration-khong-downtime/): thêm cột mới mà không xóa cột cũ, deploy code dùng cột mới, và chỉ xóa cột cũ ở một lần deploy **sau đó**, khi chắc chắn không cần quay lại nữa.

### Blue-green với Caddy hoặc Nginx

Trên VM, cách deploy không downtime đơn giản nhất là blue-green: chạy container mới ở port khác, chờ `/ready`, đổi upstream của proxy, reload, rồi mới dừng container cũ sau khi nó xử lý xong request đang dở. Bản lỗi không bao giờ thay được bản đang chạy tốt, vì proxy chỉ đổi khi bản mới đã sẵn sàng.

Chi tiết từng bước, sơ đồ trạng thái trước, trong và sau khi chuyển, và những chỗ hay hỏng (job nền chạy trùng, connection pool gấp đôi, kết nối giữ lâu) nằm trong bài riêng: [Blue-green deploy trên một VM với Caddy hoặc Nginx](/blog/blue-green-deploy-vm-caddy-nginx/).

`/ready` ở đây đóng vai trò giống readiness probe trong bài [Kubernetes](/blog/kubernetes-cho-nguoi-moi-probe-resource-rolling-update/): chỉ trả 200 khi service đã thật sự sẵn sàng nhận request.

### Smoke test và tự quay lại

Sau khi proxy đổi sang bản mới, workflow gọi qua địa chỉ thật (đi qua proxy) một vài endpoint: `/version` phải trả đúng commit vừa deploy, và một endpoint kiểm tra được đường đi chính (đọc database, gọi dịch vụ phụ thuộc quan trọng). Lỗi thì script trỏ proxy về container cũ, vẫn đang chạy, và workflow báo đỏ. Toàn bộ việc quay lại mất vài giây và không cần người can thiệp.

Với nhiều VM, deploy lần lượt từng VM, smoke test xong VM này mới sang VM kế. Một bản lỗi chỉ ảnh hưởng một VM trong vài giây trước khi bị quay lại.

## Rollback bằng một nút bấm

Tự quay lại khi smoke test lỗi chỉ bắt được lỗi hiện ra ngay. Lỗi xuất hiện sau 30 phút (rò rỉ bộ nhớ, một luồng nghiệp vụ hiếm bị hỏng) cần rollback chủ động.

Ba thứ làm việc này đơn giản:

- **Giữ 3–5 image gần nhất** trên VM, để rollback không phải kéo image từ registry lúc đang có sự cố.
- **Một file ghi tag đang chạy** trên VM (và lịch sử các tag đã chạy), để biết "bản trước" là bản nào.
- **Một workflow `workflow_dispatch`** nhận tham số là tag:

```yaml
on:
  workflow_dispatch:
    inputs:
      tag:
        description: "Commit SHA của image cần chạy"
        required: true
```

Workflow này chạy đúng quy trình blue-green như deploy bình thường, chỉ khác là dùng image cũ và **không chạy migration**. Người trực sự cố mở tab Actions, chọn workflow, dán tag, bấm chạy. Không ai phải SSH vào máy lúc 3 giờ sáng và gõ lệnh bằng tay.

Rollback chỉ an toàn khi migration đã theo expand-contract: code cũ vẫn chạy được trên schema hiện tại.

## Secret và bảo mật

### Secret trên VM

Biến môi trường production nằm trong `/opt/api/.env`, `chmod 600`, chủ sở hữu là user deploy. File này không nằm trong image, không nằm trong repo. Nếu muốn quản lý secret trong repo có phiên bản, dùng **SOPS**: file được mã hóa trong repo, chỉ VM có khóa giải mã được lúc deploy.

### SSH key không có quyền root

GitHub Actions SSH vào VM bằng một user riêng (ví dụ `deploy`), chỉ thuộc nhóm `docker` và chỉ được ghi vào `/opt/api` và file cấu hình upstream của proxy. Lý do: secret trong CI là thứ dễ lộ nhất của cả hệ thống (lộ qua log, qua một action bị chiếm quyền, qua một người có quyền sửa workflow). Key bị lộ mà có quyền root thì kẻ tấn công có toàn quyền trên máy. Giới hạn quyền của key là giới hạn thiệt hại khi nó bị lộ.

Cũng nên biết: thành viên nhóm `docker` gần như tương đương root trên máy đó, vì có thể chạy container mount cả hệ thống file. Nếu cần chặt hơn, cho user deploy chỉ được chạy đúng một script qua `sudo` với lệnh được liệt kê cụ thể, thay vì gọi `docker` tùy ý.

### Giới hạn quyền của `GITHUB_TOKEN`

Mỗi workflow nhận một `GITHUB_TOKEN` tự động. Khai báo rõ nó được làm gì, và chỉ những gì cần:

```yaml
permissions:
  contents: read     # đọc code
  packages: write    # chỉ job build cần, để đẩy image lên GHCR
```

Mặc định token có thể có quyền rộng hơn, tùy cấu hình của repo và tổ chức. Một bước trong workflow bị chiếm quyền thì kẻ tấn công cũng chỉ có đúng những quyền này.

### Pin action theo commit SHA

```yaml
- uses: actions/checkout@<commit-sha-đầy-đủ>  # v4.2.2
```

Tag như `@v4` có thể bị chủ repo của action **di chuyển** sang một commit khác. Nếu repo đó bị chiếm quyền, kẻ tấn công trỏ tag sang code độc, và mọi workflow dùng tag đó chạy code độc ở lần kế tiếp, với quyền truy cập secret của bạn. Đây không phải lý thuyết: đầu năm 2025, action `tj-actions/changed-files` bị chiếm quyền và các tag của nó bị trỏ sang code làm lộ secret trong log của các workflow đang dùng. Commit SHA thì không di chuyển được. Dependabot hoặc Renovate cập nhật được SHA khi action ra bản mới, nên việc pin không làm workflow bị bỏ quên.

## Vận hành sau deploy

- **Uptime check từ bên ngoài**: một dịch vụ kiểm tra từ internet gọi vào `/live` và một endpoint chính mỗi phút. Kiểm tra từ bên trong VM không thấy được lỗi DNS, lỗi chứng chỉ TLS hay lỗi mạng.
- **Log tập trung**: log của container được gửi về một chỗ (Loki, một dịch vụ log có sẵn...) thay vì nằm trên đĩa từng VM. Khi VM chết, log của nó không chết theo. Đặt giới hạn kích thước log của Docker (`max-size`, `max-file`) để log không tự làm đầy ổ đĩa.
- **Alert theo tỷ lệ 5xx**, không theo từng lỗi: tỷ lệ 5xx vượt ngưỡng trong 5 phút thì báo, nhất là ngay sau một lần deploy. Gắn alert với SLO của service (xem bài [SLI, SLO và error budget](/blog/sli-slo-sla-error-budget/)).
- **Alert ổ đĩa gần đầy** (ví dụ trên 80%), kèm một cron dọn image cũ chỉ giữ lại các image dùng cho rollback.
- **Ghi chú deploy**: mỗi lần deploy ghi lại commit, người merge, người duyệt, thời điểm, gửi vào kênh chat của đội và đánh dấu lên biểu đồ metric. Khi tỷ lệ lỗi tăng lúc 14:05, câu hỏi "có ai deploy gì lúc 14:00 không?" được trả lời ngay trên biểu đồ.

## Những lỗi hay gặp với setup này

### Deploy chồng nhau

**Triệu chứng.** Production chạy một bản không ai ngờ tới, hoặc cả hai khe blue và green cùng chạy và proxy trỏ sai khe.
**Nguyên nhân.** Hai workflow deploy chạy cùng lúc, cùng đọc file trạng thái rồi cùng ghi đè.
**Cách sửa.** `concurrency` ở mức workflow, cộng với khóa `flock` trong script trên VM để chặn cả trường hợp ai đó chạy script bằng tay.

### Migration khóa bảng

**Triệu chứng.** Ngay khi bước migration chạy, toàn bộ API treo, rồi timeout hàng loạt.
**Nguyên nhân.** Một `ALTER TABLE` cần khóa mạnh trên bảng lớn, xếp hàng sau một transaction dài và chặn mọi truy vấn khác phía sau nó.
**Cách sửa.** Đặt `lock_timeout` ngắn cho migration để nó tự hủy thay vì treo cả hệ thống; tạo index với `CONCURRENTLY`; backfill theo lô. Các thao tác an toàn và không an toàn được liệt kê trong bài [database migration không downtime](/blog/database-migration-khong-downtime/).

### Container mới chưa sẵn sàng đã nhận traffic

**Triệu chứng.** Mỗi lần deploy có một đợt lỗi 502 hoặc 500 ngắn.
**Nguyên nhân.** Script chuyển proxy ngay sau `docker run`, hoặc `/ready` trả 200 trước khi kết nối được database.
**Cách sửa.** Proxy chỉ đổi sau khi `/ready` trả 200; `/ready` phải kiểm tra thật những thứ cần để phục vụ request. Cộng thêm smoke test qua proxy.

### Ổ đĩa đầy vì image cũ

**Triệu chứng.** Một ngày deploy thất bại với lỗi `no space left on device`, hoặc database cùng máy ngừng ghi.
**Nguyên nhân.** Mỗi lần deploy để lại một image vài chục tới vài trăm MB, cộng log container không giới hạn kích thước.
**Cách sửa.** Cron hằng ngày xóa image không dùng, giữ lại các tag cho rollback; giới hạn log của Docker; alert khi ổ đĩa vượt 80%.

### Secret lộ trong log của CI

**Triệu chứng.** Mật khẩu database hiện rõ trong log của một lần chạy workflow.
**Nguyên nhân.** GitHub tự che giá trị của secret trong log, nhưng chỉ che **đúng chuỗi gốc**. Secret đã bị biến đổi (mã hóa base64, ghép vào một connection string, in ra bởi `set -x` trong script) thì không được che.
**Cách sửa.** Không bật `set -x` trong bước có secret; giá trị dẫn xuất từ secret thì đánh dấu che bằng `::add-mask::`; không in biến môi trường để debug. Lộ rồi thì xoay vòng secret ngay, xóa log không đủ.

### Rollback không được vì migration đã xóa cột

**Triệu chứng.** Bản mới lỗi, bấm rollback, và bản cũ cũng lỗi ngay: `column "phone" does not exist`.
**Nguyên nhân.** Lần deploy vừa rồi vừa đổi code vừa xóa cột mà code cũ cần. Quay lại code cũ không làm cột quay lại.
**Cách sửa.** Theo expand-contract: bước xóa cột (contract) chỉ được làm ở một lần deploy riêng, vài ngày sau khi code mới đã chạy ổn. Review migration với câu hỏi cố định: "nếu phải rollback code ngay sau migration này, bản cũ có chạy được không?"

## Khi nào setup này không còn đủ

Setup này hợp với đội nhỏ, ít service, tải ổn định. Nó bắt đầu thành gánh nặng khi:

- **Số service tăng lên khoảng 5–10**: mỗi service một bộ script, một cặp port, một cấu hình proxy. Việc duy trì script deploy bắt đầu chiếm thời gian thật của đội.
- **Số VM tăng lên khoảng 4–5 trở lên**: phải tự lo service nào chạy trên máy nào, VM chết thì chuyển service đi đâu, cân bằng tải giữa các máy.
- **Deploy nhiều lần mỗi ngày trên nhiều service**: các lần deploy xếp hàng sau nhau, và bước duyệt tay trở thành nút thắt.
- **Cần tự scale theo tải**: tải tăng gấp mười vào giờ cao điểm hay đợt sale. Trên VM phải dự phòng sẵn máy cho lúc đỉnh, hoặc tự viết logic thêm bớt máy.
- **Cần nhiều vùng (region)** hoặc yêu cầu sẵn sàng cao hơn mức "một VM chết thì vài phút sau có người xử lý".

Lựa chọn tiếp theo:

- **Cloud Run, Fly.io** (và các nền tảng tương tự): vẫn chỉ cần đưa image lên, nền tảng lo rolling deploy, tự scale, chứng chỉ TLS. Phần lớn pipeline trong bài vẫn giữ nguyên, chỉ thay bước SSH và blue-green bằng một lệnh deploy của nền tảng. Đây thường là bước chuyển hợp lý đầu tiên.
- **Kubernetes**: khi số service đủ lớn và có người (hoặc đội) chuyên lo nền tảng. Lúc đó probe, rolling update, tự scale và GitOps (Argo CD) thay cho phần lớn những gì bài này tự làm bằng script.

Các con số ở trên là kinh nghiệm chung, không phải ngưỡng cứng. Dấu hiệu thật sự để chuyển là khi đội bắt đầu dành nhiều thời gian sửa và duy trì hệ thống deploy hơn là sửa sản phẩm.
