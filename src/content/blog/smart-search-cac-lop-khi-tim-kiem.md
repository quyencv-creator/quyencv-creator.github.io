---
title: "Smart search: các lớp phía sau một ô tìm kiếm"
description: "Một ô tìm kiếm 'thông minh' không phải là một thuật toán, mà là nhiều lớp xếp chồng: hiểu câu hỏi, lấy ứng viên bằng từ khóa và vector, gộp kết quả, xếp hạng lại theo nghiệp vụ, trình bày, và học từ hành vi người dùng. Bài viết đi qua từng lớp với một ví dụ tìm sản phẩm của shop thời trang, lý do tồn tại của mỗi lớp, và phác thảo bằng Go."
pubDate: 2026-12-15
tags: [ai, golang, backend, architecture]
draft: false
---

## Bài toán

Một shop thời trang có khoảng 50 nghìn sản phẩm. Ô tìm kiếm hiện tại dùng `LIKE '%từ khóa%'` trên tên sản phẩm. Khách gõ:

> áo khoác nam chống nước dưới 500k

Kết quả: không có gì. Không sản phẩm nào có tên chứa nguyên cụm đó. Trong khi kho có 30 chiếc áo khoác gió nam, nhiều chiếc có mô tả "chống thấm", giá 390 đến 490 nghìn.

Những lỗi tương tự xảy ra hằng ngày:

- `ao khoac` (không dấu) không ra gì.
- `áo khoát` (sai chính tả) không ra gì.
- `jacket` không ra áo khoác.
- `SM-221` (mã sản phẩm) ra cả chục sản phẩm có chữ "SM" trong mô tả, sản phẩm đúng nằm ở trang 2.

Phân tích log tìm kiếm cho thấy một phần đáng kể lượt tìm trả về rỗng hoặc khách không bấm vào kết quả nào. Mỗi lượt như vậy là một khách có ý định mua mà không tìm thấy hàng.

"Smart search" không phải là thay `LIKE` bằng một thuật toán xịn hơn. Nó là **nhiều lớp**, mỗi lớp giải quyết một kiểu lỗi trên.

## Tổng quan các lớp

```
"áo khoác nam chống nước dưới 500k"
            │
            ▼
┌──────────────────────────────┐
│ 1. Hiểu câu hỏi              │  chuẩn hóa, sửa lỗi, đồng nghĩa,
│    (query understanding)     │  tách bộ lọc: nam, giá < 500k
└──────────────┬───────────────┘
               ▼
┌──────────────────────────────┐
│ 2. Lấy ứng viên (retrieval)  │  từ khóa (BM25) ─┐
│                              │  vector ─────────┼─► vài trăm ứng viên
│                              │  + bộ lọc cứng ──┘
└──────────────┬───────────────┘
               ▼
┌──────────────────────────────┐
│ 3. Gộp kết quả (fusion)      │  trộn hai danh sách thành một
└──────────────┬───────────────┘
               ▼
┌──────────────────────────────┐
│ 4. Xếp hạng lại (rerank)     │  độ liên quan + còn hàng + bán chạy
│                              │  + đánh giá + cá nhân hóa
└──────────────┬───────────────┘
               ▼
┌──────────────────────────────┐
│ 5. Trình bày                 │  highlight, bộ lọc gợi ý,
│                              │  "có phải bạn muốn tìm", không có kết quả
└──────────────┬───────────────┘
               ▼
          Khách xem, bấm, mua
               │
┌──────────────▼───────────────┐
│ 6. Đo lường và phản hồi      │  log mọi lượt tìm, lượt bấm, lượt mua
└──────────────────────────────┘  → cải thiện lớp 1-4
```

Không phải hệ thống nào cũng cần đủ sáu lớp ngay từ đầu. Nhưng hiểu từng lớp giúp biết khi một lượt tìm thất bại thì nó hỏng ở đâu.

## Lớp 1: hiểu câu hỏi

Mục tiêu: biến câu khách gõ thành một truy vấn có cấu trúc trước khi chạm vào dữ liệu.

```go
type ParsedQuery struct {
    Raw        string   // "áo khoác nam chống nước dưới 500k"
    Normalized string   // "ao khoac nam chong nuoc"
    Terms      []string // từ khóa còn lại sau khi tách bộ lọc
    Synonyms   []string // "jacket", "áo gió"
    Filters    Filters  // Gender: "nam", PriceMax: 500000
    Intent     string   // "product_search", "sku_lookup", "order_lookup"
}

type QueryParser interface {
    Parse(ctx context.Context, raw string) (ParsedQuery, error)
}
```

Các bước bên trong, xếp từ rẻ tới đắt:

- **Chuẩn hóa**: chữ thường, bỏ dấu tiếng Việt cho bản tìm song song, gộp khoảng trắng. Chỉ riêng việc lưu thêm một bản không dấu đã sửa được lỗi `ao khoac`.
- **Nhận diện mã**: câu khớp mẫu mã sản phẩm như `SM-221` hay mã đơn hàng thì đi thẳng sang tra cứu chính xác, bỏ qua mọi lớp khác. Khách gõ mã nghĩa là biết chính xác mình muốn gì.
- **Sửa chính tả**: so với từ điển được xây từ chính tên sản phẩm và các lượt tìm thành công trước đó. `khoát` thành `khoác`.
- **Đồng nghĩa**: bảng đồng nghĩa theo nghiệp vụ: `jacket` thành `áo khoác`, `áo gió` cũng là `áo khoác`, `chống nước` cũng là `chống thấm`. Bảng này do đội nội dung bổ sung dần từ log tìm kiếm, không phải từ một từ điển chung.
- **Tách bộ lọc**: `dưới 500k` thành `PriceMax: 500000`, `nam` thành `Gender: nam`. Phần lớn làm được bằng quy tắc và regex. Với câu phức tạp hơn, có thể dùng một model ngôn ngữ nhỏ để trích bộ lọc ra dạng có cấu trúc, như cách mình phân tích ở bài [Tìm việc bằng AI](/blog/tim-viec-bang-ai-llm-search/).

Lý do tách bộ lọc ra khỏi từ khóa: "dưới 500k" không phải là thứ để tìm trong mô tả sản phẩm. Nếu để nguyên trong từ khóa, hệ thống sẽ đi tìm những sản phẩm có chữ "500k", vô nghĩa. Còn nếu thành bộ lọc, nó loại chính xác mọi sản phẩm trên 500 nghìn.

## Lớp 2: lấy ứng viên

Mục tiêu: từ 50 nghìn sản phẩm, lấy ra vài trăm ứng viên có khả năng liên quan, **nhanh**. Ở lớp này, ưu tiên không bỏ sót hơn là chính xác. Xếp hạng tinh để lớp sau lo.

Dùng song song hai cách tìm, vì mỗi cách giỏi một việc:

**Tìm theo từ khóa (full-text, xếp hạng BM25).** Chạy trên Elasticsearch, OpenSearch, hoặc full-text search của Postgres.

- Giỏi: mã sản phẩm, tên thương hiệu, từ chính xác. Khách gõ "Uniqlo" phải ra đúng Uniqlo.
- Kém: khác từ cùng nghĩa. "Chống nước" không tự khớp với "chống thấm" nếu không có bảng đồng nghĩa.

**Tìm theo vector (semantic search).** Câu hỏi và mô tả sản phẩm đều được chuyển thành vector, tìm những vector gần nhất. Nếu chưa rõ phần này hoạt động thế nào, đọc bài [Vector database là gì](/blog/vector-database-la-gi/).

- Giỏi: hiểu ý. "Áo mặc đi mưa" vẫn khớp với áo khoác chống thấm.
- Kém: mã sản phẩm, con số, tên riêng. Vector của `SM-221` và `SM-212` gần như giống hệt nhau.

**Bộ lọc cứng** từ lớp 1 áp lên **cả hai** nhánh: giới tính, khoảng giá, còn hàng, đang bán. Áp bộ lọc ngay ở đây thay vì lọc sau, để vài trăm ứng viên lấy ra đều hợp lệ.

```go
type Retriever interface {
    Retrieve(ctx context.Context, q ParsedQuery, limit int) ([]Candidate, error)
}

type Candidate struct {
    ProductID string
    Score     float64
    Source    string // "keyword" hoặc "vector"
}
```

Hai retriever chạy song song bằng `errgroup` (xem bài [errgroup trong Go](/blog/errgroup-trong-go/)). Một nhánh lỗi hoặc chậm quá thời hạn thì vẫn trả kết quả từ nhánh còn lại. Tìm kiếm kém một chút vẫn tốt hơn trang lỗi.

## Lớp 3: gộp kết quả

Hai nhánh trả về hai danh sách với hai loại điểm khác hẳn nhau: điểm BM25 có thể là 12.7, điểm cosine là 0.83. Không cộng thẳng được.

Cách đơn giản và ổn định nhất là **Reciprocal Rank Fusion (RRF)**: bỏ qua điểm, chỉ dùng **thứ hạng**. Sản phẩm đứng hạng *r* trong một danh sách được `1 / (k + r)` điểm, với `k` thường là 60. Cộng điểm từ cả hai danh sách.

```go
func rrf(lists [][]Candidate, k float64) map[string]float64 {
    score := map[string]float64{}
    for _, list := range lists {
        for rank, c := range list {
            score[c.ProductID] += 1.0 / (k + float64(rank+1))
        }
    }
    return score
}
```

Sản phẩm xuất hiện ở cả hai danh sách được cộng điểm hai lần, tự nhiên nổi lên trên. Đó thường là sản phẩm vừa khớp từ khóa vừa khớp ý nghĩa, đúng thứ khách cần.

## Lớp 4: xếp hạng lại theo nghiệp vụ

Sau khi gộp, đã có danh sách sản phẩm **liên quan**. Nhưng liên quan chưa đủ để xếp hạng trên một trang bán hàng:

- Chiếc áo khớp nhất nhưng **hết size phổ biến** không nên đứng đầu.
- Chiếc áo **bán chạy, đánh giá 4.8 sao** nên được đẩy lên so với chiếc gần như không ai mua.
- Khách hay mua **size L, tông màu tối** thì ưu tiên những sản phẩm phù hợp.

Lớp rerank kết hợp điểm liên quan với các tín hiệu nghiệp vụ:

```go
type Signals struct {
    Relevance   float64 // từ lớp 3
    InStockRate float64 // tỉ lệ size còn hàng
    Sales30d    float64 // đã chuẩn hóa về 0-1
    Rating      float64
    Personal    float64 // độ hợp với lịch sử của khách, 0 nếu khách lạ
}

func score(s Signals, w Weights) float64 {
    return w.Relevance*s.Relevance +
        w.Stock*s.InStockRate +
        w.Sales*s.Sales30d +
        w.Rating*s.Rating +
        w.Personal*s.Personal
}
```

Vài quyết định thiết kế ở lớp này:

- **Độ liên quan luôn có trọng số lớn nhất.** Nếu bán chạy được đẩy quá mạnh, khách tìm áo khoác sẽ thấy chiếc áo thun bán chạy nhất shop. Kết quả "liên quan" nhưng sai ý thì khách mất niềm tin vào ô tìm kiếm.
- **Trọng số nằm trong config**, không nằm trong code. Đội kinh doanh muốn đẩy hàng tồn trong mùa sale thì chỉnh config và đo kết quả, không cần deploy.
- **Rerank bằng model chuyên dụng** (cross-encoder, hoặc LLM chấm điểm) cho kết quả liên quan tốt hơn, nhưng chậm và đắt hơn. Nếu dùng, chỉ áp cho khoảng 20 tới 50 ứng viên đầu, không áp cho cả vài trăm.

## Lớp 5: trình bày

Lớp này hay bị xem nhẹ, nhưng là thứ khách nhìn thấy:

- **Highlight** đoạn khớp trong tên và mô tả, để khách biết vì sao sản phẩm này hiện ra.
- **Hiển thị bộ lọc đã hiểu**: "Đang lọc: Nam · Dưới 500.000đ" kèm nút bỏ từng bộ lọc. Nếu lớp 1 hiểu sai, khách sửa được bằng một cú bấm thay vì phải gõ lại.
- **Bộ lọc gợi ý (facet)**: thương hiệu, màu, size, có số lượng sản phẩm kèm theo, tính trên tập kết quả hiện tại.
- **"Có phải bạn muốn tìm..."** khi đã sửa chính tả, kèm link tìm đúng nguyên văn khách gõ.
- **Không có kết quả thì không để trang trống.** Nới dần bộ lọc (bỏ khoảng giá, rồi bỏ giới tính) và nói rõ đã nới gì: "Không có áo khoác nam chống nước dưới 500k. Đây là những mẫu dưới 650k."

## Lớp 6: đo lường và phản hồi

Không có lớp này thì năm lớp trên không bao giờ tốt lên. Mỗi lượt tìm được log lại:

```go
type SearchEvent struct {
    SearchID    string
    Query       string
    Parsed      ParsedQuery
    ResultIDs   []string // thứ tự đã hiển thị
    ClickedID   string
    ClickedRank int
    Purchased   bool
    LatencyMs   int
}
```

Từ log này, mỗi tuần đội xem:

- **Tỉ lệ tìm không ra kết quả**, và danh sách những câu không ra kết quả nhiều nhất. Đây là nguồn bổ sung bảng đồng nghĩa và từ điển chính tả tốt nhất. Ví dụ phát hiện khách hay gõ "áo phao" mà shop gọi là "áo lông vũ".
- **Tỉ lệ bấm và vị trí bấm trung bình.** Khách thường bấm vào kết quả thứ 7 thì xếp hạng đang sai.
- **Tỉ lệ mua sau khi tìm.** Thước đo cuối cùng cho cả hệ thống.

Mỗi thay đổi ở lớp 1 đến 4, như thêm đồng nghĩa, đổi trọng số hay đổi mô hình embedding, nên được chạy A/B test, hoặc ít nhất chạy lại trên một bộ câu tìm mẫu có kết quả mong đợi trước khi đưa lên production.

## Ghép lại trong Go

Toàn bộ luồng là một chuỗi interface nhỏ. Mỗi lớp thay được độc lập:

```go
type SearchService struct {
    parser   QueryParser
    keyword  Retriever
    vector   Retriever
    exact    ExactLookup
    reranker Reranker
    events   EventLogger
}

func (s *SearchService) Search(ctx context.Context, raw string, user User) (Result, error) {
    q, err := s.parser.Parse(ctx, raw)
    if err != nil {
        return Result{}, err
    }
    if q.Intent == "sku_lookup" {
        return s.exact.BySKU(ctx, q.Terms[0]) // mã sản phẩm: tra thẳng
    }

    var kw, vec []Candidate
    g, gctx := errgroup.WithContext(ctx)
    g.Go(func() error { kw, _ = s.keyword.Retrieve(gctx, q, 200); return nil })
    g.Go(func() error { vec, _ = s.vector.Retrieve(gctx, q, 200); return nil })
    _ = g.Wait() // một nhánh lỗi vẫn dùng nhánh còn lại

    fused := rrf([][]Candidate{kw, vec}, 60)
    ranked := s.reranker.Rank(ctx, fused, user)

    res := buildResult(q, ranked) // highlight, facet, nới bộ lọc nếu rỗng
    s.events.Log(ctx, q, res)
    return res, nil
}
```

Cấu trúc này cũng cho phép làm dần: bắt đầu chỉ với lớp 1 (chuẩn hóa, bỏ dấu, nhận diện mã) và tìm theo từ khóa, đo tỉ lệ không ra kết quả. Thêm đồng nghĩa và tách bộ lọc. Thêm nhánh vector và RRF khi đã có đủ dữ liệu để thấy nó giúp được gì. Rerank và cá nhân hóa đến sau cùng.

## Những rủi ro cần tính trước

- **Đồng bộ dữ liệu.** Sản phẩm đổi giá hay hết hàng trong database nhưng index tìm kiếm chưa cập nhật thì khách thấy giá sai, bấm vào thì hết hàng. Cần cập nhật index theo sự kiện (ví dụ qua [outbox](/blog/outbox-pattern-golang/)), không chỉ chạy lại định kỳ mỗi đêm.
- **Độ trễ cộng dồn.** Mỗi lớp thêm vài chục mili giây, cộng lại vượt quá mức khách chấp nhận. Đặt ngân sách thời gian cho từng lớp, lớp nào quá hạn thì bỏ qua và dùng kết quả của lớp trước.
- **Đổi mô hình embedding là phải tạo lại toàn bộ vector.** Cần quy trình chạy song song index cũ và mới, so kết quả, rồi mới chuyển.
- **Bảng đồng nghĩa sai còn tệ hơn không có.** Thêm "áo" đồng nghĩa với "áo khoác" là mọi lượt tìm áo thun đều lẫn áo khoác. Mỗi thay đổi bảng đồng nghĩa phải chạy lại bộ câu tìm mẫu.
- **Cá nhân hóa quá đà.** Khách từng mua đồ nữ làm quà, từ đó chỉ thấy đồ nữ. Giữ trọng số cá nhân hóa nhỏ, và cho khách thấy rõ bộ lọc đang áp dụng.
