---
title: "MCP server đặt ở đâu: gọi API nội bộ, nhúng vào service, hay tách deployment dùng chung code"
description: "MCP server có bắt buộc phải gọi HTTP API của service nội bộ không? Có nên viết riêng API cho MCP? Sao không nhúng MCP vào chính service đang chạy? Bài viết phân tích ba cách đặt MCP trong một hệ thống ecommerce Go, chỗ dễ sai nhất của mỗi cách - đặc biệt là phân quyền - và cách chọn theo từng domain."
pubDate: 2026-12-09
tags: [ai, golang, backend, architecture]
draft: false
---

Ở bài [MCP server bằng Go cho hệ thống nội bộ](/blog/mcp-server-golang-he-thong-noi-bo/), mình vẽ MCP server như một lớp mỏng đứng trước API nội bộ: nhận lời gọi tool, gọi sang order service qua HTTP, trả kết quả. Sau bài đó, câu hỏi mình nhận nhiều nhất là:

- Vậy mỗi MCP server đều phải gọi API nội bộ à?
- Nếu API hiện có không hợp với LLM, có phải viết thêm một bộ API riêng cho MCP không?
- Sao không để code MCP ngay trong service, deploy chung, mà phải tách ra một instance riêng?

Câu trả lời ngắn: **MCP không bắt buộc phải gọi qua HTTP**. MCP là một **delivery adapter**, cùng loại với REST handler hay gRPC handler. Nó có thể gọi thẳng service layer trong cùng codebase, và không phải lý do để dựng thêm một microservice.

Có ba cách đặt MCP vào hệ thống. Mỗi cách hợp với một hoàn cảnh khác nhau, và mỗi cách có một chỗ rất dễ làm sai.

## Bối cảnh

Một hệ thống ecommerce viết bằng Go, gồm mấy service: Order, Payment, Inventory, Shipping. Đội vận hành muốn dùng AI để tra đơn, xem tồn kho, kiểm tra trạng thái thanh toán. Về sau có thể cho AI hủy đơn, nhưng phải có người duyệt.

Order service hiện có kiến trúc phân lớp quen thuộc:

```
HTTP handler  →  service layer  →  repository  →  PostgreSQL
(Gin)            (business logic)   (SQL)
```

Câu hỏi là: tool `get_order` của MCP nên cắm vào tầng nào?

## Cách 1: MCP nằm trong chính service

MCP adapter là một package nữa trong order service, đứng cạnh HTTP handler và gọi cùng service layer.

```
                 ┌──────────── order-service (1 deployment) ────────────┐
 Web/App ──HTTP─►│ http handler ─┐                                      │
                 │               ├─► OrderService ─► repository ─► DB   │
 AI client ─MCP─►│ mcp adapter ──┘   GetOrder, CancelOrder, Search      │
                 └──────────────────────────────────────────────────────┘
```

```
order-service/
├── cmd/api/main.go          // khởi động cả HTTP và MCP
├── internal/
│   ├── domain/
│   ├── service/order_service.go
│   ├── handler/http_handler.go
│   └── mcp/
│       ├── server.go
│       └── tools.go
└── go.mod
```

Business logic chỉ viết một lần:

```go
func (s *OrderService) GetOrder(ctx context.Context, id string) (*Order, error) {
    return s.repo.FindByID(ctx, id)
}
```

HTTP handler và MCP tool cùng gọi nó:

```go
// HTTP
func (h *OrderHandler) GetOrder(c *gin.Context) {
    order, err := h.service.GetOrder(c.Request.Context(), c.Param("id"))
    // ...
}

// MCP tool
func (t *OrderTools) GetOrder(ctx context.Context, req *mcp.CallToolRequest,
    in GetOrderInput) (*mcp.CallToolResult, GetOrderOutput, error) {

    order, err := t.service.GetOrder(ctx, in.OrderID)
    if err != nil {
        return nil, GetOrderOutput{}, toToolError(err) // không trả lỗi SQL thô cho LLM
    }
    return nil, toToolOutput(order), nil
}
```

Được gì:

- Không có lời gọi HTTP nội bộ giữa MCP và order service.
- Không lặp business logic.
- Không thêm deployment, không thêm pipeline.

Mất gì:

- **MCP và API phục vụ khách chạy chung process.** Một tool `search_orders` bị LLM gọi với khoảng thời gian quá rộng sẽ ăn CPU và kết nối database của chính API đang phục vụ khách mua hàng.
- **Deploy MCP là deploy cả order service.** Sửa mô tả của một tool cũng phải rollout service quan trọng nhất hệ thống.
- **Service phụ thuộc thêm MCP SDK.** Chuẩn MCP còn đang thay đổi khá nhanh, mỗi lần nâng SDK là một lần đụng vào service chính.

Hợp khi: service nhỏ hoặc nội bộ, traffic MCP thấp, và đội muốn thử nhanh.

## Cách 2: tách deployment, dùng chung code

Cùng một module Go, build ra hai binary. Hai binary dùng chung `domain`, `service`, `repository`, chỉ khác lớp adapter ở ngoài cùng.

```
order-service/
├── cmd/
│   ├── api/main.go     // chỉ HTTP
│   └── mcp/main.go     // chỉ MCP
└── internal/
    ├── domain/
    ├── service/
    ├── repository/
    ├── http/
    └── mcp/
```

```bash
go build -o order-api ./cmd/api
go build -o order-mcp ./cmd/mcp
```

```
Kubernetes
├── order-api   (3 pod)   ← khách hàng, web, app
└── order-mcp   (2 pod)   ← AI client nội bộ
```

Được gì so với cách 1:

- Scale, restart, giới hạn CPU và RAM độc lập.
- Network policy riêng: `order-mcp` chỉ nhận traffic từ mạng nội bộ, không bao giờ đứng sau load balancer public.
- Deploy MCP mà không đụng vào API phục vụ khách.
- Vẫn không lặp logic và không có lời gọi HTTP nội bộ.

Hai điều hay bị bỏ qua:

**Chung code không có nghĩa là chung state.** Mỗi binary có connection pool, cache trong bộ nhớ và rate limiter riêng. Nếu `order-api` có 3 pod, mỗi pod 20 kết nối, và `order-mcp` có 2 pod, mỗi pod 20 kết nối, tổng là 100 kết nối tới cùng một database. Phải tính chung một ngân sách kết nối. Pool của MCP nên nhỏ hơn hẳn, và tốt nhất là trỏ vào **read replica** cho các tool chỉ đọc.

**Chung database thì không cô lập hoàn toàn.** Tách deployment cô lập được CPU, RAM và lỗi crash của process. Nhưng một truy vấn nặng từ MCP vẫn làm chậm database mà API đang dùng. Muốn cô lập thật thì cần replica riêng, statement timeout ngắn cho user database của MCP, và giới hạn số tool call chạy đồng thời.

Hợp khi: service quan trọng, có traffic thật, và đội sở hữu codebase của service đó.

## Cách 3: MCP gateway gọi API có sẵn

Một MCP server trung tâm, chuyển lời gọi tool thành lời gọi HTTP hoặc gRPC tới các service. Đây là kiến trúc của bài MCP server bằng Go trước đó.

```
AI client ──MCP──► MCP gateway ──HTTP/gRPC──┬─► Order API
                   (tool registry,          ├─► Payment API
                    auth, policy, audit)    ├─► Inventory API
                                            └─► Shipping API
```

- Các service không cần biết MCP là gì.
- Phân quyền vẫn nằm ở API hiện có, vì gateway gọi API bằng danh tính của người dùng.
- Thêm một bước mạng, và gateway trở thành một điểm phải scale và bảo vệ cẩn thận. Nếu gateway có 100 tool của 10 domain, nó dễ thành một monolith mới mà không đội nào thật sự sở hữu.

Hợp khi: **không sở hữu codebase** của service đó (service của đội khác, hệ thống legacy, phần mềm mua về, API của bên thứ ba), hoặc cần một điểm tập trung để quản lý tool.

## Vậy có phải viết API riêng cho MCP không

Không cần một bộ API riêng. Nhưng **tool không nên là bản sao một-một của API**, dù dùng cách nào:

- API `GET /orders/:id` trả về 80 trường cho frontend. Tool `get_order` nên trả về khoảng 10 trường mà LLM cần, đã đổi mã trạng thái thành chữ dễ hiểu, và đã che số điện thoại.
- Đội vận hành hỏi "đơn này sao chưa giao". Một tool `get_order_status_explained` gộp dữ liệu đơn, vận chuyển và lần cập nhật cuối có ích hơn ba tool riêng lẻ mà LLM phải tự ghép.
- 100 endpoint không nên thành 100 tool. Càng nhiều tool, LLM càng dễ chọn sai.

Với cách 1 và 2, phần "định hình cho LLM" nằm trong package `mcp`: hàm `toToolOutput`, mô tả tool, thông báo lỗi. Với cách 3, nó nằm trong gateway. Không cách nào cần đụng vào API hiện có.

## Chỗ dễ sai nhất: gọi thẳng service layer là bỏ qua middleware

Đây là phần mà phiên bản đầu tiên của mình bỏ sót, và là rủi ro lớn nhất của cách 1 và 2.

Trong hầu hết codebase, **phân quyền nằm ở middleware HTTP**: xác thực token, kiểm tra người dùng có quyền xem đơn của shop này không, rate limit, ghi audit. Service layer tin rằng ai gọi tới nó đều đã qua những bước đó.

```
HTTP request ─► [auth] ─► [permission] ─► [rate limit] ─► [audit] ─► handler ─► service
MCP request  ─────────────────────────────────────────────────────► tool ────► service
                     ↑ toàn bộ chỗ này bị bỏ qua
```

Khi MCP tool gọi thẳng `service.GetOrder`, mọi lớp đó không chạy. Kết quả là AI xem được đơn của mọi shop, không bị giới hạn tốc độ, và không để lại dấu vết. Cách 3 không gặp vấn đề này vì nó đi qua API, mà API đã có middleware.

Có hai cách sửa, và nên làm cả hai:

**Đưa phân quyền xuống service layer.** Service nhận danh tính người gọi và tự kiểm tra, không tin vào tầng trên:

```go
type Actor struct {
    UserID string
    ShopID string
    Roles  []string
    Via    string // "http" hoặc "mcp", để audit và áp chính sách riêng
}

func (s *OrderService) GetOrder(ctx context.Context, actor Actor, id string) (*Order, error) {
    order, err := s.repo.FindByID(ctx, id)
    if err != nil {
        return nil, err
    }
    if !s.policy.CanView(actor, order) {
        return nil, ErrForbidden
    }
    return order, nil
}
```

**MCP adapter có middleware riêng, tương đương HTTP.** Xác thực token của người dùng thật (không phải một service account dùng chung cho AI), dựng `Actor`, rate limit theo người dùng, ghi audit mỗi lần gọi tool. Cách bọc tool bằng middleware mình đã viết trong bài MCP server bằng Go.

Nếu không làm được việc đưa phân quyền xuống service layer, ví dụ vì codebase lớn và phân quyền rải rác trong handler, thì **cách 3 an toàn hơn** dù chậm hơn một bước mạng. Đây là một lý do quan trọng để chọn gateway, và hay bị bỏ qua khi so sánh.

## Tool ghi phải khác tool đọc

`cancel_order` dùng chung `service.CancelOrder` với nút Hủy trên trang quản trị. Dùng chung logic là đúng, nhưng **chính sách gọi phải khác**:

- Người bấm nút Hủy trên trang quản trị là người, đã nhìn đơn và quyết định.
- LLM gọi `cancel_order` có thể do hiểu sai câu hỏi, hoặc do dữ liệu nó đọc chứa câu lệnh chèn vào.

Nên với tool ghi, MCP adapter không gọi thẳng `CancelOrder`. Nó tạo một **đề xuất hủy đơn**, chờ người duyệt, rồi code mới thực thi. Trường `Actor.Via = "mcp"` giúp service áp chính sách này mà không cần sửa logic hủy đơn. Thiết kế chi tiết có ở bài [Guardrail cho AI agent xử lý sự cố](/blog/guardrail-cho-agent-xu-ly-su-co/).

Với Payment, mình chỉ mở **tool đọc** qua MCP: xem trạng thái thanh toán, xem lịch sử giao dịch. Không có tool hoàn tiền hay hủy giao dịch nào, kể cả có người duyệt. Những thao tác đó vẫn làm qua trang quản trị như cũ.

## Transport và mạng

Hai điểm thực tế khi chọn cách 1 hoặc 2:

- MCP chạy chung hoặc cạnh service thì dùng **Streamable HTTP**, không dùng stdio. Stdio chỉ hợp với server chạy local trên máy developer.
- Ở cách 1, đặt endpoint MCP trên **port riêng**, không phải một path trên router public. Như vậy network policy chặn được MCP từ internet mà không ảnh hưởng API. Ví dụ API nghe ở `:8080` sau load balancer, MCP nghe ở `:9090` chỉ mở trong mạng nội bộ.

## Nhiều MCP server thì AI client kết nối thế nào

Nếu Order, Payment, Inventory mỗi domain một MCP server theo cách 2, người dùng Claude Desktop hay chatbot nội bộ phải cấu hình bốn, năm server. Mỗi server lại đăng nhập riêng.

Thực tế hay gặp là **kết hợp cách 2 và cách 3**: mỗi domain có MCP adapter riêng, phía trước có một gateway mỏng chỉ lo tìm tool, xác thực tập trung và chuyển tiếp. Gateway không chứa logic nghiệp vụ và không biến thành monolith. Logic vẫn nằm ở từng domain, do đội sở hữu domain đó quản lý.

```
AI client ─► MCP gateway (auth, tool registry, routing)
               ├─► order-mcp      (cách 2, chung code với order-api)
               ├─► payment-mcp    (cách 2, chỉ tool đọc)
               ├─► inventory-mcp  (cách 2)
               └─► shipping API   (cách 3, gọi API hiện có)
```

## Khi hệ thống có hàng trăm tool

Phần trên đủ cho bốn domain và vài chục tool. Để thấy vì sao quản lý tool trở thành một bài toán riêng, hãy đi theo hệ thống ecommerce này khi nó lớn lên.

Một năm sau, hệ thống có 7 domain: Order, Payment, Inventory, Shipping, Promotion, Customer, Seller. Mỗi đội đã quen với MCP, mỗi đội tự viết tool. Tổng cộng khoảng 140 tool. Có ba agent dùng chúng: agent chăm sóc khách, agent hỗ trợ seller, và một trợ lý nội bộ cho đội vận hành. Lúc đầu, cách đơn giản nhất là cho cả ba agent kết nối tới mọi MCP server. Dưới đây là những gì đã hỏng, và mỗi lần hỏng dẫn tới thay đổi gì.

### Tình huống 1: khách nhờ hủy đơn, agent hủy giao dịch thanh toán

Khách nhắn: "Hủy đơn A1029 giúp em, em đặt nhầm." Agent chăm sóc khách có trong tay cả `order.cancel` lẫn `payment.void_transaction`. Mô tả của hai tool nghe khá giống nhau: một cái "hủy đơn hàng", một cái "hủy giao dịch của đơn hàng". Agent chọn tool thứ hai. Tiền được hoàn cho khách, nhưng đơn vẫn ở trạng thái chờ giao và kho vẫn đóng gói.

May là `payment.void_transaction` cần người duyệt, nên nhân viên thấy đề xuất lạ và từ chối. Nhưng câu hỏi đặt ra: **vì sao agent chăm sóc khách lại nhìn thấy một tool của đội Payment?**

**Thay đổi: bộ tool theo agent.** Mỗi agent có một danh sách tool được phép, khai báo trong registry. Agent chăm sóc khách chỉ còn 12 tool: tra đơn, tra vận chuyển, tạo yêu cầu hủy đơn, tạo yêu cầu đổi trả, đọc chính sách. Không có tool nào của Payment hay Seller.

```yaml
toolsets:
  customer-support:
    - order.get
    - order.request_cancel      # tạo đề xuất, không hủy trực tiếp
    - shipping.get_tracking
    - returns.request
    - policy.search
  seller-assistant:
    - seller.*                  # mọi tool của domain seller
    - order.list_by_seller
    - inventory.get_stock
```

Ít tool hơn thì có ít cặp tool dễ nhầm hơn. Đây là thay đổi rẻ nhất mà có tác dụng lớn nhất.

### Tình huống 2: trợ lý nội bộ chậm và đắt dù câu hỏi rất ngắn

Trợ lý cho đội vận hành thì cần nhiều tool thật: hôm nay hỏi tồn kho, mai hỏi khuyến mãi, ngày kia hỏi trạng thái thanh toán. Không thể cắt xuống còn 12 tool như agent chăm sóc khách.

Khi xem trace, đội thấy một câu hỏi rất ngắn như "Tồn kho áo SM-221 ở kho Thủ Đức còn bao nhiêu?" mà phần input đã gần 20 nghìn token. Gần như toàn bộ là mô tả và schema của 140 tool, mỗi tool trung bình khoảng 150 token. Mỗi câu hỏi đều trả tiền cho 140 mô tả tool, dù chỉ dùng tới một.

**Thay đổi: chọn tool động.** Mô tả của mọi tool được đánh index. Trước mỗi lượt, hệ thống tìm những tool liên quan nhất với câu hỏi rồi chỉ đưa những tool đó cho model:

```go
type ToolSelector interface {
    // Trả về tối đa k tool liên quan nhất, chỉ trong phạm vi agent được phép.
    Select(ctx context.Context, agent string, question string, k int) ([]ToolSpec, error)
}
```

Với câu hỏi về tồn kho, selector trả về khoảng 8 tool: `inventory.get_stock`, `inventory.list_warehouses`, `inventory.get_reserved`, `order.list_pending_by_sku`... Model chọn trong 8 tool thay vì 140. Input giảm từ gần 20 nghìn token xuống còn khoảng 2 nghìn.

Hai chi tiết quan trọng:

- **Selector chỉ tìm trong bộ tool của agent.** Chọn tool động không thay thế phân quyền. Nó chỉ thu hẹp thêm bên trong phạm vi đã được phép.
- **Luôn kèm vài tool nền.** Ví dụ `policy.search` và `handoff_to_human` lúc nào cũng có mặt, để agent luôn có đường lui khi selector tìm sai.

### Tình huống 3: hai tool `get_order` trả về hai kết quả khác nhau

Đội Order có tool `get_order`. Đội chăm sóc khách, cần thêm thông tin vận chuyển, viết thêm một tool cũng tên `get_order` trong MCP server của họ, gộp đơn hàng với tracking. Trợ lý nội bộ kết nối cả hai server. Có lúc nó gọi tool này, có lúc gọi tool kia. Cùng một đơn, lúc thì có thông tin vận chuyển, lúc thì không. Người dùng tưởng dữ liệu bị lỗi.

**Thay đổi: namespace và đội sở hữu bắt buộc trong registry.** Mỗi tool có tên dạng `domain.action`, và mỗi domain chỉ một đội được đăng ký tool:

```go
type ToolSpec struct {
    Name        string   // "order.get" - registry từ chối tên không có namespace
    Owner       string   // "team-order" - chỉ team-order được đăng ký tool order.*
    Version     string
    Status      string   // "stable", "beta", "deprecated"
    Risk        string   // "read", "write", "write_needs_approval"
    Scopes      []string
    Description string
    Backend     string
}
```

Tool gộp của đội chăm sóc khách được đổi thành `support.get_order_overview`, mô tả rõ là gộp đơn hàng và vận chuyển. Không còn hai tool trùng tên. Trường `Owner` còn trả lời được một câu hỏi khác: lúc 2 giờ sáng, khi `support.get_order_overview` lỗi liên tục, cần gọi ai dậy.

### Tình huống 4: một tool ghi lọt qua mà không cần duyệt

Đội Inventory thêm tool `inventory.adjust_stock` để seller nhờ trợ lý điều chỉnh tồn kho. Người viết tool quên đánh dấu đây là tool ghi. Nó lên production như một tool bình thường, agent gọi được mà không cần ai duyệt. Phải một tuần sau, khi đối soát kho thấy chênh lệch, đội mới phát hiện.

**Thay đổi: mức rủi ro là trường bắt buộc, và gateway áp chính sách theo trường đó.**

- Registry từ chối đăng ký tool thiếu `Risk`.
- Tool có `Risk: write_needs_approval` thì gateway tự chuyển mọi lời gọi thành đề xuất chờ duyệt. Đội domain không phải tự viết luồng duyệt, và cũng không thể quên.
- CI của mỗi đội có một kiểm tra đơn giản: tool có tên chứa `create`, `update`, `delete`, `adjust`, `cancel` mà khai báo `Risk: read` thì báo lỗi, buộc người review xác nhận.

### Tình huống 5: đổi tên tham số, agent âm thầm sai suốt hai tuần

Đội Order dọn code, đổi tham số của `order.get` từ `order_id` thành `id`. Code của đội chạy test vẫn xanh. Nhưng prompt của agent chăm sóc khách có ví dụ dùng `order_id`, và model tiếp tục gọi tool với tham số cũ. Tool trả lỗi, agent xin lỗi khách rồi chuyển cho nhân viên. Tỉ lệ chuyển người tăng dần trong hai tuần, mà không ai nối được nó với một commit đổi tên tham số.

**Thay đổi: schema của tool là một hợp đồng.**

- **Contract test**: đổi schema mà không tăng version chính thì CI báo lỗi. Muốn đổi thì thêm version mới, giữ version cũ chạy song song một thời gian.
- **Eval chọn tool chạy khi tool thay đổi**: bộ câu hỏi mẫu kiểm tra model có chọn đúng tool và truyền đúng tham số không. Sửa mô tả hay schema tool đều phải chạy lại, giống sửa code. Cách dựng eval ở bài [Eval và tracing cho AI agent](/blog/eval-va-tracing-ai-agent/).
- **Metric theo từng tool trên gateway**: tỉ lệ lỗi tham số của `order.get` tăng vọt ngay sau một lần deploy là thứ cảnh báo bắt được trong vài phút, không phải hai tuần.

### Tình huống 6: 140 tool, nhưng một phần ba gần như không ai gọi

Khi gateway đã ghi metric cho từng tool, đội platform xem lại sau ba tháng. Khoảng 40 tool gần như không được gọi lần nào: tool viết thử rồi bỏ, tool trùng chức năng, tool cho một tính năng đã gỡ. Chúng vẫn nằm trong index của selector, vẫn có thể được chọn nhầm.

**Thay đổi: tool có vòng đời.** Tool không được gọi trong 60 ngày được đánh dấu `deprecated`. Gateway ghi lại agent nào còn gọi tool deprecated. Sau 30 ngày không ai gọi thì gỡ. Sau đợt dọn dẹp, eval chọn tool của trợ lý nội bộ tốt lên rõ rệt, chỉ vì có ít ứng viên gây nhiễu hơn.

### Kiến trúc sau sáu lần hỏng

```
     Agent CSKH      Agent seller      Trợ lý nội bộ
          │               │                  │
          └───────────────┼──────────────────┘
                          ▼
   ┌────────────────── MCP gateway ──────────────────┐
   │ xác thực người dùng, token exchange             │
   │ bộ tool theo agent          (tình huống 1)      │
   │ chọn tool động              (tình huống 2)      │
   │ áp chính sách theo Risk     (tình huống 4)      │
   │ metric và audit từng tool   (tình huống 5, 6)   │
   └───────┬──────────────┬──────────────┬───────────┘
           ▼              ▼              ▼
       order-mcp     inventory-mcp    payment-mcp ...
       (team-order)  (team-inventory) (team-payment)
           ▲
   Registry: namespace, owner, risk, version, schema
   (tình huống 3, 4, 5)
```

Logic của tool vẫn nằm ở từng domain, do đội sở hữu domain quản lý. Gateway và registry không chứa logic nghiệp vụ nào, chỉ giữ những thứ mà nếu để mỗi đội tự làm thì sẽ có đội quên: ai được thấy tool nào, tool nào cần duyệt, tool nào đã đổi hợp đồng, tool nào không còn ai dùng.

Không cần làm hết từ đầu. Với vài chục tool và một hai đội, bộ tool theo agent cộng với namespace là đủ. Registry có `Risk` và contract test nên có ngay khi đội thứ hai bắt đầu viết tool. Chọn tool động chỉ cần khi có một agent thật sự phải chạm tới hàng trăm tool.

## So sánh

| Tiêu chí | Nhúng trong service | Tách deployment, chung code | Gateway gọi API |
|---|---|---|---|
| Lặp business logic | Không | Không | Không |
| Lời gọi mạng nội bộ | Không | Không | Có |
| Deploy độc lập | Không | Có | Có |
| Scale độc lập | Không | Có | Có |
| Cô lập lỗi | Thấp | Cao về process, thấp về database nếu dùng chung | Trung bình |
| Phân quyền | Phải đưa xuống service layer | Phải đưa xuống service layer | Dùng lại của API |
| Thay đổi service hiện có | Có | Có, chủ yếu thêm adapter | Ít |
| Cần sở hữu codebase | Có | Có | Không |
| Độ phức tạp | Thấp | Trung bình | Trung bình đến cao |

## Chọn theo từng domain

Với hệ thống ecommerce này, mình không áp một cách cho tất cả:

| Domain | Cách | Lý do |
|---|---|---|
| Order | Cách 2 | Service quan trọng, traffic khách cao, đội sở hữu code. Tool `cancel_order` đi qua đề xuất và người duyệt. |
| Inventory | Cách 2 | Như Order, tool chủ yếu là đọc. |
| Payment | Cách 2, chỉ tool đọc | Không mở bất kỳ thao tác ghi nào qua MCP. |
| Shipping | Cách 3 | Tích hợp với các đơn vị vận chuyển bên ngoài, đội không sở hữu phần lõi, chỉ có API. |
| Service nội bộ nhỏ (báo cáo, cấu hình) | Cách 1 | Traffic thấp, không phục vụ khách, không đáng thêm deployment. |

Thứ tự triển khai: bắt đầu với một domain, thường là Order và chỉ tool đọc. Làm phân quyền ở service layer cho chắc, đo traffic thật của MCP, rồi mới mở rộng sang domain khác và mới thêm tool ghi.
