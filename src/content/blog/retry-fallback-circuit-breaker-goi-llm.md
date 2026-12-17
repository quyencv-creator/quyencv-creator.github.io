---
title: "Retry, fallback, circuit breaker khi gọi LLM và custom model: hệ thống tự phục hồi thế nào khi model chết"
description: "Gọi API LLM hay model tự host thì sớm muộn cũng gặp 429, 503, timeout, GPU hết bộ nhớ. Bài viết đi qua ba cơ chế tự phục hồi: retry đúng lỗi, fallback sang đường khác, circuit breaker để ngừng đập vào chỗ đang hỏng - đặt chúng theo thứ tự nào, và những chỗ LLM khác với gọi API thường."
pubDate: 2026-12-17
tags: [golang, ai, backend, architecture]
draft: true
---

## Tình huống

Một hệ thống hỗ trợ đơn hàng có hai chỗ gọi model:

- **LLM của nhà cung cấp** (gọi qua API) để trả lời khách và tóm tắt ticket.
- **Model tự host** (một model phân loại nhỏ chạy trên GPU nội bộ) để gắn nhãn ticket: hoàn tiền, giao hàng, lỗi thanh toán...

Một buổi tối có khuyến mãi, traffic tăng. Nhà cung cấp LLM bắt đầu trả `429 Too Many Requests`, rồi vài phút sau là `503`. Cùng lúc, model tự host bị chậm vì hàng đợi trên GPU dài ra.

Phiên bản đầu tiên của hệ thống xử lý chuyện này rất "thật thà": lỗi thì retry 3 lần, ngay lập tức. Kết quả:

- Mỗi request lỗi biến thành 4 request. Nhà cung cấp đang quá tải lại bị đập mạnh hơn, nên `429` càng nhiều.
- Request treo đến 60 giây (timeout mặc định của HTTP client), worker bị giữ hết, hàng đợi phía sau dồn lại.
- Khách nhìn thấy spinner quay mãi, rồi một lỗi chung chung.

Không có gì sập hẳn, nhưng mọi thứ chậm dần đến mức không dùng được. Đây là kiểu sự cố mà retry, fallback và circuit breaker sinh ra để xử lý - với điều kiện đặt đúng chỗ.

## Vì sao gọi LLM khó hơn gọi API thường

Cùng là HTTP call, nhưng gọi model có vài đặc điểm làm các công thức quen thuộc phải chỉnh lại:

- **Chậm và dao động mạnh.** Một API thường trả trong vài chục ms. Một lần gọi LLM có thể mất 1 giây hoặc 30 giây tùy độ dài câu trả lời. Đặt timeout cố định rất khó.
- **Tốn tiền theo token.** Retry một lần gọi dài là trả tiền hai lần. Retry vô tội vạ hiện ngay lên hóa đơn.
- **Rate limit theo nhiều chiều.** Không chỉ số request mỗi phút mà còn số token mỗi phút. Một prompt dài có thể ăn hết quota của cả chục prompt ngắn.
- **Có loại lỗi "thành công nhưng sai".** HTTP 200 nhưng JSON hỏng, thiếu field, hoặc model từ chối trả lời. Với API thường không có loại lỗi này.
- **Model tự host có lỗi riêng.** GPU hết bộ nhớ, model đang load lại (cold start), hàng đợi đầy. Những lỗi này thường đi theo đợt chứ không lẻ tẻ.

Vì vậy không thể bê nguyên thư viện retry dùng cho API thanh toán sang đây.

## Bức tranh tổng thể: thứ tự các lớp

Trước khi đi vào từng cơ chế, đây là thứ tự mình đặt chúng quanh một lần gọi model:

```
request của user
  └─ deadline tổng (vd. 20s cho cả luồng)
       └─ fallback chain: model chính → model dự phòng → câu trả lời dự phòng
            └─ với MỖI model: circuit breaker
                 └─ retry (có backoff, có giới hạn)
                      └─ timeout cho từng lần gọi
                           └─ gọi API / model
```

Đọc từ trong ra ngoài:

1. Mỗi lần gọi có **timeout** riêng.
2. Lỗi tạm thời thì **retry** vài lần, có chờ.
3. Model lỗi liên tục thì **circuit breaker** mở, không gọi nữa.
4. Model không dùng được (breaker mở, hoặc retry hết lượt) thì **fallback** sang đường khác.
5. Tất cả nằm trong một **deadline tổng**: hết giờ thì dừng, dù còn đường nào chưa thử.

Thứ tự này quan trọng. Ví dụ nếu đặt retry bên ngoài circuit breaker, khi breaker mở, retry sẽ liên tục hỏi breaker rồi nhận lỗi ngay - vô ích. Nếu đặt fallback bên trong retry, mỗi lần retry lại chạy cả chuỗi fallback - tốn gấp nhiều lần.

## Retry: chỉ retry đúng lỗi, và có chờ

### Lỗi nào nên retry

Câu hỏi đầu tiên không phải "retry mấy lần" mà là "lỗi này retry có ích không". Nếu gọi lại lần nữa vẫn chắc chắn lỗi y hệt thì retry chỉ tốn tiền.

| Lỗi | Retry? | Lý do |
|---|---|---|
| `429` rate limit | Có, nhưng chờ theo `Retry-After` | Quota sẽ hồi sau một lúc |
| `500`, `502`, `503`, `504` | Có | Thường là lỗi tạm thời phía server |
| Timeout, mất kết nối | Có, cẩn thận | Có thể request đã được xử lý xong |
| `400` prompt sai định dạng | Không | Gửi lại y nguyên vẫn sai |
| Vượt context length | Không | Phải cắt bớt input, không phải gọi lại |
| `401`, `403` | Không | Sai key, cần người sửa |
| Bị chặn bởi bộ lọc nội dung | Không (cùng model) | Cùng prompt sẽ bị chặn tiếp |
| JSON trả về hỏng | Có thể, 1 lần | Lấy mẫu lại có thể ra kết quả đúng |
| Model tự host: GPU hết bộ nhớ, đang load | Có, chờ lâu hơn | Thường hồi sau vài giây đến vài chục giây |

Dòng "JSON trả về hỏng" là riêng của LLM: lỗi nằm ở nội dung chứ không ở giao thức. Retry một lần là hợp lý vì model có tính ngẫu nhiên. Retry nhiều lần thì không, vì nếu prompt có vấn đề thì lần nào cũng hỏng.

Trong code, việc đầu tiên là phân loại lỗi thành một kiểu chung, để các lớp phía trên không phải biết chi tiết của từng nhà cung cấp:

```go
type ErrKind int

const (
    ErrRetryable    ErrKind = iota // 5xx, timeout, mất kết nối
    ErrRateLimited                 // 429, kèm thời gian chờ
    ErrBadOutput                   // 200 nhưng output không parse được
    ErrPermanent                   // 400, 401, vượt context...
)

type ModelError struct {
    Kind       ErrKind
    RetryAfter time.Duration
    Err        error
}
```

### Chờ bao lâu giữa các lần

Retry ngay lập tức là lý do chính khiến sự cố ở đầu bài tệ hơn. Cách chuẩn là **exponential backoff có jitter**: lần sau chờ lâu gấp đôi lần trước, cộng thêm một khoảng ngẫu nhiên.

```go
func backoff(attempt int) time.Duration {
    base := 500 * time.Millisecond
    max := 8 * time.Second
    d := base << attempt // 0.5s, 1s, 2s, 4s...
    if d > max {
        d = max
    }
    return time.Duration(rand.Int63n(int64(d))) // jitter: chờ ngẫu nhiên trong [0, d)
}
```

Jitter quan trọng hơn nhiều người nghĩ. Khi nhà cung cấp lỗi, hàng trăm request cùng lỗi một lúc. Không có jitter, tất cả cùng chờ đúng 1 giây rồi cùng retry một lúc, tạo ra một đợt tấn công mới đúng lúc server đang cố hồi.

Với `429`, nếu response có header `Retry-After` thì dùng nó thay vì tự tính. Nhà cung cấp biết rõ hơn mình khi nào quota hồi.

### Retry có giới hạn ở nhiều cấp

Giới hạn số lần retry cho mỗi request (2–3 lần) là chưa đủ. Khi cả nhà cung cấp đang lỗi, mỗi request đều retry đủ 3 lần, và tổng lượng request vẫn nhân lên gấp 3–4.

Thêm một **retry budget** chung cho cả service: retry chỉ được chiếm tối đa một tỷ lệ nhỏ so với request gốc, ví dụ 10–20%. Vượt ngưỡng thì request lỗi đi thẳng sang fallback, không retry nữa. Retry budget giúp retry làm đúng việc của nó - vá các lỗi lẻ tẻ - chứ không trở thành thứ khuếch đại sự cố.

### Timeout và retry phải tính chung

Một lỗi hay gặp: timeout mỗi lần 30 giây, retry 3 lần, vậy là user có thể chờ 2 phút. Không ai chờ chừng đó.

Cách làm là đặt **deadline tổng** cho cả request ở ngoài cùng (truyền qua `context`), và trước mỗi lần retry kiểm tra xem còn đủ thời gian không:

```go
for attempt := 0; attempt < maxAttempts; attempt++ {
    callCtx, cancel := context.WithTimeout(ctx, perCallTimeout)
    resp, err := client.Complete(callCtx, req)
    cancel()
    if err == nil {
        return resp, nil
    }
    var me *ModelError
    if !errors.As(err, &me) || me.Kind == ErrPermanent {
        return nil, err
    }
    wait := backoff(attempt)
    if me.Kind == ErrRateLimited && me.RetryAfter > 0 {
        wait = me.RetryAfter
    }
    // Không đủ thời gian cho lần sau thì dừng, nhường chỗ cho fallback.
    if deadline, ok := ctx.Deadline(); ok && time.Until(deadline) < wait+minUsefulCall {
        return nil, err
    }
    select {
    case <-time.After(wait):
    case <-ctx.Done():
        return nil, ctx.Err()
    }
}
```

Với LLM, timeout cho mỗi lần gọi nên đặt theo **thời gian ra token đầu tiên** nếu dùng streaming, thay vì thời gian cả câu trả lời. Một câu trả lời dài 20 giây là bình thường; 10 giây mà chưa có token nào mới là bất thường.

### Retry khi model có gọi tool

Nếu LLM đang ở giữa một luồng agent và đã gọi tool có tác dụng phụ (tạo ticket, hoàn tiền), retry cả luồng có thể làm hành động đó chạy hai lần. Hai cách xử lý:

- Retry ở mức **từng lần gọi model**, không retry cả luồng agent.
- Tool có tác dụng phụ phải nhận **idempotency key**, để gọi lại với cùng key thì hệ thống nhận ra và không làm lại.

Chuyện này mình đã viết kỹ hơn trong bài về [multi-step tool orchestration](/blog/multi-step-tool-orchestration-ai-agent/).

## Fallback: có đường khác khi đường chính hỏng

Retry giải quyết lỗi tạm thời trên cùng một đường. Fallback giải quyết trường hợp đường đó không dùng được trong một lúc.

### Chuỗi fallback cho từng loại việc

Không có một chuỗi fallback chung cho cả hệ thống. Mỗi loại việc có chuỗi riêng, tùy việc đó chịu được chất lượng thấp hơn tới đâu.

**Trả lời khách (LLM):**

1. Model chính của nhà cung cấp A.
2. Model tương đương của nhà cung cấp B (khác hạ tầng, nên ít khi lỗi cùng lúc).
3. Model nhỏ hơn, rẻ hơn - câu trả lời ngắn và đơn giản hơn nhưng vẫn đúng.
4. Câu trả lời soạn sẵn: "Hệ thống đang bận, yêu cầu của bạn đã được ghi nhận, nhân viên sẽ phản hồi trong X phút" và tạo ticket cho người xử lý.

**Phân loại ticket (model tự host):**

1. Model phân loại trên GPU.
2. Bản sao model chạy trên CPU - chậm hơn nhiều nhưng không phụ thuộc GPU.
3. Luật đơn giản theo từ khóa ("hoàn tiền", "chưa nhận hàng"...).
4. Gắn nhãn "chưa phân loại", đẩy vào hàng đợi xử lý lại sau.

Bước cuối của mỗi chuỗi luôn là một thứ **không thể lỗi**: câu trả lời tĩnh, hoặc ghi lại để xử lý sau. Nếu bước cuối cũng là một lần gọi mạng thì chuỗi fallback vẫn có thể sập toàn bộ.

### Những bẫy khi fallback sang model khác

Fallback giữa các model nghe đơn giản, nhưng có vài chỗ hay bị bỏ qua:

- **Prompt không chuyển 1-1 được.** Prompt được tinh chỉnh cho model A có thể cho kết quả kém hơn trên model B. Mỗi model trong chuỗi cần prompt riêng, và phải được kiểm thử với bộ eval, không chỉ chạy thử vài câu.
- **Định dạng output khác nhau.** Cách khai báo tool, cách trả JSON giữa các nhà cung cấp khác nhau. Lớp gọi model nên trả về một kiểu dữ liệu chung, chuyển đổi bên trong adapter của từng nhà cung cấp.
- **Context window khác nhau.** Model dự phòng nhỏ hơn có thể không chứa nổi prompt dài. Cần bước cắt bớt input trước khi gửi.
- **Dữ liệu đi qua nhà cung cấp khác.** Nếu có ràng buộc dữ liệu khách hàng chỉ được gửi tới một nhà cung cấp, fallback sang nhà cung cấp B có thể vi phạm. Chuyện này phải được quyết định trước, không phải phát hiện lúc sự cố.

### Ghi lại là đã fallback

Mỗi response nên mang theo thông tin nó đến từ đâu: model nào, bước thứ mấy trong chuỗi. Hai lý do:

- Theo dõi tỷ lệ fallback. Nếu 30% request đang đi qua model dự phòng mà không ai biết, chất lượng đang giảm âm thầm.
- Với câu trả lời từ model nhỏ hơn, có thể quyết định không cache, hoặc đánh dấu để kiểm tra lại.

Phần chọn model theo độ khó của câu hỏi (routing) và fallback khi model lỗi có liên quan chặt với nhau, mình đã viết riêng trong bài [model routing và fallback cho AI agent](/blog/model-routing-fallback-ai-agent/).

## Circuit breaker: ngừng gọi vào chỗ đang hỏng

### Vấn đề mà retry và fallback chưa giải quyết

Giả sử nhà cung cấp A sập hoàn toàn trong 10 phút. Có retry và fallback, mỗi request vẫn sẽ:

1. Gọi A, chờ timeout (vài giây).
2. Retry A thêm 2 lần, mỗi lần lại chờ.
3. Cuối cùng mới fallback sang B.

Mỗi request mất thêm cả chục giây chỉ để xác nhận lại một điều đã biết: A đang chết. Circuit breaker nhớ điều đó giúp mình.

### Ba trạng thái

- **Đóng (closed):** bình thường, request đi qua. Breaker đếm lỗi trong một cửa sổ thời gian gần nhất.
- **Mở (open):** tỷ lệ lỗi vượt ngưỡng, breaker mở. Mọi request bị từ chối ngay, không gọi model, đi thẳng sang fallback. Mất vài micro giây thay vì cả chục giây.
- **Nửa mở (half-open):** sau một khoảng chờ, breaker cho vài request "thăm dò" đi qua. Thành công thì đóng lại, lỗi thì mở tiếp.

```
          lỗi vượt ngưỡng
 ĐÓNG ─────────────────────▶ MỞ
   ▲                          │
   │ thăm dò ok               │ hết thời gian chờ
   │                          ▼
   └──────────────────── NỬA MỞ
          thăm dò lỗi ──▶ quay lại MỞ
```

Trong Go có sẵn thư viện như `sony/gobreaker`, không cần tự viết. Phần cần suy nghĩ là cấu hình.

### Breaker cho từng cái gì

Breaker phải gắn với **đơn vị hỏng cùng nhau**. Với LLM, đó thường là cặp (nhà cung cấp, model), có khi tách theo cả region:

- Một breaker chung cho cả nhà cung cấp A thì khi một model của A lỗi, các model khác của A cũng bị chặn oan.
- Một breaker cho mỗi request thì chẳng nhớ được gì.

Với model tự host, breaker gắn theo **từng deployment** (nhóm GPU chạy model đó). Nếu có nhiều bản sao sau load balancer thì cân nhắc breaker theo từng bản sao, để một máy GPU lỗi không kéo cả cụm bị chặn.

### Đếm cái gì là lỗi

Đây là chỗ khác biệt nhất so với API thường:

- **Lỗi của người gọi không tính.** `400` vì prompt sai, vượt context length là lỗi ở phía mình. Đếm chúng vào breaker thì một bug ở client có thể chặn mất model đang khỏe.
- **Chậm cũng là lỗi.** Model trả lời được nhưng mất gấp 5 lần bình thường thì về phía user vẫn là hỏng. Nên đếm cả các lần gọi vượt ngưỡng latency.
- **`429` nên tách riêng.** Rate limit nghĩa là model vẫn khỏe, chỉ là mình đang gọi quá nhiều. Cách xử lý hợp lý hơn là giảm tốc độ gửi (hàng đợi, giới hạn đồng thời) thay vì mở breaker hoàn toàn.
- **Output hỏng có thể tính.** Nếu đột nhiên tỷ lệ JSON hỏng tăng vọt (nhà cung cấp đổi phiên bản model chẳng hạn), đó cũng là một kiểu sự cố. Đếm riêng chỉ số này và cảnh báo, có thể cho nó góp phần mở breaker.

### Ngưỡng và cửa sổ

Không có con số chuẩn, nhưng một cấu hình khởi đầu hợp lý (con số minh họa, cần chỉnh theo traffic thật):

- Cửa sổ đếm: 30–60 giây gần nhất.
- Chỉ xét khi có đủ số request tối thiểu trong cửa sổ (ví dụ 20), để 2 lỗi trên 3 request lúc vắng không làm breaker mở.
- Mở khi tỷ lệ lỗi vượt 50%.
- Thời gian mở trước khi thăm dò: 15–30 giây với API nhà cung cấp. Với model tự host đang load lại, có thể cần lâu hơn.
- Nửa mở: cho 1–3 request thăm dò.

Hai lỗi cấu hình hay gặp: ngưỡng quá nhạy khiến breaker bật tắt liên tục, và thời gian mở quá ngắn khiến model đang hồi bị đập lại ngay.

## Riêng cho model tự host: tự bảo vệ phía server

Với model của nhà cung cấp, họ tự lo bảo vệ server. Với model tự host, mình là nhà cung cấp, nên cần thêm các lớp ở phía server - không chỉ ở phía client gọi:

- **Giới hạn hàng đợi (load shedding).** Hàng đợi trên GPU đầy thì từ chối ngay request mới bằng `503` kèm `Retry-After`, thay vì nhận vào rồi để chờ đến timeout. Request bị từ chối nhanh còn kịp fallback; request chờ 30 giây rồi timeout thì không.
- **Health check thật.** Endpoint health check nên chạy thử một lần suy luận nhỏ, không chỉ trả `200 OK`. Server sống mà model chưa load xong hoặc GPU lỗi thì vẫn là không phục vụ được.
- **Cold start.** Khi scale thêm máy GPU, model mất thời gian load. Chưa load xong thì không nhận traffic. Nếu không, các request đầu tiên vào máy mới đều timeout, và breaker phía client mở oan.
- **Batch và timeout phía server.** Nếu server gom request thành batch để tận dụng GPU, request nằm trong batch quá lâu nên bị huỷ phía server, khớp với timeout phía client. Client đã bỏ đi rồi mà GPU vẫn tính tiếp là lãng phí.

Phần scale worker khi traffic tăng đột biến có nhiều điểm tương tự, mình viết trong bài [scale API và worker khi traffic tăng đột biến](/blog/scale-api-worker-go-traffic-tang-dot-bien/).

## Ghép lại: một lần gọi đi qua những gì

Quay lại buổi tối khuyến mãi ở đầu bài, với đủ các lớp:

1. Request trả lời khách vào, deadline tổng 20 giây.
2. Breaker của nhà cung cấp A đang mở (đã có nhiều `503` trong phút vừa qua) → bỏ qua A ngay, không tốn thời gian.
3. Sang nhà cung cấp B. Lần gọi đầu nhận `429` với `Retry-After: 2s`. Retry budget còn, deadline còn đủ → chờ 2 giây, gọi lại, thành công.
4. Response được đánh dấu "từ nhà cung cấp B, bước 2", tỷ lệ fallback trên dashboard tăng, cảnh báo gửi tới người trực.
5. Song song, ticket cần phân loại. GPU đang quá tải nên server model từ chối ngay bằng `503` → client không retry vì server báo hàng đợi đầy và retry budget gần hết → fallback sang luật từ khóa, gắn nhãn "hoàn tiền", đánh dấu cần phân loại lại khi GPU rảnh.

User nhận câu trả lời sau khoảng 4 giây thay vì spinner quay mãi. Không ai phải can thiệp tay. Khi nhà cung cấp A hồi, breaker thăm dò thành công và tự đóng lại.

## Đo cái gì để biết cơ chế đang chạy đúng

Cơ chế tự phục hồi tốt đến mức nào thì cũng có thể đang che giấu sự cố. Cần theo dõi ít nhất:

- **Tỷ lệ retry** theo từng model, và retry budget còn bao nhiêu.
- **Trạng thái breaker** của từng model theo thời gian - mở lúc nào, bao lâu.
- **Tỷ lệ request đi qua từng bước fallback.** Bước cuối (câu trả lời soạn sẵn) tăng là dấu hiệu user đang nhận trải nghiệm kém.
- **Latency p95/p99 tính cả retry và fallback**, không chỉ latency của từng lần gọi model.
- **Chi phí token tăng thêm vì retry.**

Phần tracing từng lần gọi model trong luồng agent mình đã viết trong bài [eval và tracing cho AI agent](/blog/eval-va-tracing-ai-agent/).

Ba cơ chế này không thay thế nhau. Thiếu retry thì lỗi lẻ tẻ cũng thành lỗi với user. Thiếu fallback thì retry hết lượt là hết đường. Thiếu circuit breaker thì mỗi request đều trả giá cho việc phát hiện lại một sự cố đã rõ.
