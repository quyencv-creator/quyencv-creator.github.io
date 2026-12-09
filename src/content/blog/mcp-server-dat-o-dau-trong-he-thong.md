---
title: "MCP server đặt ở đâu: gọi API nội bộ, nhúng vào service, hay tách deployment dùng chung code"
description: "MCP server có bắt buộc phải gọi HTTP API của service nội bộ không? Có nên viết riêng API cho MCP? Sao không nhúng MCP vào chính service đang chạy? Bài viết phân tích ba cách đặt MCP trong một hệ thống ecommerce Go, chỗ dễ sai nhất của mỗi cách - đặc biệt là phân quyền - và cách chọn theo từng domain."
pubDate: 2026-12-09
tags: [ai, golang, backend, architecture]
draft: true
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

Khi số domain và số đội tăng lên, câu hỏi chuyển từ "đặt MCP ở đâu" sang "quản lý hàng trăm tool thế nào". Hai cực đều không ổn: dồn tất cả vào một MCP server lớn thì thành monolith, còn để mỗi đội tự dựng server rời rạc thì không ai kiểm soát được quyền, audit và chất lượng tool. Mô hình mình chọn là **federated**: logic phân tán theo domain, quản lý tập trung.

### Ai sở hữu gì

```
           Agent / AI client
                  │
        ┌─────────▼──────────┐
        │  MCP gateway       │  auth, policy, audit, rate limit,
        │  + tool registry   │  chọn tool hiển thị cho từng agent
        └──┬──────┬──────┬───┘
           ▼      ▼      ▼
     order-mcp  payment-mcp  inventory-mcp ...   ← mỗi đội domain sở hữu
```

- **Đội domain** sở hữu tool của domain mình: logic, mô tả, eval, on-call. Dùng cách 2 khi họ sở hữu codebase.
- **Đội platform** sở hữu gateway và registry. Gateway không chứa logic nghiệp vụ.

### Registry: mỗi tool có hồ sơ

Tool không chỉ là một hàm, mà là một bản ghi có metadata:

```go
type ToolSpec struct {
    Name        string   // "order.cancel" - có namespace theo domain
    Owner       string   // "team-order"
    Version     string
    Status      string   // "stable", "beta", "deprecated"
    Risk        string   // "read", "write", "write_needs_approval"
    Scopes      []string // ["orders:write"]
    Description string   // thứ LLM đọc để chọn tool
    Backend     string   // địa chỉ MCP server của domain
}
```

- **Namespace** (`order.get`, `payment.get_status`) tránh trùng tên giữa các đội và cho biết ngay tool thuộc domain nào.
- **`Risk`** để gateway áp chính sách tự động: tool `write_needs_approval` luôn đi qua luồng đề xuất và người duyệt, đội domain không cần tự nhớ.
- **`Scopes`** để gateway kiểm tra quyền trước khi chuyển lời gọi đi.

### Không đưa mọi tool cho mọi agent

Đây là điểm quan trọng nhất. LLM nhận càng nhiều tool càng dễ chọn sai, và mô tả của hàng trăm tool chiếm phần lớn context trước khi agent kịp làm gì. Ba cách, thường dùng kết hợp:

1. **Bộ tool theo agent hoặc vai trò.** Agent chăm sóc khách chỉ thấy khoảng 10 tool về đơn hàng và đổi trả. Agent trực sự cố thấy bộ tool đọc metric, log, deploy. Cấu hình trong registry.
2. **Chọn tool động.** Agent đa năng không nhận cả danh sách. Trước mỗi lượt, hệ thống tìm vài chục tool liên quan nhất với câu hỏi, dựa trên mô tả tool (bằng embedding hoặc từ khóa), rồi chỉ đưa những tool đó vào context.
3. **Phân cấp.** Agent điều phối chỉ thấy các domain agent. Mỗi domain agent chỉ thấy tool của domain mình. Đây là pattern supervisor trong bài [Các design pattern cho AI agent](/blog/ai-agent-design-pattern/).

### Phân quyền: tập trung nhưng hai lớp

- Gateway xác thực người dùng một lần, rồi chuyển **danh tính thật** xuống MCP server của domain bằng token exchange. Không dùng một service account chung cho AI.
- Chính sách chung viết thành code ở gateway (ví dụ OPA): "Payment chỉ mở tool đọc", "tool ghi cần người duyệt".
- Service layer của domain **vẫn tự kiểm tra quyền**, như phần phân quyền ở trên. Gateway là lớp thứ nhất, không phải lớp duy nhất.

### Chất lượng và vòng đời của tool

- **Contract test** cho schema từng tool: đổi tham số mà không tăng version thì CI báo lỗi.
- **Eval theo từng tool**: với bộ câu hỏi mẫu, model có chọn đúng tool và truyền đúng tham số không. Mô tả tool là thứ LLM đọc, nên sửa mô tả cũng phải chạy lại eval như sửa code. Cách dựng eval ở bài [Eval và tracing cho AI agent](/blog/eval-va-tracing-ai-agent/).
- **Deprecation có lịch**: tool cũ được đánh dấu, gateway ghi lại agent nào còn gọi, hết hạn mới gỡ.
- **Metric theo từng tool**: số lần gọi, tỉ lệ lỗi, độ trễ, tỉ lệ bị chọn sai. Tool không ai gọi sau vài tháng thì xóa. Ít tool hơn thì agent chọn đúng hơn.

### Làm theo từng giai đoạn

- **Vài chục tool, một hai đội**: một gateway đơn giản cùng bộ tool theo agent là đủ.
- **Nhiều đội cùng viết tool**: thêm registry có metadata, namespace, contract test.
- **Agent đa năng cần hàng trăm tool**: thêm chọn tool động hoặc phân cấp.

Các mốc trên là kinh nghiệm thường gặp, không phải ngưỡng cứng. Model mới chịu được nhiều tool hơn model cũ, nên ngưỡng thật của hệ thống bạn cần đo bằng eval.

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
