---
title: "LLM giúp gì cho web bán hàng: giải thích đơn giản"
description: Giải thích dễ hiểu LLM đang được dùng thế nào trong ecommerce - biến mô tả sản phẩm lộn xộn thành dữ liệu có cấu trúc, tìm kiếm hiểu ý người mua, phân loại danh mục, tóm tắt đánh giá, hỗ trợ khách hàng - và cách làm thực tế để không tốn kém, không bịa dữ liệu.
pubDate: 2026-11-30
tags: [ai, backend]
draft: true
---

Các sàn lớn như Etsy đã viết về việc dùng LLM để "hiểu" kho hàng khổng lồ của họ ([bài gốc trên blog kỹ thuật của Etsy](https://www.etsy.com/codeascraft/understanding-etsyas-vast-inventory-with-llms)). Bài này không đi vào kỹ thuật của một công ty cụ thể. Mục tiêu là giải thích bằng ngôn ngữ đơn giản: một web bán hàng bình thường có vấn đề gì, và LLM giúp được ở đâu.

## Vấn đề gốc: dữ liệu sản phẩm rất lộn xộn

Người bán đăng sản phẩm như thế này:

> **Áo len nữ handmade siêu xinh 😍😍 SALE**
> Áo đan tay len cotton mềm mại, màu be kem dễ phối đồ, form rộng mặc thoải mái, freesize dưới 55kg. Thích hợp đi chơi, đi làm mùa thu đông. Quà tặng ý nghĩa cho bạn gái!!!

Con người đọc thì hiểu ngay. Nhưng với hệ thống, đây chỉ là một chuỗi chữ. Hệ thống không biết:

- Màu là **be**.
- Chất liệu là **cotton**.
- Size là **freesize, dưới 55kg**.
- Kiểu dáng là **form rộng**.
- Dịp dùng là **đi làm, đi chơi, làm quà**.

Hậu quả là khi người mua bấm bộ lọc "Màu: be" hay "Chất liệu: cotton", sản phẩm này **không hiện ra**, vì không có ô nào trong database ghi "be" hay "cotton". Người bán được yêu cầu điền các ô đó lúc đăng bài, nhưng phần lớn bỏ qua hoặc điền sai.

Một sàn có hàng triệu sản phẩm thì không thể thuê người đọc và điền lại từng cái. Trước đây người ta dùng từ khóa và quy tắc ("có chữ 'cotton' thì gán chất liệu cotton"), nhưng cách này vỡ ngay với "cotton pha", "không phải cotton", hay mô tả viết không dấu.

Đây là chỗ LLM giỏi nhất: **đọc văn bản tự do và hiểu nó như con người**, với tốc độ và quy mô của máy.

## 1. Biến mô tả thành dữ liệu có cấu trúc

Đưa cho LLM mô tả sản phẩm và một danh sách thuộc tính cần điền, yêu cầu trả về đúng định dạng:

```json
{
  "category": "Áo len",
  "color": "be",
  "material": "cotton",
  "size": "freesize",
  "fit": "rộng",
  "occasion": ["đi làm", "đi chơi", "quà tặng"],
  "handmade": true
}
```

Với dữ liệu này, mọi thứ phía sau đều tốt lên:

- **Bộ lọc hoạt động đúng**: chọn "cotton" là ra đúng hàng cotton.
- **Tìm kiếm chính xác hơn**: hệ thống biết đây là áo len, không phải len sợi để đan.
- **Gợi ý sản phẩm tốt hơn**: "khách xem áo len be form rộng" thì gợi ý những sản phẩm có cùng thuộc tính.
- **Trang danh mục và SEO**: tự sinh được các trang như "Áo len cotton màu be".

LLM còn đọc được cả **ảnh** sản phẩm. Người bán ghi "màu be" nhưng ảnh là màu xám, hệ thống có thể phát hiện sự mâu thuẫn đó.

## 2. Tìm kiếm hiểu ý người mua

Người mua không gõ từ khóa chuẩn. Họ gõ:

> quà sinh nhật cho mẹ 60 tuổi dưới 500k

Tìm kiếm theo từ khóa sẽ tìm những sản phẩm có chữ "mẹ", "60", "tuổi"... và trả về kết quả vô nghĩa.

LLM có thể dịch câu đó thành một truy vấn có cấu trúc:

```json
{
  "intent": "quà tặng",
  "recipient": "phụ nữ lớn tuổi",
  "price_max": 500000,
  "suggested_categories": ["khăn quàng", "trang sức", "đồ dưỡng da", "trà"]
}
```

Rồi hệ thống tìm kiếm hiện có làm phần việc nó vốn giỏi: lọc giá, xếp hạng. LLM không thay thế bộ máy tìm kiếm, nó chỉ **phiên dịch** giữa cách người mua nói và cách hệ thống hiểu.

## 3. Phân loại và kiểm duyệt sản phẩm

Mỗi ngày có hàng nghìn sản phẩm mới. LLM giúp:

- **Xếp đúng danh mục**: người bán đăng "ốp lưng điện thoại" vào danh mục "Thời trang nữ" vì muốn nhiều người thấy. LLM phát hiện và đề xuất chuyển đúng chỗ.
- **Phát hiện hàng cấm hoặc vi phạm**: mô tả lách luật kiểu viết tránh từ khóa, mà bộ lọc từ khóa không bắt được.
- **Phát hiện trùng lặp**: cùng một sản phẩm đăng 20 lần với tiêu đề hơi khác nhau.

LLM không tự xóa sản phẩm. Nó **đánh dấu** để người kiểm duyệt xem, giúp họ tập trung vào những trường hợp đáng ngờ thay vì đọc hết mọi thứ.

## 4. Giúp người bán viết bài tốt hơn

Người bán nhỏ thường viết mô tả sơ sài, thiếu thông tin quan trọng. LLM có thể:

- Gợi ý tiêu đề rõ ràng hơn (bỏ "SIÊU XINH 😍 SALE", thêm loại sản phẩm và chất liệu).
- Nhắc những thông tin còn thiếu: "Bạn chưa ghi kích thước, người mua thường hỏi điều này".
- Tự điền sẵn các ô thuộc tính để người bán chỉ cần xác nhận.

Mô tả tốt hơn thì người mua tìm thấy dễ hơn và ít hỏi lại hơn, cả hai bên đều có lợi.

## 5. Tóm tắt đánh giá

Một sản phẩm có 800 đánh giá. Không ai đọc hết. LLM tóm tắt:

> Người mua khen: len mềm, màu giống ảnh, đóng gói đẹp.
> Người mua phàn nàn: form rộng hơn mô tả, nên chọn nhỏ hơn một size; giao hàng chậm vào dịp lễ.

Người mua quyết định nhanh hơn, còn người bán biết chính xác cần cải thiện gì.

## 6. Hỗ trợ khách hàng

Chatbot cũ chỉ trả lời theo kịch bản cứng. Chatbot dùng LLM hiểu được câu hỏi tự nhiên, và khi được nối với hệ thống đơn hàng, nó có thể tra cứu thật:

> **Khách**: đơn áo len hôm thứ 2 của mình đến đâu rồi?
> **Bot**: Đơn #1234 đang ở kho Hà Nội, dự kiến giao thứ 6. Bạn muốn đổi địa chỉ nhận không?

Điểm quan trọng: bot **tra dữ liệu thật** qua API của hệ thống đơn hàng, không tự trả lời từ "trí nhớ". Những việc ảnh hưởng tới tiền như hoàn tiền hay hủy đơn vẫn cần quy tắc rõ ràng hoặc người duyệt.

## Làm thế nào để áp dụng mà không thất bại

Ý tưởng thì đơn giản, nhưng có mấy điểm quyết định dự án thành công hay tốn tiền mà không được gì.

**Chạy nền, không chạy lúc người mua đang chờ.** Việc trích xuất thuộc tính chạy một lần khi sản phẩm được đăng hoặc sửa, rồi lưu kết quả vào database. Trang web đọc từ database như bình thường. Người mua không phải chờ LLM, và mỗi sản phẩm chỉ tốn chi phí một lần.

**Tính chi phí trước.** Chi phí xấp xỉ bằng số sản phẩm × số token mỗi lần gọi × giá mỗi token. Với hàng triệu sản phẩm, chênh lệch giữa model lớn và model nhỏ là rất lớn. Cách thường dùng là chạy model mạnh trên một mẫu nhỏ để làm "đáp án chuẩn", rồi dùng model nhỏ và rẻ hơn cho toàn bộ kho, và kiểm tra model nhỏ đạt được bao nhiêu phần so với model mạnh.

**Bắt trả về đúng định dạng.** Định nghĩa trước danh sách thuộc tính và giá trị được phép (ví dụ màu chỉ được chọn trong 30 màu chuẩn). Không để LLM tự nghĩ ra giá trị mới như "be sữa kem nhạt", vì như vậy bộ lọc lại lộn xộn như cũ.

**Cho phép trả lời "không biết".** Mô tả không nhắc tới chất liệu thì kết quả phải là "không rõ", không phải một chất liệu được đoán. LLM có xu hướng điền cho đủ, và một thuộc tính bị bịa ra còn tệ hơn để trống: người mua lọc "cotton" và nhận về một cái áo polyester.

**Đo chất lượng bằng mẫu có người kiểm tra.** Lấy vài trăm sản phẩm, nhờ người điền thuộc tính đúng, rồi so với kết quả của LLM. Chạy lại bài kiểm tra này mỗi khi đổi prompt hoặc đổi model. Không đo thì không biết mình đang cải thiện hay đang làm tệ đi.

**Đo kết quả kinh doanh, không chỉ đo độ chính xác.** Mục tiêu cuối cùng không phải là "trích xuất đúng 95%", mà là người mua tìm thấy hàng nhanh hơn, tỷ lệ mua cao hơn, ít trả hàng vì "không giống mô tả" hơn. Bật tính năng cho một phần người dùng trước (A/B test) để thấy khác biệt thật.

**Không để LLM quyết định những thứ nhạy cảm.** Giá bán, hoàn tiền, khóa tài khoản người bán: LLM có thể đề xuất, nhưng quyết định phải qua quy tắc rõ ràng hoặc con người.
