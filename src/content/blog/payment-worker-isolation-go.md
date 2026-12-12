---
title: "Tách worker thanh toán theo đối tác: tại sao VNPay, MoMo và ZaloPay không nên dùng chung một queue?"
description: "Phân tích 4 lý do cần tách worker và queue theo từng cổng thanh toán, cách dùng một codebase Go nhưng deploy thành nhiều nhóm container độc lập, và khi nào vẫn nên dùng chung."
pubDate: 2026-12-12
tags: [golang, backend, queue, microservices, payment]
---

Trong hệ thống thanh toán, một API nhận yêu cầu rồi đưa job vào queue để worker gọi sang VNPay, MoMo hoặc ZaloPay. Khi traffic tăng, câu hỏi thường gặp là:

> Có nên để cả ba đối tác dùng chung một queue và một nhóm worker không?

Câu trả lời ngắn gọn: **có thể, nhưng chỉ phù hợp với hệ thống nhỏ.** Khi lượng giao dịch lớn hoặc đối tác có SLA khác nhau, nên tách queue và nhóm worker theo từng đối tác.

Điểm quan trọng là **codebase và deployment không nhất thiết phải đi cùng nhau**. Ta có thể viết một project Go duy nhất, nhưng build một binary và chạy nhiều deployment khác nhau:

```text
                         ┌──► vnpay_queue ──► vnpay_worker (10 instances)
payment API ──► router ─┤
                         ├──► momo_queue  ──► momo_worker  (2 instances)
                         └──► zalopay_queue ─► zalopay_worker (1 instance)
```

Mỗi worker chỉ xử lý một đối tác. Sự tách này tạo ra **ranh giới lỗi, tải và triển khai** rõ ràng mà không buộc phải tạo ba repository riêng.

## 1. Chống sập dây chuyền

Giả sử VNPay bị chậm, một request mất 10 giây mới trả lời. MoMo vẫn phản hồi trong 0,2 giây.

Nếu tất cả worker nghe cùng một queue:

```text
shared_queue
├── job VNPay (chậm)
├── job MoMo  (nhanh)
├── job VNPay (chậm)
└── job MoMo  (nhanh)
```

Worker lấy job theo thứ tự và mỗi job có thể chiếm một slot xử lý trong thời gian chờ API bên ngoài. Khi đủ số job VNPay chậm, các worker còn lại có thể bị bận hết, khiến job MoMo phải chờ dù MoMo hoạt động bình thường.

Khi tách queue:

```text
vnpay_queue ──► vnpay_worker ──► VNPay (chậm)
momo_queue  ──► momo_worker  ──► MoMo  (nhanh)
```

Chỉ cụm `vnpay_worker` bị ảnh hưởng. Job MoMo vẫn được xử lý bình thường. Đây là **bulkhead pattern**: chia tài nguyên thành các khoang riêng để sự cố ở một khoang không làm ngập toàn bộ hệ thống.

Tuy nhiên, việc tách queue không tự động giúp mọi thứ an toàn. Nếu ba nhóm worker cùng dùng một database connection pool hoặc một tài nguyên chung, VNPay vẫn có thể làm cạn pool và ảnh hưởng các đối tác khác. Biên giới cần được thiết kế ở cả queue, worker, connection pool và giới hạn tài nguyên của container.

## 2. Scale theo lưu lượng thực tế

Giả sử tỷ lệ giao dịch là:

| Đối tác | Tỷ lệ giao dịch | Số worker khởi đầu |
|---|---:|---:|
| VNPay | 70% | 10 |
| MoMo | 20% | 2 |
| ZaloPay | 10% | 1 |

Nếu dùng chung một worker group, số worker cần tăng để đáp ứng tải VNPay cũng làm tăng toàn bộ process chạy cùng code và các dependency của ba đối tác. Đây là cách scale đơn giản nhưng không hiệu quả:

- Tốn RAM và CPU cho instance không cần thiết.
- Mỗi instance phải tải đủ thư viện, chứng chỉ và cấu hình của cả ba đối tác.
- Không thể điều chỉnh số lượng worker theo từng đối tác.

Khi tách riêng, ta có thể scale độc lập:

```yaml
services:
  vnpay-worker:
    command: ["./payment-worker", "--provider=vnpay"]
    deploy:
      replicas: 10

  momo-worker:
    command: ["./payment-worker", "--provider=momo"]
    deploy:
      replicas: 2

  zalopay-worker:
    command: ["./payment-worker", "--provider=zalopay"]
    deploy:
      replicas: 1
```

Đây là **scale theo tải thực tế**, không phải scale theo kích thước của cả ứng dụng.

## 3. Giới hạn tốc độ riêng cho từng đối tác

Mỗi đối tác có giới hạn riêng:

- VNPay cho phép 100 request/giây.
- MoMo cho phép 40 request/giây.
- ZaloPay cho phép 20 request/giây.

Nếu dùng chung queue và worker, một cấu hình rate limiter chung thường dẫn tới hai lựa chọn xấu:

- Cấu hình theo đối tác ít tải nhất: hệ thống không tận dụng hết khả năng của VNPay.
- Cấu hình theo đối tác tải nhất: MoMo hoặc ZaloPay có thể vượt giới hạn và bị khóa IP.

Tách worker cho phép cấu hình từng nhóm:

| Worker | Prefetch | Rate limit |
|---|---:|---:|
| `vnpay_worker` | 100 | 100 req/s |
| `momo_worker` | 40 | 40 req/s |
| `zalopay_worker` | 20 | 20 req/s |

**Prefetch** là số message worker lấy về trước để xử lý. Đặt prefetch quá cao có thể khiến hàng nghìn job nằm trong RAM của worker, trong khi đối tác bị chậm hoặc sập. Prefetch quá thấp lại làm worker không bận đủ, giảm throughput.

Mỗi đối tác cần một cấu hình riêng dựa trên:

- giới hạn request/giây;
- thời gian phản hồi trung bình;
- số worker;
- dung lượng RAM;
- khả năng retry và backoff.

## 4. Deploy và bảo trì an toàn hơn

Giả sử VNPay thay đổi API hoặc yêu cầu cập nhật chứng thư. Khi worker của ba đối tác nằm trong cùng một deployment:

```text
deploy payment-worker:v2
```

Tất cả đối tác đều nhận code mới cùng lúc. Một lỗi trong tích hợp VNPay có thể làm toàn bộ deployment không khỏe, dù MoMo và ZaloPay không thay đổi.

Khi tách deployment:

```text
deploy vnpay-worker:v2
deploy momo-worker:v1
deploy zalopay-worker:v1
```

Chỉ VNPay được rollout. MoMo và ZaloPay tiếp tục chạy phiên bản cũ và không chịu rủi ro từ thay đổi này.

Lợi ích tương tự khi:

- rollback một đối tác;
- bật feature flag riêng;
- thay đổi dependency hoặc chứng chỉ;
- điều tra log và metric theo từng đối tác;
- áp dụng canary deployment cho một tích hợp.

## Một codebase Go, nhiều chế độ chạy

Không cần ba repository. Có thể dùng một binary duy nhất và đọc provider từ biến môi trường hoặc CLI flag:

```bash
./payment-worker --provider=vnpay
./payment-worker --provider=momo
./payment-worker --provider=zalopay
```

Trong Go, cấu trúc cơ bản có thể như sau:

```go
package main

import (
	"context"
	"flag"
	"log"
)

type Provider interface {
	Process(context.Context, PaymentJob) error
}

func main() {
	providerName := flag.String("provider", "", "payment provider")
	flag.Parse()

	provider, err := NewProvider(*providerName)
	if err != nil {
		log.Fatal(err)
	}

	queueName := *providerName + "_queue"
	if err := RunWorker(context.Background(), queueName, provider); err != nil {
		log.Fatal(err)
	}
}
```

Phần quan trọng là không để một instance tự động đăng ký nhiều provider:

```go
func NewProvider(name string) (Provider, error) {
	switch name {
	case "vnpay":
		return NewVNPayProvider(), nil
	case "momo":
		return NewMoMoProvider(), nil
	case "zalopay":
		return NewZaloPayProvider(), nil
	default:
		return nil, fmt.Errorf("unsupported provider: %q", name)
	}
}
```

Mỗi container chỉ được phép xử lý đúng một queue và một provider. Việc này giúp log, metric và alert cũng có thể phân biệt rõ:

```text
payment.worker.processed{provider=vnpay}
payment.worker.processing_duration{provider=momo}
payment.worker.failed{provider=zalopay}
```

### Docker Compose minh họa

```yaml
services:
  vnpay-worker:
    image: payment-worker:latest
    command: ["./payment-worker", "--provider=vnpay"]
    environment:
      QUEUE_PREFETCH: "100"
      PROVIDER_RPS_LIMIT: "100"

  momo-worker:
    image: payment-worker:latest
    command: ["./payment-worker", "--provider=momo"]
    environment:
      QUEUE_PREFETCH: "40"
      PROVIDER_RPS_LIMIT: "40"

  zalopay-worker:
    image: payment-worker:latest
    command: ["./payment-worker", "--provider=zalopay"]
    environment:
      QUEUE_PREFETCH: "20"
      PROVIDER_RPS_LIMIT: "20"
```

Ba service dùng cùng image và codebase, nhưng có cấu hình, queue và số replica khác nhau.

## Khi nào có thể dùng chung?

Không cần tách ngay từ ngày đầu nếu hệ thống còn nhỏ và các điều kiện sau đều đúng:

- Traffic thấp, chưa có nhu cầu scale riêng.
- Ba đối tác có thời gian phản hồi và giới hạn tương tự.
- Một lỗi của một đối tác vẫn nằm trong mức độ chấp nhận.
- Có timeout, retry, circuit breaker và monitoring đầy đủ.
- Team có thể vận hành một deployment đơn giản.

Trong trường hợp này, một queue và một worker group giúp giảm độ phức tạp. Nhưng nên giữ ranh giới trong code để sau này có thể tách deployment mà không phải viết lại toàn bộ:

```go
type PaymentJob struct {
	Provider string `json:"provider"`
	OrderID  string `json:"order_id"`
	Payload  []byte `json:"payload"`
}
```

Đây là một quyết định vận hành, không phải một quy tắc “đúng hoặc sai” cố định. Khi traffic tăng, một đối tác bị chậm thường xuyên hoặc deploy cần độc lập, lúc đó chi phí của việc tách sẽ thấp hơn chi phí của một outage toàn hệ thống.

Kết luận: **tách worker theo đối tác là một quyết định về vận hành và độ tin cậy, không nhất thiết là quyết định về cấu trúc repository.** Với một codebase Go duy nhất, ta có thể vừa giữ code gọn, vừa tách queue, giới hạn tài nguyên, scale và deploy theo từng cổng thanh toán.
