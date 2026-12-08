---
title: "Model routing và fallback trong AI agent: chọn model theo từng bước"
description: Không phải bước nào của agent cũng cần model mạnh nhất. Bài viết lấy ví dụ một agent hỗ trợ đơn hàng để giải thích cách chọn model theo từng bước, cách chuyển sang model dự phòng khi nhà cung cấp lỗi, và những chỗ dễ sai khi làm việc này - kèm code Go minh họa.
pubDate: 2026-12-08
tags: [ai, golang, backend, architecture]
draft: false
---

## Bài toán

Một agent hỗ trợ đơn hàng nhận tin nhắn của khách, ví dụ:

> Đơn #A1029 của mình đặt từ thứ 2 mà giờ vẫn chưa thấy giao, check giúp mình với. Nếu trễ quá thì mình muốn hủy và hoàn tiền.

Để trả lời, agent làm mấy bước:

1. **Phân loại**: tin nhắn này hỏi về gì? Tra đơn, đổi địa chỉ, hoàn tiền, hay khiếu nại?
2. **Trích thông tin**: mã đơn, yêu cầu cụ thể.
3. **Gọi tool**: `get_order`, `get_shipment`, có thể cả `search_logs` để xem đơn kẹt ở đâu. Phần tool này mình đã viết ở bài [MCP server bằng Go](/blog/mcp-server-golang-he-thong-noi-bo/).
4. **Quyết định**: đơn này có đủ điều kiện hủy và hoàn tiền không, theo chính sách nào.
5. **Viết câu trả lời** cho khách.

Bản đầu tiên dùng một model mạnh nhất cho tất cả các bước. Chạy tốt, nhưng có hai vấn đề:

- **Đắt và chậm không cần thiết.** Bước 1 và 2 chỉ là phân loại và trích mã đơn, việc mà một model nhỏ làm đúng gần như mọi lần, nhanh hơn và rẻ hơn nhiều lần.
- **Một nhà cung cấp lỗi là cả agent đứng.** Khi API của nhà cung cấp trả lỗi quá tải hoặc chậm bất thường, mọi tin nhắn của khách đều treo.

Hai vấn đề này dẫn tới hai kỹ thuật: **routing** (chọn model theo bước) và **fallback** (có model dự phòng khi model chính lỗi).

## Routing: mỗi bước một model phù hợp

Ý tưởng đơn giản: chia các bước theo độ khó, mỗi nhóm dùng một hạng model.

| Bước | Độ khó | Model |
|---|---|---|
| Phân loại ý định | Thấp, output là 1 trong vài nhãn | Model nhỏ |
| Trích mã đơn, yêu cầu | Thấp, output có schema | Model nhỏ |
| Chọn và gọi tool | Trung bình | Model vừa |
| Quyết định hoàn tiền | Cao, phải đọc chính sách và nhiều dữ kiện | Model mạnh |
| Viết câu trả lời | Trung bình, cần giọng văn tốt | Model vừa |

Cách chia này **không dựa trên cảm giác**. Với mỗi bước, mình chạy bộ eval của bước đó trên cả ba hạng model, rồi chọn model rẻ nhất mà vẫn đạt ngưỡng chất lượng đặt ra. Nếu model nhỏ phân loại đúng ngang model mạnh thì không có lý do gì trả thêm tiền. Cách dựng bộ eval cho từng bước ở bài [Eval và tracing cho AI agent](/blog/eval-va-tracing-ai-agent/).

Trong code, mỗi bước không gọi thẳng một model cụ thể mà xin model theo **tên vai trò**:

```go
type Role string

const (
    RoleClassify Role = "classify"
    RoleExtract  Role = "extract"
    RoleToolUse  Role = "tool_use"
    RoleDecide   Role = "decide"
    RoleReply    Role = "reply"
)

type LLM interface {
    Complete(ctx context.Context, req Request) (Response, error)
}

type Router interface {
    For(role Role) LLM
}
```

Bước phân loại chỉ viết `router.For(RoleClassify).Complete(...)`. Nó không biết, và không cần biết, đằng sau là model nào.

Bảng ánh xạ vai trò sang model nằm trong config:

```yaml
routes:
  classify: { primary: small-model,  fallback: [medium-model] }
  extract:  { primary: small-model,  fallback: [medium-model] }
  tool_use: { primary: medium-model, fallback: [medium-model-other-provider] }
  decide:   { primary: strong-model, fallback: [strong-model-other-provider] }
  reply:    { primary: medium-model, fallback: [medium-model-other-provider, small-model] }
```

Lợi ích của việc tách ra config: khi có model mới rẻ hơn, mình chạy eval, thấy đạt thì đổi một dòng config. Không phải sửa code ở bước nào. Quy trình đổi model an toàn ở bài [Maintain ứng dụng tích hợp LLM](/blog/maintain-ung-dung-tich-hop-llm/).

## Routing theo nội dung: nâng hạng khi cần

Bảng trên là routing **theo bước**, cố định. Đôi khi cần thêm routing **theo nội dung**: cùng một bước, nhưng ca khó thì dùng model mạnh hơn.

Ví dụ ở bước viết câu trả lời: khách hỏi trạng thái đơn bình thường thì model vừa là đủ. Nhưng nếu bước phân loại đã gắn nhãn "khiếu nại" và khách đang bực, câu trả lời sai giọng có thể làm mọi thứ tệ hơn. Ca đó nâng lên model mạnh.

```go
func (a *Agent) replyModel(c Case) LLM {
    if c.Intent == IntentComplaint || c.Sentiment == SentimentAngry {
        return a.router.For(RoleDecide) // dùng model mạnh
    }
    return a.router.For(RoleReply)
}
```

Điều kiện nâng hạng là **code đọc nhãn có sẵn**, không phải một lời gọi LLM nữa để hỏi "ca này khó không". Dùng LLM để quyết định có cần LLM mạnh không thường tốn hơn số tiền tiết kiệm được.

## Fallback: khi model chính lỗi

Model chính có thể lỗi theo nhiều kiểu, và không phải kiểu nào cũng nên chuyển sang model dự phòng:

| Lỗi | Nên làm gì |
|---|---|
| Quá tải, rate limit (429), lỗi server (5xx) | Thử lại 1 lần ngắn, rồi chuyển sang model dự phòng |
| Timeout | Chuyển luôn, không thử lại cùng model |
| Request sai (400): prompt quá dài, tham số sai | **Không** chuyển. Đây là lỗi của mình, model khác cũng sẽ lỗi |
| Output sai schema | Gọi lại cùng model một lần kèm lỗi validate. Vẫn sai thì chuyển |
| Model từ chối trả lời | Không chuyển tự động. Ghi lại để xem, thường là do prompt |

Điểm quan trọng nhất trong bảng: **chỉ fallback với lỗi tạm thời từ phía nhà cung cấp**. Nếu chuyển với mọi loại lỗi, một bug trong prompt sẽ đốt tiền ở cả ba model trước khi báo lỗi.

Code fallback bọc danh sách model thành một `LLM` duy nhất, nên bước gọi không cần biết gì thêm:

```go
type FallbackLLM struct {
    chain []Named // model chính đứng đầu, sau đó là dự phòng
}

func (f *FallbackLLM) Complete(ctx context.Context, req Request) (Response, error) {
    var lastErr error
    for _, m := range f.chain {
        if !m.Breaker.Allow() { // model này đang bị đánh dấu hỏng, bỏ qua
            continue
        }
        resp, err := m.LLM.Complete(ctx, req)
        if err == nil {
            m.Breaker.Success()
            resp.Model = m.Name // ghi lại model thật đã trả lời
            return resp, nil
        }
        m.Breaker.Failure()
        lastErr = err
        if !isRetryable(err) { // lỗi 400, lỗi của mình: dừng luôn
            return Response{}, err
        }
    }
    return Response{}, fmt.Errorf("all models failed: %w", lastErr)
}

func isRetryable(err error) bool {
    var e *ProviderError
    if errors.As(err, &e) {
        return e.Status == 429 || e.Status >= 500 || e.Timeout
    }
    return errors.Is(err, context.DeadlineExceeded)
}
```

Hai chi tiết trong đoạn này:

- **Circuit breaker cho từng model.** Khi nhà cung cấp đang sập, không cần mọi request đều thử model chính, chờ timeout, rồi mới chuyển. Sau vài lỗi liên tiếp, breaker đánh dấu model đó hỏng trong khoảng 30 giây, và request đi thẳng sang dự phòng. Hết thời gian thì cho một request thử lại xem đã hồi chưa.
- **Ghi lại model nào đã thật sự trả lời.** `resp.Model` đi vào log và trace. Khi khách phàn nàn câu trả lời lạ, việc đầu tiên mình cần biết là câu đó do model chính hay model dự phòng viết.

## Timeout: đừng để fallback quá muộn

Nếu model chính timeout sau 30 giây rồi mới chuyển sang dự phòng, khách đã chờ 30 giây và còn chờ thêm. Nên mỗi lần thử có timeout riêng, ngắn hơn tổng thời gian cho phép:

```go
attemptCtx, cancel := context.WithTimeout(ctx, m.Timeout) // ví dụ 8s cho model vừa
resp, err := m.LLM.Complete(attemptCtx, req)
cancel()
```

Timeout của từng model đặt theo thời gian phản hồi bình thường của chính nó, đo từ trace, cộng thêm một khoảng dư. Model mạnh chạy chậm hơn nên được timeout dài hơn. Tổng thời gian của cả chuỗi vẫn bị chặn bởi `ctx` của request.

## Những chỗ dễ sai

**Model dự phòng không được eval.** Đây là lỗi phổ biến nhất. Model dự phòng chỉ chạy khi model chính sập, nên nó gần như không bao giờ được kiểm tra. Tới lúc cần thì phát hiện prompt viết cho model chính chạy trên model dự phòng cho ra output sai định dạng. Cách xử lý: chạy bộ eval cho **cả chuỗi**, không chỉ model chính. Model nào không đạt ngưỡng của bước đó thì không được nằm trong chuỗi fallback của bước đó.

**Prompt viết riêng cho một model.** Prompt tối ưu cho model A có thể kém trên model B. Nếu khác biệt lớn, mỗi model trong chuỗi có thể cần biến thể prompt riêng, và router chọn cả model lẫn prompt đi kèm.

**Fallback xuống model yếu cho bước quan trọng.** Bước quyết định hoàn tiền mà rơi xuống model nhỏ thì thà không trả lời còn hơn trả lời sai. Với bước này, chuỗi fallback chỉ gồm model mạnh của nhà cung cấp khác. Nếu tất cả đều lỗi, agent không tự quyết mà chuyển ca cho nhân viên: "Mình đã ghi nhận yêu cầu hoàn tiền, nhân viên sẽ xử lý trong hôm nay."

**Không biết mình đang chạy fallback.** Nếu model dự phòng âm thầm gánh 40% traffic suốt một tuần mà không ai biết, chi phí, chất lượng và độ trễ đều đã khác so với những gì mình nghĩ. Cần metric **tỉ lệ request được trả lời bởi fallback** theo từng vai trò, và cảnh báo khi tỉ lệ này vượt ngưỡng.

**Hai nhà cung cấp, hai cách gọi tool.** Định dạng tool call và tham số giữa các nhà cung cấp khác nhau. Lớp `LLM` phải chuyển đổi về một kiểu chung của mình, và eval phần tool use phải chạy trên cả hai, vì đây là chỗ dễ vỡ nhất khi đổi nhà cung cấp.

## Luồng một tin nhắn

Với tin nhắn của khách ở đầu bài:

1. **Phân loại** bằng model nhỏ: `refund_request`, kèm `sentiment: neutral`.
2. **Trích thông tin** bằng model nhỏ: `order_id: A1029`, `wants: cancel_and_refund_if_late`.
3. **Gọi tool** bằng model vừa: `get_order`, `get_shipment`. Đơn kẹt ở kho trung chuyển 4 ngày.
   - Đúng lúc này nhà cung cấp chính trả lỗi 503 liên tục. Breaker mở, request đi sang model vừa của nhà cung cấp thứ hai. Trace ghi `model: medium-model-other-provider, fallback: true`.
4. **Quyết định** bằng model mạnh: theo chính sách, trễ quá 3 ngày được hủy và hoàn tiền. Agent tạo **đề xuất** hoàn tiền, chờ guardrail và người duyệt. Agent không tự gọi tool hoàn tiền.
5. **Viết trả lời** bằng model vừa: báo khách đơn bị kẹt ở đâu, yêu cầu hoàn tiền đã được ghi nhận và khi nào xử lý xong.

Khách nhận câu trả lời bình thường, không biết giữa chừng một nhà cung cấp đã lỗi. Phía mình thì thấy rõ trên dashboard: tỉ lệ fallback của vai trò `tool_use` tăng vọt trong 20 phút, đúng khoảng nhà cung cấp chính gặp sự cố.
