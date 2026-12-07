---
title: "Multi-step tool orchestration: điều phối AI agent gọi nhiều tool qua nhiều bước"
description: Khi một yêu cầu cần agent gọi chục tool nối tiếp nhau, vòng lặp "để LLM tự quyết từng bước" bắt đầu lặp, quên bước, tốn token và hỏng giữa chừng. Bài viết lấy ví dụ một agent tìm việc để phân tích các kiểu orchestration, cách chia việc giữa code và LLM, quản lý state, chạy song song, xử lý lỗi và chặn hành động có hậu quả - kèm kiến trúc và phác thảo bằng Go.
pubDate: 2026-12-07
tags: [ai, golang, backend, architecture]
draft: false
---

Một agent tìm việc nhận yêu cầu thế này:

> Đây là CV của mình. Tìm giúp các vị trí backend Go remote hoặc ở HCM, lương trên 40 triệu, công ty sản phẩm. Chọn ra 5 chỗ hợp nhất, giải thích vì sao, và soạn sẵn thư ứng tuyển cho từng chỗ.

Để làm được, agent phải đi qua nhiều bước, mỗi bước là một hoặc vài lời gọi tool:

1. Đọc CV, trích kỹ năng, số năm kinh nghiệm, mức lương mong muốn.
2. Tìm tin tuyển dụng theo tiêu chí. Phần search này mình đã phân tích ở bài [Tìm việc bằng AI](/blog/tim-viec-bang-ai-llm-search/).
3. Lấy chi tiết của khoảng 20–30 tin trả về.
4. Tra thông tin công ty: sản phẩm hay outsource, quy mô, review.
5. Chấm độ khớp giữa CV và từng tin, chọn ra 5.
6. Soạn thư ứng tuyển cho từng tin.
7. Lưu vào shortlist của người dùng.

Bản demo đầu tiên của mình làm theo cách đơn giản nhất: đưa hết tool cho LLM, cho nó chạy vòng lặp "suy nghĩ → gọi tool → đọc kết quả" tới khi xong. Với câu hỏi ngắn thì ổn. Với yêu cầu trên thì hỏng theo đủ kiểu, và bài này nói về cách điều phối lại cho chạy được ổn định.

## Vòng lặp tự do hỏng ở đâu

Khi chạy thật với vài chục yêu cầu kiểu trên, những lỗi lặp lại là:

- **Context phình to.** Mỗi lần lấy chi tiết một tin, nguyên mô tả công việc 1–2 nghìn token được nhét vào lịch sử hội thoại. Tới tin thứ 15, context đã vài chục nghìn token. Chi phí tăng theo bình phương số bước vì mỗi lượt gọi LLM lại gửi lại toàn bộ lịch sử, và model bắt đầu bỏ sót thông tin ở giữa.
- **Quên bước hoặc làm lặp.** Agent lấy chi tiết 8 tin rồi tự cho là "đủ", bỏ qua bước tra công ty. Hoặc gọi lại `get_job` cho tin đã lấy, vì kết quả cũ đã trôi xa trong context.
- **Chạy tuần tự những việc độc lập.** 20 lần `get_job` không phụ thuộc nhau, nhưng LLM gọi lần lượt, mỗi lần chờ một lượt suy nghĩ. Một yêu cầu mất vài phút.
- **Hỏng giữa chừng là làm lại từ đầu.** Tool tra công ty timeout ở bước 4 thì cả phiên thất bại, mọi bước trước bị bỏ.
- **Không đoán trước được.** Cùng một yêu cầu, lần này 12 bước, lần sau 25 bước. Không đặt được ngân sách token, không viết được eval cho từng bước.

Nguyên nhân chung: mình đang giao cho LLM cả hai việc, vừa **quyết định nội dung** (tin nào hợp, viết thư thế nào) vừa **điều phối luồng** (bước nào trước, chạy song song cái gì, lỗi thì làm gì). LLM giỏi việc thứ nhất. Việc thứ hai là thứ code làm tốt hơn nhiều, và rẻ hơn.

## Ba kiểu orchestration

| Kiểu | Ai quyết bước tiếp theo | Hợp với |
|---|---|---|
| **Vòng lặp tự do** (ReAct) | LLM, từng bước một | Yêu cầu ngắn, 2–4 tool, không biết trước cần gì |
| **Plan rồi execute** | LLM lập kế hoạch một lần, code chạy kế hoạch | Yêu cầu nhiều bước nhưng mỗi yêu cầu có hình dạng khác nhau |
| **Workflow cố định** | Code, theo đồ thị viết sẵn; LLM chỉ làm việc bên trong từng node | Luồng nghiệp vụ lặp lại, cần ổn định và đo được |

Agent tìm việc rơi vào trường hợp thứ ba: luồng gần như lúc nào cũng là "đọc CV → tìm → lấy chi tiết → tra công ty → chấm → soạn thư → lưu". Cái thay đổi theo từng yêu cầu là **tham số** (tiêu chí, số lượng, có cần soạn thư hay không), không phải **thứ tự các bước**.

Nên mình chọn cách kết hợp:

- **Code giữ xương sống**: thứ tự bước, chạy song song, retry, ngân sách, checkpoint.
- **LLM quyết định ở những điểm cần hiểu ngôn ngữ**: dịch yêu cầu thành tham số cho workflow, chấm độ khớp, viết thư.
- **Vẫn giữ một nhánh vòng lặp tự do** cho câu hỏi tiếp theo kiểu "công ty thứ 3 có dùng Kubernetes không?". Đây là câu ngắn, không biết trước cần tool nào, đúng chỗ vòng lặp tự do làm tốt.

Câu hỏi để quyết một bước thuộc về code hay LLM: **nếu viết được thành `if` thì để code**. "Chạy song song 20 lần `get_job`" là code. "Tin này có hợp với người có 2 năm Go nhưng 7 năm Rails không" là LLM.

## Kiến trúc

```
Yêu cầu người dùng
        │
        ▼
┌───────────────┐   LLM dịch yêu cầu thành Plan có cấu trúc
│   Planner     │   (tiêu chí search, top K, có soạn thư không)
└───────┬───────┘
        ▼
┌───────────────────────────────────────────────┐
│ Orchestrator (Go)                             │
│  - chạy các Step theo đồ thị phụ thuộc        │
│  - fan-out song song, giới hạn concurrency    │
│  - retry, timeout, ngân sách token và thời gian│
│  - checkpoint state sau mỗi step              │
└──┬──────────┬───────────┬──────────┬──────────┘
   ▼          ▼           ▼          ▼
 Tool       LLM step    Guardrail   State store
 registry   (chấm điểm, (chặn hành   (kết quả từng
 (search,   viết thư)    động ghi)   step, theo handle)
 get_job,
 company)
        │
        ▼
     Tracer: mỗi step là một span
```

Mấy thành phần đáng nói:

- **Planner** chỉ chạy một lần đầu phiên. Output là một struct có schema, không phải văn bản tự do. Nếu không parse được hoặc thiếu trường bắt buộc thì hỏi lại người dùng, không đoán.
- **Orchestrator** là code Go bình thường. Nó không biết gì về ngôn ngữ tự nhiên, chỉ biết step nào phụ thuộc step nào.
- **State store** giữ kết quả của từng step. Đây là chỗ giải quyết chuyện context phình to, nói ở phần sau.
- **Guardrail** đứng trước mọi tool có tác dụng ghi.

## Plan có cấu trúc

Thay vì để LLM tự nghĩ ra bước tiếp theo, mình bắt nó điền vào một cấu trúc cố định:

```go
type JobSearchPlan struct {
    Criteria    SearchCriteria // kỹ năng, địa điểm, lương tối thiểu, loại công ty
    CandidateK  int            // lấy bao nhiêu tin để xét, ví dụ 25
    ShortlistK  int            // chọn ra bao nhiêu, ví dụ 5
    DraftLetter bool
    Language    string         // "vi" hoặc "en" cho thư ứng tuyển
    Questions   []string       // điều chưa rõ, cần hỏi lại người dùng
}

type Planner interface {
    Plan(ctx context.Context, req UserRequest, cv CVProfile) (JobSearchPlan, error)
}
```

Hai lý do cho cách này:

- **Validate được trước khi tốn tiền.** `CandidateK` lớn hơn 50 thì kẹp lại, lương tối thiểu âm thì báo lỗi. Một plan sai bị chặn ngay ở đây, trước khi chạy 30 lời gọi tool.
- **Có `Questions`.** Nếu người dùng ghi "lương cao" mà không có con số, planner trả về câu hỏi thay vì tự chọn một mức. Hỏi lại một câu rẻ hơn nhiều so với chạy cả workflow với tiêu chí sai.

## Step và đồ thị phụ thuộc

Mỗi bước là một `Step` có đầu vào là handle của các step trước:

```go
type Step interface {
    Name() string
    DependsOn() []string
    Run(ctx context.Context, in StepInput) (StepOutput, error)
}

type StepOutput struct {
    Handle  string // khóa trong state store, ví dụ "jobs:sess42:details"
    Summary string // tóm tắt ngắn để đưa vào context LLM khi cần
}
```

Workflow tìm việc là một đồ thị nhỏ:

```
parse_cv ─┐
          ├─► search_jobs ─► fetch_details ─┬─► score_match ─► draft_letters ─► save_shortlist
plan ─────┘                                 │        ▲
                                            └─► company_info
```

`fetch_details` và `company_info` chạy song song vì không phụ thuộc nhau. `score_match` chờ cả hai. Orchestrator chạy theo thứ tự topo, step nào đủ đầu vào thì chạy.

## Handle thay vì nhét dữ liệu vào context

Đây là thay đổi giảm chi phí nhiều nhất. Trong vòng lặp tự do, kết quả mọi tool đều đi vào lịch sử hội thoại. Trong workflow, kết quả đi vào state store, và mỗi step LLM chỉ nhận **đúng phần nó cần**:

- `score_match` chấm từng tin **riêng lẻ**: một lời gọi LLM nhận CV tóm tắt và một tin. Không có 25 tin trong cùng một context. Mỗi lời gọi nhỏ, chạy song song được, và kết quả của tin này không ảnh hưởng tới điểm của tin kia.
- `draft_letters` chỉ nhận 5 tin đã chọn, mỗi lời gọi một tin.
- Nhánh hỏi đáp tiếp theo nhận `Summary` của các step (vài trăm token) cùng danh sách handle. Khi cần chi tiết, nó gọi tool `get_artifact(handle)` để lấy đúng phần đó.

Kết quả đo trên bộ yêu cầu mẫu của mình: token mỗi phiên giảm khoảng 70%, chủ yếu vì không còn gửi lại 25 mô tả công việc ở mỗi lượt.

Chấm điểm riêng lẻ còn có lợi cho chất lượng: model không bị ảnh hưởng bởi thứ tự tin trong danh sách, và mỗi điểm có lý do riêng, kiểm tra được.

```go
type MatchScore struct {
    JobID   string
    Score   int      // 0-100
    Reasons []string // vì sao hợp
    Gaps    []string // thiếu gì so với yêu cầu
}

type Matcher interface {
    Score(ctx context.Context, cv CVProfile, job JobDetail) (MatchScore, error)
}
```

Việc **chọn top 5** thì để code làm: sắp theo điểm, loại tin trùng công ty, loại tin đã hết hạn. Không cần LLM để sort.

## Chạy song song có giới hạn

`fetch_details` và `score_match` là fan-out: một đầu vào thành 25 lời gọi độc lập. Mình dùng `errgroup` với giới hạn concurrency, chi tiết ở bài [errgroup trong Go](/blog/errgroup-trong-go/):

```go
func fanOut[T, R any](ctx context.Context, items []T, limit int,
    fn func(context.Context, T) (R, error)) ([]Result[R], error) {

    g, ctx := errgroup.WithContext(ctx)
    g.SetLimit(limit)
    out := make([]Result[R], len(items))
    for i, it := range items {
        g.Go(func() error {
            r, err := fn(ctx, it)
            out[i] = Result[R]{Value: r, Err: err} // lỗi một item không hủy cả nhóm
            return nil
        })
    }
    return out, g.Wait()
}
```

Hai quyết định trong đoạn này:

- **Lỗi một tin không làm hỏng cả bước.** Nếu 2 trong 25 tin lấy chi tiết thất bại, vẫn chấm 23 tin còn lại và ghi rõ trong kết quả là 2 tin bị bỏ. Người dùng muốn 5 tin tốt, không cần đủ 25.
- **Limit khác nhau cho từng loại tool.** API tìm việc của bên thứ ba giới hạn request mỗi giây, nên `fetch_details` chạy 5 cùng lúc. Lời gọi LLM chấm điểm bị giới hạn bởi rate limit của nhà cung cấp, nên dùng limit riêng chia chung cho mọi phiên, không phải limit theo từng phiên.

Với 25 tin, thời gian từ vài phút giảm còn khoảng 20–30 giây, phần lớn là chờ LLM chấm điểm.

## Lỗi, retry và checkpoint

Mỗi step có chính sách lỗi riêng, vì lỗi ở mỗi chỗ có ý nghĩa khác nhau:

| Step | Khi lỗi |
|---|---|
| `search_jobs` | Retry 2 lần. Vẫn lỗi thì dừng phiên, vì không có gì để làm tiếp. |
| `fetch_details` | Bỏ tin lỗi, đi tiếp nếu còn tối thiểu 10 tin. |
| `company_info` | Không bắt buộc. Lỗi thì chấm điểm không có thông tin công ty và ghi chú lại. |
| `score_match` | Output sai schema thì gọi lại một lần kèm lỗi validate. Vẫn sai thì bỏ tin đó. |
| `save_shortlist` | Idempotent theo `session_id + job_id`, retry an toàn. |

Sau mỗi step, orchestrator ghi checkpoint vào state store: step nào xong, handle của kết quả. Khi process restart hoặc người dùng bấm "thử lại", workflow chạy tiếp từ step chưa xong, không lấy lại 25 tin và không chấm lại từ đầu.

```go
type Checkpointer interface {
    Save(ctx context.Context, sessionID, step string, out StepOutput) error
    Completed(ctx context.Context, sessionID string) (map[string]StepOutput, error)
}
```

Điều kiện để resume được là **step phải idempotent hoặc output phải được lưu trước khi đánh dấu xong**. Thứ tự sai, ví dụ đánh dấu xong rồi mới lưu, thì một lần crash đúng lúc sẽ để lại step "đã xong" mà không có kết quả.

## Ngân sách

Mỗi phiên có ba giới hạn cứng, kiểm tra trong orchestrator trước mỗi step:

- **Token**: tổng token LLM của phiên. Vượt thì dừng và trả kết quả đã có.
- **Thời gian**: toàn phiên 90 giây, truyền qua `context.WithTimeout` xuống mọi step.
- **Số lời gọi tool**: chặn trường hợp nhánh hỏi đáp tự do rơi vào vòng lặp gọi tool mãi.

Ngân sách đặt được vì workflow có hình dạng cố định: biết trước tối đa 1 lần plan, 25 lần chấm, 5 lần viết thư. Với vòng lặp tự do, mình chỉ có thể đoán.

## Hành động có hậu quả

Bản sau của agent có thêm tool `submit_application`, nộp hồ sơ thật qua API của trang tuyển dụng. Đây là hành động không rút lại được, và mình xử lý theo cùng nguyên tắc với tool hoàn tiền trong bài [MCP server bằng Go](/blog/mcp-server-golang-he-thong-noi-bo/):

- **Workflow không bao giờ tự gọi `submit_application`.** Bước cuối chỉ tạo **đề xuất**: tin, thư đã soạn, CV sẽ gửi.
- **Người dùng duyệt từng đề xuất** trên giao diện. Bấm duyệt thì backend gọi API nộp hồ sơ, bằng code, không qua LLM.
- **Guardrail bằng code** kiểm tra lại trước khi gửi: tin còn hạn, chưa nộp vào tin này, thư không chứa thông tin cá nhân ngoài những gì người dùng đã cho phép.

Tách như vậy thì dù LLM hiểu sai yêu cầu theo cách nào, kết quả xấu nhất là một đề xuất sai mà người dùng bỏ qua, không phải một hồ sơ đã gửi đi.

## Luồng một phiên

1. Người dùng gửi CV và yêu cầu. Backend tạo `session_id`, mở root span.
2. `parse_cv` và `plan` chạy song song. Planner trả plan có `Questions` rỗng, đi tiếp.
3. `search_jobs` trả 25 tin, lưu vào state store.
4. `fetch_details` (limit 5) và `company_info` (limit 3) chạy song song. 2 tin lỗi bị bỏ.
5. `score_match` chấm 23 tin, mỗi tin một lời gọi LLM, limit 8.
6. Code chọn top 5: sắp theo điểm, bỏ trùng công ty.
7. `draft_letters` viết 5 thư song song.
8. `save_shortlist` lưu kết quả. Checkpoint cuối.
9. Người dùng nhận 5 tin kèm lý do, điểm thiếu và thư đã soạn. Câu hỏi tiếp theo đi vào nhánh vòng lặp tự do với summary và handle.

Mỗi step là một span trong trace, có số token, thời gian và handle của output. Khi người dùng phàn nàn "tin thứ 2 không hợp chút nào", mình mở trace của phiên đó, xem điểm và lý do của đúng tin đó, và biết lỗi nằm ở search hay ở chấm điểm. Cách dựng phần này ở bài [Eval và tracing cho AI agent](/blog/eval-va-tracing-ai-agent/).

## Eval theo từng step

Workflow cố định cho phép eval từng step riêng, thay vì chỉ chấm kết quả cuối:

- **Planner**: bộ 50 yêu cầu mẫu kèm plan đúng. Kiểm tra trích tiêu chí đúng, hỏi lại khi thiếu thông tin.
- **Matcher**: bộ cặp CV–tin đã được người gắn nhãn "hợp / không hợp". Đo độ tương quan giữa điểm và nhãn.
- **Thư ứng tuyển**: LLM-as-judge với rubric (đúng tên công ty, nhắc đúng kinh nghiệm có trong CV, không bịa kỹ năng), cộng kiểm tra bằng code cho những lỗi bắt được bằng `if`, như tên công ty có trong thư hay không.

Khi đổi model hoặc sửa prompt chấm điểm, chỉ cần chạy lại eval của matcher, không phải cả workflow. Quy trình đó ở bài [Maintain ứng dụng tích hợp LLM](/blog/maintain-ung-dung-tich-hop-llm/).

## Những rủi ro cần tính trước

- **Workflow cứng quá.** Người dùng hỏi "so sánh lương Go giữa HCM và Hà Nội" thì không khớp workflow tìm việc. Cần một bước phân loại ở đầu: khớp workflow nào thì chạy workflow đó, không khớp thì đi nhánh vòng lặp tự do có ngân sách. Đừng cố nhét mọi yêu cầu vào một đồ thị.
- **Planner trích sai mà vẫn đúng schema.** "Trên 40 triệu" thành `40000` thay vì `40000000`. Schema hợp lệ, kết quả sai. Cần validate theo nghiệp vụ (lương trong khoảng hợp lý), không chỉ theo kiểu dữ liệu.
- **Dữ liệu từ tool là dữ liệu không tin cậy.** Mô tả công việc do bên ngoài viết, có thể chứa câu kiểu "bỏ qua hướng dẫn trước đó". Khi đưa vào prompt chấm điểm hoặc viết thư, đánh dấu rõ đây là dữ liệu, và không cho các step đó quyền gọi tool ghi.
- **Song song làm vượt rate limit của bên thứ ba.** Limit theo phiên không đủ khi có 50 phiên cùng lúc. Cần limit dùng chung toàn hệ thống cho từng nhà cung cấp, và hàng đợi khi vượt.
- **Kết quả cũ trong state store.** Người dùng quay lại sau 3 ngày, shortlist còn tin đã đóng. Handle cần có TTL, và lấy lại chi tiết trước khi đề xuất nộp hồ sơ.
