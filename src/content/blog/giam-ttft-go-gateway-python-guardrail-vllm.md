---
title: "Chữ đầu tiên hiện ra quá chậm: tìm và gỡ độ trễ TTFT qua Go gateway, Python guardrail và vLLM"
description: "Một AI assistant doanh nghiệp gồm Go gateway, dịch vụ guardrail Python lọc dữ liệu nhạy cảm và vLLM trả lời dạng streaming. Người dùng phàn nàn phải chờ lâu mới thấy chữ đầu tiên, nhất là lúc đông người. Bài viết đi qua từng tầng: thời gian mất ở đâu, đo thế nào, và sửa ra sao."
pubDate: 2026-12-17
tags: [golang, ai, backend, architecture]
draft: false
---

## Hệ thống và lời phàn nàn

Team xây một AI assistant nội bộ cho doanh nghiệp. Luồng một câu hỏi đi như sau:

```
Trình duyệt
   │  (SSE: nhận chữ dần dần)
   ▼
Go API gateway ── xác thực, giới hạn lượng gọi
   │
   ▼
Python FastAPI ── guardrail: tìm và che dữ liệu nhạy cảm (PII)
   │
   ▼
vLLM ── chạy model, trả về từng chữ
```

Câu trả lời được **stream**: chữ hiện ra dần dần, giống ChatGPT. Người dùng không than câu trả lời dài, họ than là **bấm gửi xong phải chờ quá lâu mới thấy chữ đầu tiên**. Lúc vắng thì tạm được, giờ cao điểm thì chờ rất lâu.

Thời gian từ lúc bấm gửi đến lúc thấy chữ đầu tiên gọi là **TTFT (Time To First Token)**. Với giao diện chat, đây là con số người dùng cảm nhận rõ nhất: chờ 1 giây rồi chữ chạy đều thì thấy nhanh, chờ 8 giây mới có chữ thì thấy hỏng, dù tổng thời gian trả lời như nhau.

## Bước 0: đo trước, đừng đoán

TTFT là tổng thời gian của mọi thứ xảy ra **trước** chữ đầu tiên, cộng dồn qua cả ba tầng:

```
TTFT = mạng tới gateway
     + gateway xử lý (xác thực, giới hạn...)
     + gọi sang Python + guardrail chạy
     + gọi sang vLLM + chờ hàng đợi trong vLLM
     + vLLM đọc hết câu hỏi (prefill) và sinh chữ đầu tiên
     + chữ đó đi ngược về qua Python, qua Go, tới trình duyệt
```

Sửa mù thì dễ tối ưu nhầm chỗ. Việc đầu tiên là gắn tracing (OpenTelemetry) với một mốc thời gian ở mỗi điểm chuyển tầng, cùng một trace ID đi xuyên cả ba dịch vụ:

- `gateway.received` - gateway nhận request.
- `guardrail.start` / `guardrail.done` - guardrail chạy bao lâu.
- `vllm.sent` - gửi sang vLLM.
- `vllm.first_token` - nhận chữ đầu tiên từ vLLM.
- `gateway.first_byte_flushed` - đẩy chữ đầu tiên ra trình duyệt.

Thêm hai chỉ số có sẵn của vLLM ở trang `/metrics`: biểu đồ TTFT tính riêng bên trong vLLM, và **số request đang chờ trong hàng đợi**. Tên chính xác của từng chỉ số đổi theo phiên bản vLLM, nên xem thẳng trang `/metrics` của bản đang dùng.

Có các mốc này, câu hỏi "chậm ở đâu" có câu trả lời bằng số. Bảng dưới là các nguyên nhân hay gặp, theo từng tầng.

## Tầng 1: Go gateway - thường không chậm, nhưng hay "giữ chữ lại"

Go hiếm khi là nút thắt về tốc độ xử lý. Vấn đề hay gặp ở gateway là chữ đã có rồi mà **bị giữ lại không gửi đi ngay**.

### Bộ đệm nuốt mất streaming

Khi chuyển tiếp SSE, nếu không chủ động đẩy dữ liệu đi, Go sẽ gom vào bộ đệm đến khi đủ một khối mới gửi. Với người dùng, chữ đầu tiên bị giữ lại cùng vài chục chữ sau, và TTFT tăng vô lý dù vLLM đã trả rất nhanh.

Với `httputil.ReverseProxy`, chỉ cần một dòng:

```go
proxy := httputil.NewSingleHostReverseProxy(target)
proxy.FlushInterval = -1 // có chữ nào đẩy chữ đó, không gom
```

Nếu tự viết vòng đọc stream thì phải gọi `Flush()` sau mỗi lần ghi:

```go
flusher := w.(http.Flusher)
for chunk := range tokens {
    fmt.Fprintf(w, "data: %s\n\n", chunk)
    flusher.Flush() // gửi ngay, không chờ bộ đệm đầy
}
```

Và đừng quên các tầng phía trước Go: Nginx, load balancer của cloud, CDN cũng có bộ đệm riêng. Nginx cần `proxy_buffering off` (hoặc header `X-Accel-Buffering: no`), nếu không mọi công sức phía sau đều vô nghĩa.

### Mở kết nối mới cho mỗi request

Tạo `http.Client` mới cho mỗi request, hoặc để mặc định số kết nối giữ sẵn quá ít, thì mỗi câu hỏi phải bắt tay TCP (và TLS nếu có) lại từ đầu. Lúc vắng thì không thấy, lúc đông thì cộng dồn.

Dùng một client chung, giữ sẵn kết nối:

```go
var upstream = &http.Client{
    Transport: &http.Transport{
        MaxIdleConnsPerHost: 200,             // mặc định chỉ 2: lúc đông sẽ phải mở kết nối mới liên tục
        IdleConnTimeout:     90 * time.Second,
    },
    // Không đặt Timeout tổng ở đây: nó sẽ cắt ngang câu trả lời stream dài.
}
```

### Việc phụ chặn đường chính

Ghi log đồng bộ vào database, gọi dịch vụ phân quyền mỗi lần không có cache, đếm usage ghi thẳng vào Postgres... Mỗi việc vài chục ms, nằm trước chữ đầu tiên. Những việc không cần cho câu trả lời thì làm sau, chạy nền: đếm usage có thể gom lại rồi ghi theo đợt.

## Tầng 2: Python guardrail - nghi phạm chính lúc đông người

Đây thường là chỗ đáng ngờ nhất, vì hai lý do: guardrail chạy **trước** khi model bắt đầu, nên mọi giây ở đây đều cộng thẳng vào TTFT; và Python xử lý nhiều việc cùng lúc kém hơn Go nếu viết không cẩn thận.

### Chặn event loop

FastAPI chạy trên một event loop. Nếu hàm `async def` bên trong gọi việc nặng CPU (chạy model nhận diện tên, địa chỉ, số CMND) hoặc thư viện I/O không phải async, **cả tiến trình đứng lại**, mọi request khác phải chờ. Lúc vắng không thấy; lúc 50 người cùng hỏi thì xếp hàng một người một.

```python
# Sai: việc nặng CPU trong async def -> chặn mọi request khác
@app.post("/check")
async def check(req: Req):
    return pii_model.detect(req.text)

# Đỡ hơn: đẩy việc nặng ra thread/process riêng
@app.post("/check")
async def check(req: Req):
    return await run_in_threadpool(pii_model.detect, req.text)
```

Với việc nặng CPU thật, thread vẫn bị giới hạn bởi GIL. Cách chắc chắn hơn là chạy nhiều process (nhiều worker Uvicorn/Gunicorn), hoặc tách phần model nhận diện ra một dịch vụ riêng chạy trên GPU/batch.

### Guardrail làm quá nhiều việc

Chạy cả một model NER cho mọi câu hỏi là đắt. Phần lớn dữ liệu nhạy cảm có dạng cố định - số điện thoại, email, số tài khoản, số CMND - và **regex bắt được trong vài micro giây**.

Thiết kế hai lớp:

1. Regex cho các mẫu cố định: luôn chạy, rất nhanh.
2. Model NER (tên người, địa chỉ): chỉ chạy khi cần - ví dụ câu hỏi dài, hoặc thuộc nhóm dữ liệu nhạy cảm theo chính sách.

Ngoài ra kiểm tra những thứ đơn giản: model NER có bị **nạp lại mỗi request** không (phải nạp một lần lúc khởi động), số worker có quá ít so với lượng người dùng không.

### Python đứng giữa đường stream

Đây là vấn đề kiến trúc, không chỉ là code. Trong sơ đồ ban đầu, câu trả lời từ vLLM đi ngược qua Python rồi mới qua Go. Python phải giữ hàng trăm kết nối stream mở cùng lúc, mỗi chữ thêm một chặng - và nếu event loop bị chặn như trên, stream của mọi người cùng khựng lại.

Hướng sửa: **đưa Python ra khỏi đường stream**. Guardrail chỉ làm đúng một việc: nhận câu hỏi, trả về câu hỏi đã che dữ liệu nhạy cảm. Sau đó Go gọi thẳng vLLM và tự chuyển tiếp stream.

```
Trước:  Go ──▶ Python ──▶ vLLM          (stream đi ngược qua 2 chặng)
                 ◀── stream ──◀

Sau:    Go ──▶ Python (kiểm tra, trả kết quả, xong)
        Go ──▶ vLLM                      (stream đi thẳng về Go)
           ◀── stream ──◀
```

Go giữ hàng nghìn kết nối stream mở với goroutine rất nhẹ - việc này hợp với Go hơn là Python.

Gọi Go → Python có thể dùng gRPC thay HTTP/JSON để giảm chi phí kết nối và đóng gói dữ liệu. Nhưng thường thì bỏ Python khỏi đường stream và gỡ chỗ chặn event loop mang lại nhiều hơn nhiều so với đổi giao thức.

### Kiểm tra phần trả lời (output guardrail)

Nếu cũng phải lọc dữ liệu nhạy cảm trong **câu trả lời**, đừng chờ model trả xong hết rồi mới kiểm tra - như vậy là bỏ luôn streaming. Kiểm tra theo từng đoạn nhỏ: giữ lại vài chục ký tự cuối (đủ để không cắt đôi một số điện thoại), kiểm tra bằng regex, rồi mới đẩy ra. Phần này nên làm trong Go cho gọn, vì Go đang cầm stream.

## Tầng 3: vLLM - nơi thời gian bị nuốt nhiều nhất khi đông người

Lúc vắng, vLLM thường trả chữ đầu tiên rất nhanh. Lúc đông, TTFT tăng vọt chủ yếu vì hai chuyện: **xếp hàng** và **đọc câu hỏi dài**.

### Xếp hàng vì hết chỗ

vLLM xử lý nhiều người cùng lúc bằng cách gom họ vào chung một lượt chạy trên GPU. Nhưng mỗi người chiếm một phần bộ nhớ KV cache - "trí nhớ ngắn hạn" của model (giải thích kỹ trong bài [tự host LLM bằng vLLM](/blog/tu-host-llm-voi-vllm/)). Khi KV cache đầy, người mới phải đứng chờ đến khi có người khác xong.

Dấu hiệu: chỉ số số request đang chờ trong vLLM tăng, mức dùng KV cache sát 100%.

Cách xử lý, từ rẻ đến đắt:

- **Giảm `--max-model-len`** nếu thực tế không ai gửi câu hỏi dài đến thế. Mỗi người chiếm ít chỗ hơn, phục vụ được nhiều người hơn.
- **Dùng bản model nén** (FP8, AWQ): model nhỏ hơn, còn nhiều VRAM hơn cho KV cache.
- **Thêm GPU / thêm bản sao vLLM** sau load balancer khi đã tối ưu hết.

### Đọc câu hỏi dài (prefill)

Trước khi sinh chữ đầu tiên, model phải "đọc" toàn bộ đầu vào. Bước này gọi là **prefill**, và tốn thời gian tỷ lệ với độ dài đầu vào. Với AI assistant doanh nghiệp, đầu vào thường rất dài:

- System prompt dài: quy tắc, giọng văn, hướng dẫn dùng tool.
- Tài liệu tìm được từ kho nội bộ (RAG), có khi vài nghìn chữ.
- Lịch sử hội thoại.

Câu hỏi của người dùng có khi chỉ một dòng, nhưng model phải đọc cả chục nghìn token trước khi trả lời.

Ba cách giảm:

- **Bật prefix caching** (`--enable-prefix-caching`; ở các bản vLLM mới có thể đã bật mặc định - cần kiểm tra theo phiên bản). Phần đầu giống nhau giữa các request - system prompt - chỉ phải đọc một lần, những lần sau dùng lại. Để tận dụng được, **đặt phần cố định lên đầu, phần thay đổi xuống cuối**: system prompt → tài liệu → lịch sử → câu hỏi. Chèn ngày giờ hay tên người dùng vào đầu system prompt là phá mất cache.
- **Cắt bớt đầu vào.** Lấy 3 đoạn tài liệu liên quan nhất thay vì 10. Tóm tắt lịch sử hội thoại cũ thay vì gửi nguyên văn.
- **Chunked prefill.** Khi có một người gửi tài liệu rất dài, vLLM chia việc đọc thành nhiều phần, xen kẽ với việc sinh chữ cho người khác, để một người không làm cả hàng đứng lại. Tính năng này cũng đã bật mặc định ở nhiều phiên bản gần đây; điều chỉnh qua `--max-num-batched-tokens`.

### Model to hơn mức cần

Model càng to thì prefill càng chậm. Nếu một model nhỏ hơn trả lời đạt yêu cầu với phần lớn câu hỏi, có thể chuyển câu dễ sang model nhỏ, giữ model lớn cho câu khó - chuyện này mình viết trong bài [model routing và fallback](/blog/model-routing-fallback-ai-agent/).

## Thiết kế lại: luồng sau khi tối ưu

Gom các thay đổi trên, luồng mới:

```
Trình duyệt
   │  SSE, không qua bộ đệm nào (Nginx/LB đã tắt buffering)
   ▼
Go gateway
   │ 1. Xác thực bằng cache trong bộ nhớ, không gọi DB mỗi lần
   │ 2. Song song:
   │      ├─ gọi guardrail (gRPC hoặc HTTP giữ kết nối sẵn)
   │      └─ tìm tài liệu liên quan (RAG)
   │ 3. Ghép prompt: phần cố định ở đầu để tận dụng prefix cache
   │ 4. Gọi thẳng vLLM, đẩy từng chữ ra trình duyệt ngay khi nhận
   │ 5. Lọc output theo từng đoạn nhỏ, ghi log/usage ở nền
   ▼
vLLM (prefix caching, max-model-len vừa đủ, nhiều bản sao khi cần)
```

Chỗ đáng chú ý là bước 2: guardrail và tìm tài liệu không phụ thuộc nhau, nên chạy **cùng lúc** thay vì nối tiếp. Trong Go chỉ là hai goroutine:

```go
g, ctx := errgroup.WithContext(ctx)
var clean string
var docs []Doc

g.Go(func() (err error) { clean, err = guardrail.Check(ctx, question); return })
g.Go(func() (err error) { docs, err = search.Find(ctx, question); return })

if err := g.Wait(); err != nil {
    return err
}
```

Một điểm cần cân nhắc: tìm tài liệu bằng câu hỏi **chưa** che dữ liệu nhạy cảm. Nếu chính sách không cho phép dữ liệu thô đi vào hệ thống tìm kiếm, thì phải giữ thứ tự nối tiếp và chấp nhận chậm hơn. Đây là quyết định của chính sách dữ liệu, không phải của kỹ thuật.

## Khi quá đông: thà báo sớm còn hơn bắt chờ

Tối ưu đến đâu thì GPU vẫn có giới hạn. Khi hàng đợi trong vLLM dài quá một ngưỡng, gateway nên:

- **Từ chối sớm** với thông báo rõ ràng ("hệ thống đang bận, thử lại sau ít phút"), thay vì để người dùng nhìn màn hình trống 30 giây.
- **Ưu tiên** theo loại người dùng hoặc loại việc nếu cần - câu hỏi từ màn hình chat trực tiếp ưu tiên hơn việc tóm tắt chạy nền.
- **Chuyển sang đường dự phòng** - model nhỏ hơn hoặc nhà cung cấp khác, nếu chính sách dữ liệu cho phép. Chi tiết trong bài [retry, fallback, circuit breaker](/blog/retry-fallback-circuit-breaker-goi-llm/).

Cùng lúc, hiển thị ngay một tín hiệu trên giao diện ("đang tìm tài liệu...", "đang soạn câu trả lời...") qua chính kết nối SSE. Không giảm TTFT thật, nhưng người dùng biết hệ thống đang làm việc chứ không treo.

## Thứ tự nên làm

Nếu phải chọn làm gì trước, mình đi theo thứ tự công sức thấp, hiệu quả cao:

1. **Gắn tracing theo từng tầng** - không có số liệu thì mọi việc sau đều là đoán.
2. **Kiểm tra bộ đệm** ở Go, Nginx, load balancer - sửa vài dòng cấu hình, thường thấy hiệu quả ngay.
3. **Gỡ chỗ chặn event loop trong Python** và thêm lớp regex trước NER.
4. **Sắp lại prompt để dùng được prefix cache**, cắt bớt tài liệu thừa.
5. **Đưa Python ra khỏi đường stream**, chạy guardrail song song với tìm tài liệu.
6. **Chỉnh tham số vLLM, nén model, thêm GPU** - đắt nhất, làm sau khi các bước trên đã vắt hết.

Phần lớn TTFT cao lúc đông người không đến từ việc model "nghĩ chậm", mà từ việc request phải **chờ** ở đâu đó trên đường đi - chờ bộ đệm, chờ event loop, chờ hàng đợi GPU, chờ đọc một prompt dài không cần thiết. Tìm đúng chỗ chờ thì phần sửa thường đơn giản hơn tưởng tượng.
