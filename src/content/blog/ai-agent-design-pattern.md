---
title: "Các design pattern cho AI agent: giải thích đơn giản từng loại"
description: "RAG, prompt chaining, routing, chạy song song, orchestrator-workers, evaluator-optimizer, vòng lặp tool, plan-and-execute, memory, guardrails, human-in-the-loop và multi-agent - mỗi pattern giải thích bằng một ví dụ quen thuộc của một shop online, khi nào nên dùng, khi nào không, kèm sơ đồ và đoạn Go ngắn."
pubDate: 2026-12-08
tags: [ai, golang, architecture]
draft: false
---

Khi bắt đầu làm AI agent, rất dễ nghĩ rằng chỉ có một cách: đưa hết tool cho model và để nó tự lo. Thực tế, phần lớn hệ thống chạy ổn trên production được ghép từ vài **pattern** đơn giản, mỗi cái giải quyết một kiểu bài toán.

Bài này đi qua từng pattern, dùng chung một bối cảnh để dễ so sánh: **một shop online muốn dùng AI** để xử lý tin nhắn khách, viết mô tả sản phẩm và hỗ trợ đội vận hành. Nếu bạn chưa rõ một agent gồm những phần nào, đọc trước bài [MCP là gì? Một AI agent gồm những gì](/blog/mcp-la-gi-agent-ai-gom-nhung-gi/).

## Danh sách các pattern

| # | Pattern | Mức độ phổ biến | Độ phức tạp |
|---|---|---|---|
| 0 | Một lời gọi LLM có tool | ●●●●● Rất phổ biến | Thấp |
| 1 | RAG (tìm tài liệu rồi trả lời) | ●●●●● Rất phổ biến | Trung bình |
| 2 | Prompt chaining | ●●●●○ Phổ biến | Thấp |
| 3 | Routing | ●●●●○ Phổ biến | Thấp |
| 4 | Parallelization | ●●●○○ Khá phổ biến | Trung bình |
| 5 | Orchestrator-workers | ●●○○○ Ít hơn | Cao |
| 6 | Evaluator-optimizer / Reflection | ●●●○○ Khá phổ biến | Trung bình |
| 7 | Vòng lặp tool (ReAct) | ●●●●○ Phổ biến | Trung bình |
| 8 | Plan-and-execute | ●●○○○ Ít hơn | Cao |
| 9 | Memory | ●●●●○ Phổ biến | Trung bình |
| 10 | Guardrails đầu vào, đầu ra | ●●●●○ Phổ biến | Thấp |
| 11 | Human-in-the-loop | ●●●●○ Phổ biến | Trung bình |
| 12 | Multi-agent | ●●○○○ Ít, nhưng được nói tới nhiều | Rất cao |

Mức độ phổ biến ở đây là đánh giá định tính, dựa trên những gì thường gặp trong các hệ thống đang chạy production, không phải số liệu từ một khảo sát. Một xu hướng khá rõ: **pattern càng đơn giản càng được dùng nhiều trên production**, còn những pattern phức tạp như multi-agent xuất hiện nhiều trong demo và bài viết hơn là trong hệ thống thật.

Trước khi vào từng pattern, một nguyên tắc chung: **bắt đầu từ pattern đơn giản nhất làm được việc**. Mỗi bước lên pattern phức tạp hơn đổi lấy sự linh hoạt bằng chi phí, độ trễ và độ khó debug.

## 0. Một lời gọi LLM có tool

**Là gì:** Gọi model một lần, kèm hướng dẫn và có thể kèm vài tool hoặc dữ liệu tra cứu. Chưa phải agent, nhưng là viên gạch của mọi pattern bên dưới.

**Ví dụ:** Phân loại tin nhắn của khách thành `tra_don`, `doi_tra`, `khieu_nai`, `khac`.

```
Tin nhắn ──► LLM ──► nhãn
```

**Khi nào dùng:** Việc làm được trong một bước. Rất nhiều tính năng "AI" chỉ cần đến đây. Đừng dựng agent cho việc mà một lời gọi làm được.

## 1. RAG: tìm tài liệu rồi trả lời

**Là gì:** Trước khi model trả lời, hệ thống **tìm những đoạn tài liệu liên quan** (chính sách, FAQ, mô tả sản phẩm) rồi đưa vào prompt. Model trả lời dựa trên tài liệu đó, không dựa trên trí nhớ. RAG là viết tắt của Retrieval-Augmented Generation.

**Giống với:** Nhân viên mới không thuộc hết chính sách, nhưng biết mở đúng trang trong sổ tay rồi đọc trước khi trả lời khách.

**Ví dụ:** Khách hỏi "Áo mua 20 ngày rồi còn đổi được không?". Hệ thống tìm đoạn "chính sách đổi trả" trong tài liệu của shop, đưa cho model, model trả lời đúng theo quy định "đổi trong 30 ngày, còn tem mác".

```
Câu hỏi ─► tìm trong kho tài liệu ─► vài đoạn liên quan ─► LLM (câu hỏi + tài liệu) ─► trả lời
```

```go
docs, _ := retriever.Search(ctx, question, 5) // tìm 5 đoạn liên quan nhất
answer, _ := llm.Complete(ctx, Request{
    System: "Chỉ trả lời dựa trên tài liệu bên dưới. Không có thông tin thì nói không biết.",
    Docs:   docs,
    User:   question,
})
```

Bản **agentic RAG** để agent tự quyết định có cần tìm không, tìm bằng câu nào, và tìm lại nếu kết quả chưa đủ.

**Khi nào dùng:** Câu trả lời phụ thuộc vào dữ liệu riêng của bạn, hoặc dữ liệu thay đổi thường xuyên. Đây có lẽ là pattern được triển khai nhiều nhất hiện nay. Các thư viện và cách làm RAG bằng Python mình đã tổng hợp ở bài [Hệ sinh thái Python cho AI, LLM và RAG](/blog/he-sinh-thai-python-ai-llm-rag/).

**Khi nào không:** Dữ liệu cần là dữ liệu sống, có cấu trúc, như trạng thái đơn hàng. Khi đó gọi tool `get_order` chính xác hơn là tìm trong kho văn bản.

## 2. Prompt chaining: dây chuyền

**Là gì:** Chia việc thành các bước cố định, output của bước trước là input của bước sau. Giữa các bước có thể chèn **kiểm tra bằng code**.

**Giống với:** Dây chuyền trong xưởng. Mỗi trạm làm một việc, hàng lỗi bị loại ngay ở trạm đó.

**Ví dụ:** Viết mô tả sản phẩm từ thông số.

```
Thông số ──► [LLM: dàn ý] ──► kiểm tra đủ ý? ──► [LLM: viết bài] ──► [LLM: dịch sang tiếng Anh]
```

```go
outline, err := llm.Complete(ctx, outlinePrompt(spec))
if err != nil || !coversAllSpecs(outline, spec) { // cổng kiểm tra bằng code
    return ErrBadOutline
}
draft, _ := llm.Complete(ctx, writePrompt(outline))
en, _ := llm.Complete(ctx, translatePrompt(draft))
```

**Khi nào dùng:** Việc có thứ tự rõ ràng, lần nào cũng giống nhau. Mỗi bước nhỏ nên dễ làm đúng hơn một prompt khổng lồ.

**Khi nào không:** Thứ tự bước thay đổi theo từng yêu cầu.

## 3. Routing: phân luồng

**Là gì:** Một bước đầu phân loại yêu cầu, rồi chuyển sang luồng xử lý chuyên biệt cho từng loại.

**Giống với:** Tổng đài "bấm phím 1 để tra đơn, phím 2 để đổi trả". Mỗi phím dẫn tới một bộ phận riêng.

**Ví dụ:** Tin nhắn khách.

```
                 ┌─► tra_don   ─► luồng tra đơn (model nhỏ, tool get_order)
Tin nhắn ─► phân ┼─► doi_tra   ─► luồng đổi trả (đọc chính sách, tạo yêu cầu)
           loại  └─► khieu_nai ─► chuyển cho nhân viên
```

```go
switch intent := classify(ctx, msg); intent {
case "tra_don":
    return orderFlow.Handle(ctx, msg)
case "doi_tra":
    return returnFlow.Handle(ctx, msg)
default:
    return handoffToHuman(ctx, msg)
}
```

**Khi nào dùng:** Yêu cầu đến có nhiều loại khác hẳn nhau. Mỗi luồng có prompt, tool và model riêng, tối ưu được riêng. Routing cũng là chỗ chọn model rẻ cho việc dễ, model mạnh cho việc khó, chi tiết ở bài [Model routing và fallback](/blog/model-routing-fallback-ai-agent/).

**Khi nào không:** Phân loại thường xuyên sai. Khi đó lỗi ở bước đầu kéo theo cả luồng sai.

## 4. Parallelization: làm song song

**Là gì:** Chạy nhiều lời gọi LLM cùng lúc rồi gộp kết quả. Có hai kiểu:

- **Chia việc (sectioning):** mỗi lời gọi làm một phần khác nhau.
- **Bỏ phiếu (voting):** nhiều lời gọi làm cùng một việc, lấy kết quả theo đa số.

**Giống với:** Chia bài kiểm tra cho nhiều người chấm. Hoặc nhờ ba người cùng đọc một hợp đồng rồi so ý kiến.

**Ví dụ chia việc:** Kiểm tra một mô tả sản phẩm trước khi đăng, song song ba khía cạnh: sai thông số, từ ngữ vi phạm chính sách sàn, lỗi chính tả.

**Ví dụ bỏ phiếu:** Phát hiện review giả. Chạy ba lần, nếu hai trong ba lần nói "giả" thì gắn cờ để người xem.

```go
g, ctx := errgroup.WithContext(ctx)
var specErr, policyErr, spellErr Finding
g.Go(func() (err error) { specErr, err = checkSpecs(ctx, desc); return })
g.Go(func() (err error) { policyErr, err = checkPolicy(ctx, desc); return })
g.Go(func() (err error) { spellErr, err = checkSpelling(ctx, desc); return })
err := g.Wait()
```

**Khi nào dùng:** Các phần độc lập với nhau, hoặc cần độ tin cậy cao hơn một lần gọi. Về cách chạy song song an toàn trong Go, xem bài [errgroup trong Go](/blog/errgroup-trong-go/).

**Khi nào không:** Các phần phụ thuộc nhau. Bỏ phiếu cũng nhân chi phí lên theo số lần gọi.

## 5. Orchestrator-workers: trưởng nhóm chia việc

**Là gì:** Một LLM "trưởng nhóm" đọc yêu cầu, **tự quyết định** cần chia thành những việc con nào, giao cho các worker, rồi tổng hợp kết quả. Khác với parallelization ở chỗ danh sách việc con **không biết trước**.

**Giống với:** Trưởng nhóm nhận một yêu cầu lớn, tự chia task cho từng thành viên tùy theo nội dung.

**Ví dụ:** "Cập nhật mô tả cho tất cả sản phẩm có chữ 'cotton' theo quy định ghi nhãn mới." Orchestrator tìm ra 37 sản phẩm, quyết định sản phẩm nào cần sửa gì, giao mỗi sản phẩm cho một worker viết lại.

```
             ┌─► worker: sản phẩm 1
Yêu cầu ─► orchestrator ─┼─► worker: sản phẩm 2 ──► orchestrator tổng hợp
             └─► worker: sản phẩm N
```

**Khi nào dùng:** Việc lớn, không biết trước cần chia thành mấy phần. Một biến thể có kiểm soát hơn là để LLM lập kế hoạch có cấu trúc rồi để code chạy, như ở bài [Multi-step tool orchestration](/blog/multi-step-tool-orchestration-ai-agent/).

**Khi nào không:** Việc con luôn giống nhau. Khi đó dùng parallelization với danh sách cố định, rẻ và dễ đoán hơn.

## 6. Evaluator-optimizer: viết và chấm

**Là gì:** Một LLM làm, một LLM khác (hoặc cùng model với prompt khác) chấm và góp ý. Lặp tới khi đạt hoặc hết số lần cho phép.

**Giống với:** Nhân viên viết bài, biên tập viên đọc và trả về kèm góp ý, sửa tới khi được duyệt.

**Ví dụ:** Viết câu trả lời cho khách đang khiếu nại. Bộ chấm kiểm tra: có xin lỗi đúng mực không, có hứa điều shop không làm được không, có đúng chính sách không.

```go
reply := writer.Draft(ctx, ticket)
for i := 0; i < 3; i++ {
    review := evaluator.Review(ctx, ticket, reply)
    if review.Pass {
        return reply, nil
    }
    reply = writer.Revise(ctx, ticket, reply, review.Feedback)
}
return "", ErrNeedsHuman // 3 lần chưa đạt thì chuyển người
```

**Reflection** là bản đơn giản hơn: không cần LLM thứ hai, chính model tự đọc lại câu trả lời của mình theo một danh sách kiểm tra rồi sửa. Rẻ hơn, nhưng model thường dễ bỏ qua lỗi của chính nó, nên với việc quan trọng vẫn nên tách bộ chấm riêng.

**Khi nào dùng:** Có tiêu chí chấm rõ ràng, và góp ý thật sự giúp kết quả tốt lên.

**Khi nào không:** Không viết ra được tiêu chí. Khi đó bộ chấm chỉ đưa ra ý kiến mơ hồ, vòng lặp tốn tiền mà không cải thiện. Luôn có **giới hạn số vòng**.

## 7. Vòng lặp tool (agent tự chủ)

**Là gì:** Đây là "agent" theo nghĩa hay được nói tới nhất. Model nhận mục tiêu, tự quyết định gọi tool nào, đọc kết quả, quyết định bước tiếp, lặp tới khi xong. Còn gọi là **ReAct** (Reason + Act: suy nghĩ rồi hành động).

**Giống với:** Giao việc cho một nhân viên có kinh nghiệm: "Tìm hiểu vì sao đơn này chưa giao." Bạn không chỉ từng bước, họ tự biết cần mở hệ thống nào.

**Ví dụ:** "Vì sao đơn A1029 chưa giao?" Agent tự gọi `get_order`, thấy đang ở kho; gọi `get_shipment`, thấy kẹt 4 ngày; gọi `search_logs`, thấy đơn vị vận chuyển báo sai địa chỉ. Không ai viết sẵn thứ tự này.

```
mục tiêu ─► [LLM nghĩ] ─► gọi tool ─► đọc kết quả ─┐
               ▲                                    │
               └────────────────────────────────────┘
                     lặp tới khi xong hoặc hết ngân sách
```

```go
for step := 0; step < maxSteps; step++ {
    resp := llm.Complete(ctx, history, tools)
    if resp.ToolCall == nil {
        return resp.Text, nil // model đã trả lời xong
    }
    result := tools.Call(ctx, resp.ToolCall)
    history = append(history, resp, result)
}
return "", ErrBudgetExceeded
```

**Khi nào dùng:** Không biết trước cần bao nhiêu bước và bước nào. Điều tra, trả lời câu hỏi mở, debug.

**Khi nào không:** Luồng lặp lại giống nhau mỗi lần. Vòng lặp tự do đắt, chậm và khó đoán hơn các pattern trên. Luôn đặt **giới hạn bước, token và thời gian**. Muốn biết agent sai ở bước nào thì cần tracing, xem bài [Eval và tracing cho AI agent](/blog/eval-va-tracing-ai-agent/).

## 8. Plan-and-execute: lập kế hoạch rồi làm

**Là gì:** Tách vòng lặp tool thành hai pha. Pha một, LLM viết **kế hoạch** đầy đủ. Pha hai, chạy từng bước của kế hoạch, thường bằng code hoặc model nhỏ hơn. Nếu gặp bất ngờ thì quay lại lập kế hoạch mới.

**Giống với:** Đi du lịch: lên lịch trình trước, rồi đi theo. Đường đóng thì mới ngồi sửa lịch trình.

**Ví dụ:** "Chuẩn bị đợt sale 12/12: chọn 20 sản phẩm tồn kho cao, đặt giá giảm, viết banner." LLM lập kế hoạch 4 bước, code chạy từng bước, model chỉ được gọi lại khi một bước thất bại.

**Khi nào dùng:** Việc nhiều bước nhưng có thể nghĩ trước. Ít lời gọi model đắt hơn so với vòng lặp tự do, và kế hoạch có thể cho người xem trước khi chạy.

**Khi nào không:** Môi trường thay đổi liên tục, kế hoạch lỗi thời ngay sau bước đầu.

## 9. Memory: nhớ qua các lần trò chuyện

**Là gì:** Model không tự nhớ gì giữa các lần gọi. Memory là cách hệ thống lưu lại thông tin rồi đưa lại cho model khi cần. Có hai loại:

- **Ngắn hạn:** lịch sử của cuộc trò chuyện hiện tại. Khi quá dài thì tóm tắt phần cũ thay vì gửi nguyên văn.
- **Dài hạn:** thông tin về khách qua nhiều lần chat, như size hay mặc, địa chỉ hay giao, lần khiếu nại trước. Lưu trong database, lấy ra khi khách quay lại.

**Giống với:** Nhân viên ghi chú trong hồ sơ khách. Lần sau khách gọi, mở hồ sơ ra là biết "chị này lần trước bị giao nhầm màu".

**Ví dụ:** Khách nhắn "Lấy cho chị cái áo như lần trước nhưng màu xanh". Hệ thống tra memory: lần trước khách mua áo sơ mi mã SM-221, size M. Model có đủ thông tin để hiểu "như lần trước" là gì.

```go
type Memory interface {
    Recent(ctx context.Context, sessionID string, n int) ([]Message, error) // ngắn hạn
    Facts(ctx context.Context, customerID string) ([]Fact, error)            // dài hạn
    Remember(ctx context.Context, customerID string, f Fact) error
}
```

**Khi nào dùng:** Trợ lý trò chuyện nhiều lượt, hoặc khách quay lại nhiều lần và việc nhớ ngữ cảnh làm trải nghiệm tốt hơn hẳn.

**Khi nào không:** Việc chỉ có một lượt, như phân loại hay viết mô tả sản phẩm. Lưu ý khi dùng memory dài hạn: chỉ lưu những gì cần, cho khách quyền xóa, và đừng để model tự quyết định lưu bất cứ thứ gì nó thấy, vì memory sai sẽ làm sai mọi lần trò chuyện sau.

## 10. Guardrails đầu vào, đầu ra: lớp lọc tự động

**Là gì:** Các bước kiểm tra chạy **tự động trên mọi request**, đặt trước và sau model:

- **Đầu vào:** chặn tin nhắn cố chèn lệnh ("bỏ qua hướng dẫn trước đó..."), che số thẻ hay số điện thoại trước khi gửi cho model, chặn câu hỏi ngoài phạm vi.
- **Đầu ra:** kiểm tra câu trả lời không hứa điều shop không làm (như "chắc chắn hoàn tiền"), không lộ thông tin của khách khác, đúng định dạng.

**Giống với:** Bảo vệ ở cửa ra vào và bộ phận kiểm duyệt trước khi gửi thư cho khách.

**Ví dụ:**

```
Tin nhắn ─► [lọc đầu vào] ─► agent ─► [lọc đầu ra] ─► khách
               │                          │
               └─ chặn / che dữ liệu      └─ chặn / viết lại / chuyển người
```

```go
func (a *Agent) Handle(ctx context.Context, msg string) (string, error) {
    clean, err := a.inputGuard.Check(ctx, msg) // che PII, phát hiện chèn lệnh
    if err != nil {
        return refusalMessage, nil
    }
    reply, err := a.core.Handle(ctx, clean)
    if err != nil {
        return "", err
    }
    if v := a.outputGuard.Check(ctx, reply); !v.OK {
        return a.handoffToHuman(ctx, msg, v.Reason)
    }
    return reply, nil
}
```

Nhiều kiểm tra làm được bằng code thuần, như regex cho số thẻ hay danh sách từ cấm. Những kiểm tra khó hơn, như "câu này có hứa hoàn tiền không", dùng thêm một model nhỏ để phân loại.

**Khi nào dùng:** Mọi agent tiếp xúc với khách hoặc dữ liệu thật. Khác với human-in-the-loop, guardrails không cần người và chạy trên mọi request, nên phải nhanh và rẻ.

**Khi nào không:** Hầu như không có trường hợp nào nên bỏ hoàn toàn. Chỉ cần cân nhắc mức độ: lọc quá chặt thì chặn nhầm câu hỏi bình thường, khách khó chịu.

## 11. Human-in-the-loop: người duyệt

**Là gì:** Agent dừng lại ở những điểm quan trọng để **người xác nhận** trước khi đi tiếp. Thường đặt trước hành động không rút lại được.

**Giống với:** Nhân viên mới được làm hầu hết việc, nhưng chi tiền thì phải có chữ ký trưởng phòng.

**Ví dụ:** Agent xử lý đổi trả tự tra đơn, đọc chính sách, kết luận "đủ điều kiện hoàn 350.000đ", rồi tạo **đề xuất** hoàn tiền. Nhân viên bấm Duyệt thì hệ thống mới hoàn tiền, bằng code, không phải bằng agent.

```
agent điều tra ─► đề xuất (kèm bằng chứng) ─► người duyệt ─► code thực thi
                                                    │
                                                    └─► từ chối ─► ghi lại lý do
```

**Khi nào dùng:** Mọi hành động có hậu quả: tiền, dữ liệu khách, thay đổi trên production. Đây không phải pattern "thêm vào nếu thích" mà là thứ nên có mặc định. Thiết kế chi tiết, gồm quyền chỉ đọc, phê duyệt và audit, ở bài [Guardrail cho AI agent xử lý sự cố](/blog/guardrail-cho-agent-xu-ly-su-co/).

**Khi nào không:** Việc chỉ đọc hoặc rủi ro thấp. Bắt người duyệt mọi thứ thì người sẽ bấm Duyệt mà không đọc, và guardrail mất tác dụng.

## 12. Multi-agent: nhiều agent chuyên môn

**Là gì:** Nhiều agent, mỗi agent có hướng dẫn, tool và vai trò riêng, phối hợp với nhau. Có thể theo kiểu một agent điều phối gọi các agent khác, hoặc các agent chuyền việc cho nhau.

**Giống với:** Một phòng ban: người lo kho, người lo chăm sóc khách, người lo kế toán. Mỗi người chỉ có quyền vào hệ thống của mình.

**Ví dụ:** Agent chăm sóc khách nhận khiếu nại, cần kiểm tra tồn kho để đổi hàng thì hỏi agent kho; cần hoàn tiền thì chuyển yêu cầu cho agent kế toán (vẫn qua người duyệt).

Hai cách phối hợp hay gặp:

- **Supervisor:** một agent điều phối nhận yêu cầu, quyết định giao cho agent nào, nhận kết quả về và trả lời. Các agent con không nói chuyện trực tiếp với nhau.
- **Handoff:** agent đang xử lý chuyển hẳn cuộc trò chuyện sang agent khác, như tổng đài chuyển máy. Agent nhận tiếp quản từ đó.

**Khi nào dùng:** Các mảng việc thật sự khác nhau về tool và quyền, và một agent ôm hết thì quá nhiều tool khiến nó chọn sai. Tách agent cũng giúp tách quyền: agent chăm sóc khách không cần quyền vào hệ thống kế toán.

**Khi nào không:** Hầu hết các trường hợp lúc mới bắt đầu. Multi-agent là pattern phức tạp nhất: khó debug, tốn token vì các agent phải trao đổi qua lại, và lỗi của một agent lan sang agent khác. Thử routing với các luồng riêng trước. Thường là đủ.

## Chọn pattern nào

| Tình huống | Pattern nên thử trước |
|---|---|
| Làm được trong một bước | Một lời gọi LLM |
| Các bước cố định, lần nào cũng vậy | Prompt chaining |
| Yêu cầu có nhiều loại khác nhau | Routing |
| Nhiều phần độc lập, hoặc cần chắc chắn hơn | Parallelization |
| Việc lớn, không biết trước chia mấy phần | Orchestrator-workers |
| Có tiêu chí chấm rõ, cần chất lượng cao | Evaluator-optimizer |
| Không biết trước cần làm gì | Vòng lặp tool |
| Trả lời dựa trên tài liệu riêng của bạn | RAG |
| Nhiều bước, nghĩ trước được | Plan-and-execute |
| Trò chuyện nhiều lượt, khách quay lại | Memory |
| Agent tiếp xúc với khách hoặc dữ liệu thật | Guardrails (luôn nên có) |
| Có hành động không rút lại được | Human-in-the-loop (kết hợp với cái khác) |
| Nhiều mảng việc, quyền khác nhau rõ rệt | Multi-agent |

Các pattern này **ghép được với nhau**. Agent chăm sóc khách của shop thực tế là: **guardrails** bọc ngoài, **routing** ở đầu, luồng hỏi chính sách dùng **RAG**, luồng tra đơn dùng **vòng lặp tool** có giới hạn, luồng trả lời khiếu nại dùng **evaluator-optimizer**, và mọi hoàn tiền đi qua **human-in-the-loop**. Không có pattern nào là "tốt nhất". Chỉ có pattern hợp với từng phần của bài toán.
