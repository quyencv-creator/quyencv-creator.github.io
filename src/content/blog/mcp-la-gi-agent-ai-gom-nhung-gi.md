---
title: "MCP là gì? Một AI agent gồm những gì và MCP nằm ở đâu"
description: "Giải thích MCP (Model Context Protocol) cho người chưa làm AI - bắt đầu từ việc một chatbot thì không làm được gì ngoài trả lời, tới việc một AI agent gồm những phần nào, và MCP là mảnh ghép nối agent với hệ thống thật. Đi qua một bài toán cụ thể: trợ lý tra đơn hàng cho một shop online."
pubDate: 2026-12-08
tags: [ai, backend, architecture]
draft: false
---

## Bắt đầu từ một bài toán

Một shop online có đội chăm sóc khách hàng 5 người. Mỗi ngày họ nhận vài trăm tin nhắn, phần lớn là kiểu:

> Đơn #A1029 của em tới đâu rồi ạ?

Để trả lời, nhân viên phải mở hệ thống quản lý đơn, tìm mã đơn, mở tiếp trang của đơn vị vận chuyển, xem đơn đang ở kho nào, rồi gõ lại cho khách. Mỗi tin mất 2–3 phút, lặp đi lặp lại cả ngày.

Chủ shop muốn có một **trợ lý AI** làm việc này: khách hỏi, trợ lý tự tra và trả lời. Câu hỏi đặt ra là: làm thế nào để một AI như ChatGPT hay Claude "nhìn" được vào hệ thống đơn hàng của shop?

## Chatbot thì chỉ biết nói

Một mô hình ngôn ngữ lớn (LLM) như ChatGPT hay Claude bản chất là một cỗ máy **nhận chữ vào, trả chữ ra**. Nó đọc rất giỏi, viết rất giỏi, suy luận khá tốt. Nhưng nó:

- **Không biết đơn #A1029 là gì.** Dữ liệu đơn hàng của shop nằm trong database của shop, không có trong những gì model được học.
- **Không tự vào được hệ thống nào.** Nó không có tài khoản, không gọi được API, không mở được trang web của đơn vị vận chuyển.

Hỏi một chatbot thông thường "đơn #A1029 tới đâu rồi?", câu trả lời tốt nhất bạn nhận được là "Tôi không có quyền truy cập thông tin đơn hàng của bạn". Câu trả lời tệ nhất là nó **bịa** ra một trạng thái nghe rất hợp lý.

Để AI làm được việc thật, nó cần **tay chân**: khả năng gọi vào hệ thống bên ngoài để lấy dữ liệu và thực hiện hành động. Trong giới làm AI, những "tay chân" này gọi là **tool** (công cụ).

## Tool: cho AI một danh sách việc nó được nhờ làm

Ý tưởng của tool rất đơn giản. Bạn nói với model:

> Mày có thể nhờ tao làm những việc sau:
> - `get_order(order_id)`: tra thông tin một đơn hàng
> - `get_shipment(order_id)`: xem đơn đang ở đâu trên đường vận chuyển
>
> Khi cần, hãy nói rõ mày muốn gọi việc nào, với tham số gì. Tao sẽ làm rồi đưa kết quả lại cho mày.

Model **không tự chạy** những việc này. Nó chỉ nói "tôi muốn gọi `get_order` với mã A1029". Chương trình của bạn nhận yêu cầu đó, gọi vào database thật, rồi đưa kết quả lại cho model đọc. Model đọc xong thì viết câu trả lời cho khách.

Cuộc "hội thoại" bên trong trông như sau:

```
Khách:     Đơn #A1029 của em tới đâu rồi ạ?
Model:     [muốn gọi] get_order(order_id="A1029")
Chương trình: → {status: "đang giao", carrier: "GHN", created: "02/12"}
Model:     [muốn gọi] get_shipment(order_id="A1029")
Chương trình: → {location: "kho Thủ Đức", eta: "10/12"}
Model:     Đơn #A1029 của bạn đang ở kho Thủ Đức, dự kiến giao ngày 10/12 ạ.
```

Khách chỉ thấy dòng đầu và dòng cuối. Mọi thứ ở giữa là trợ lý tự làm.

## Một AI agent gồm những gì

Khi ghép model với tool và để nó tự quyết định gọi tool nào, theo thứ tự nào, ta có một **AI agent**. Một agent đơn giản gồm năm phần:

```
                ┌─────────────────────────────────────┐
  Khách nhắn ─► │            AI AGENT                 │ ─► Trả lời khách
                │                                     │
                │  ① Model (bộ não)                   │
                │  ② Hướng dẫn (system prompt)        │
                │  ③ Bộ nhớ (lịch sử hội thoại)       │
                │  ④ Vòng lặp điều phối               │
                │  ⑤ Tool (tay chân) ─────────────────┼──► Hệ thống đơn hàng
                │                                     │──► Đơn vị vận chuyển
                └─────────────────────────────────────┘
```

**① Model: bộ não.** Là LLM như GPT hay Claude. Nó đọc tin nhắn, quyết định cần gọi tool nào, và viết câu trả lời. Đây là phần duy nhất "thông minh", và cũng là phần duy nhất bạn thường không tự viết mà thuê từ nhà cung cấp.

**② Hướng dẫn: bản mô tả công việc.** Một đoạn văn bản gửi kèm mỗi lần, nói cho model biết nó là ai và được làm gì. Ví dụ: "Bạn là trợ lý chăm sóc khách hàng của shop X. Chỉ trả lời về đơn hàng. Không hứa hoàn tiền. Nếu khách bực bội, chuyển cho nhân viên." Giống bản mô tả công việc của một nhân viên mới.

**③ Bộ nhớ: nhớ cuộc trò chuyện.** Model không tự nhớ gì giữa các lần gọi. Muốn nó biết khách vừa hỏi gì ở câu trước, chương trình phải gửi lại lịch sử hội thoại mỗi lần.

**④ Vòng lặp điều phối: người quản lý ca.** Đoạn code chạy vòng lặp "hỏi model → model muốn gọi tool → gọi tool → đưa kết quả lại → hỏi model tiếp" cho tới khi model trả lời xong. Phần này cũng đặt giới hạn: tối đa bao nhiêu bước, bao lâu, và chặn những việc nguy hiểm.

**⑤ Tool: tay chân.** Những việc cụ thể agent được phép làm: tra đơn, xem vận chuyển, tìm log. Mỗi tool là một đoạn code bình thường do lập trình viên viết, gọi vào hệ thống thật.

Để dễ hình dung, so với một nhân viên mới:

| Phần của agent | Giống với nhân viên mới |
|---|---|
| Model | Khả năng đọc hiểu, suy nghĩ của người đó |
| Hướng dẫn | Bản mô tả công việc, quy định của shop |
| Bộ nhớ | Ghi chú trong cuộc gọi với khách |
| Vòng lặp điều phối | Quy trình làm việc, trưởng ca giám sát |
| Tool | Tài khoản vào các phần mềm của công ty |

## Vấn đề: mỗi nơi nối tool một kiểu

Tới đây mọi thứ có vẻ ổn. Nhưng khi làm thật thì gặp chuyện:

- Đội chăm sóc khách hàng dùng trợ lý trong **Claude Desktop**.
- Đội kỹ thuật muốn dùng cùng các tool tra đơn trong **Cursor** để debug.
- Shop còn muốn gắn trợ lý vào **chatbot trên website**, tự viết.

Trước khi có MCP, mỗi ứng dụng AI có **cách khai báo tool riêng**. Viết tool tra đơn cho ứng dụng này thì phải viết lại, hoặc ít nhất viết lớp chuyển đổi, cho ứng dụng kia. Ba ứng dụng, hai hệ thống (đơn hàng, vận chuyển) là sáu chỗ nối. Thêm một ứng dụng hay một hệ thống nữa là thêm vài chỗ nối.

Tình cảnh này giống thời mỗi hãng điện thoại một kiểu sạc. Mỗi lần đổi máy là mua sạc mới.

## MCP: cổng USB-C cho AI

**MCP (Model Context Protocol)** là một chuẩn mở, do Anthropic công bố cuối năm 2024, quy định **một cách chung** để ứng dụng AI nói chuyện với tool. Giống USB-C: thiết bị nào hỗ trợ USB-C thì cắm được với mọi sạc USB-C.

Với MCP, công việc chia làm hai phía:

- **MCP server**: phía cung cấp tool. Shop viết **một** MCP server cho hệ thống đơn hàng, khai báo các tool `get_order`, `get_shipment` theo chuẩn MCP.
- **MCP client**: nằm trong ứng dụng AI (Claude Desktop, Cursor, chatbot tự viết...). Nó biết cách hỏi một MCP server "mày có những tool gì?" và gọi những tool đó.

Ứng dụng nào hỗ trợ MCP thì chỉ cần trỏ tới MCP server của shop là dùng được ngay các tool tra đơn. Viết một lần, dùng ở mọi nơi.

```
 Claude Desktop ─┐
                 │        (chuẩn MCP)        ┌─► Database đơn hàng
 Cursor ─────────┼──────────────────────► MCP server ─┤
                 │                           │  của shop  └─► API vận chuyển
 Chatbot website ┘
```

Ngoài tool, một MCP server còn có thể cung cấp **resource** (tài liệu, dữ liệu để model đọc, ví dụ file chính sách đổi trả) và **prompt** (mẫu câu lệnh soạn sẵn). Với người mới, chỉ cần nhớ phần chính là tool.

## MCP nằm ở đâu trong agent

Quay lại sơ đồ năm phần của agent: **MCP nằm ở phần ⑤, giữa agent và tool.**

```
┌──────────────── AI AGENT ────────────────┐
│ Model · Hướng dẫn · Bộ nhớ · Vòng lặp     │
│                     │                    │
│               MCP client                 │
└─────────────────────┬────────────────────┘
                      │  chuẩn MCP
               ┌──────┴──────┐
               │ MCP server  │  ← shop tự viết
               │ get_order   │
               │ get_shipment│
               └──────┬──────┘
                      ▼
              Hệ thống thật của shop
```

Nói cách khác:

- **MCP không phải là AI.** Nó không suy nghĩ, không quyết định gì.
- **MCP không phải là agent.** Agent vẫn cần model, hướng dẫn, vòng lặp như cũ.
- **MCP là dây nối chuẩn** giữa agent và hệ thống bên ngoài. Nó thay cho việc mỗi ứng dụng tự chế một kiểu dây riêng.

## Một tool MCP trông như thế nào

Khi MCP client hỏi server "mày có tool gì?", server trả về mô tả từng tool, đại loại như sau:

```json
{
  "name": "get_order",
  "description": "Tra thông tin một đơn hàng theo mã đơn. Trả về trạng thái, đơn vị vận chuyển, ngày đặt.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "order_id": { "type": "string", "description": "Mã đơn, ví dụ A1029" }
    },
    "required": ["order_id"]
  }
}
```

Có ba phần:

- **`name`**: tên tool.
- **`description`**: mô tả bằng lời. Đây là thứ **model đọc** để quyết định khi nào nên gọi tool này, nên viết rõ ràng như viết cho người.
- **`inputSchema`**: tham số cần truyền vào, kiểu dữ liệu là gì.

Phía sau mô tả này là đoạn code bình thường của lập trình viên. Viết bằng Go, Python hay ngôn ngữ nào cũng được. Đoạn code đó nhận `order_id`, truy vấn database, trả kết quả về.

## Đi lại bài toán từ đầu tới cuối

Khách nhắn trên website: "Đơn #A1029 của em tới đâu rồi ạ?"

1. **Chatbot website** (có MCP client) nhận tin nhắn. Từ lúc khởi động, nó đã hỏi MCP server của shop và biết có hai tool `get_order`, `get_shipment`.
2. **Vòng lặp điều phối** gửi cho model: hướng dẫn + lịch sử hội thoại + tin nhắn mới + danh sách tool.
3. **Model** đọc và quyết định: "cần gọi `get_order` với `A1029`".
4. **MCP client** gửi yêu cầu này tới **MCP server** theo chuẩn MCP.
5. **MCP server** kiểm tra quyền, truy vấn database, trả về `{status: "đang giao", carrier: "GHN"}`.
6. Kết quả quay lại model. Model thấy cần biết thêm vị trí, gọi tiếp `get_shipment`. Lặp lại bước 4–5.
7. **Model** có đủ thông tin, viết câu trả lời: "Đơn #A1029 đang ở kho Thủ Đức, dự kiến giao ngày 10/12 ạ."
8. **Vòng lặp** thấy model đã trả lời xong, không gọi tool nữa, gửi câu trả lời cho khách.

Cùng MCP server đó, nhân viên kỹ thuật mở Cursor, gõ "đơn A1029 sao chưa giao?" và nhận được cùng dữ liệu. Không phải viết lại dòng code tool nào.

## Những điều cần cẩn thận

MCP làm việc nối tool dễ hơn rất nhiều. Nhưng dễ nối cũng có nghĩa là dễ nối sai:

- **AI chỉ nên làm được những gì người dùng làm được.** Khách A không được tra đơn của khách B. MCP server phải kiểm tra quyền theo người đang hỏi, không phải cho AI một tài khoản quản trị.
- **Tách tool đọc và tool ghi.** `get_order` chỉ đọc, an toàn. Nhưng nếu thêm `refund_order` (hoàn tiền), một câu trả lời sai của model sẽ thành tiền mất thật. Những hành động như vậy cần người duyệt, không để AI tự làm.
- **Che thông tin cá nhân.** Kết quả trả cho model không cần số điện thoại hay địa chỉ đầy đủ của khách nếu không dùng tới.
- **Chỉ cài MCP server từ nguồn tin cậy.** Một MCP server là code chạy với quyền truy cập dữ liệu của bạn. Cài một server lạ trên mạng cũng giống cài một phần mềm lạ.

Nếu bạn là lập trình viên và muốn xem cách xây một MCP server thật với kiểm tra quyền, che dữ liệu và ghi log từng lời gọi, mình có viết ở bài [MCP server bằng Go cho hệ thống nội bộ](/blog/mcp-server-golang-he-thong-noi-bo/). Khi agent cần gọi nhiều tool qua nhiều bước, như tìm và so sánh hàng chục tin tuyển dụng, bài [Multi-step tool orchestration](/blog/multi-step-tool-orchestration-ai-agent/) đi sâu vào cách điều phối.
