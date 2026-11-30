---
title: "LLM giúp gì cho web bán hàng: giải thích đơn giản"
description: Giải thích dễ hiểu LLM đang được dùng thế nào trong ecommerce - biến mô tả sản phẩm lộn xộn thành dữ liệu có cấu trúc, tìm kiếm hiểu ý người mua, phân loại danh mục, tóm tắt đánh giá, hỗ trợ khách hàng - và cách làm thực tế để không tốn kém, không bịa dữ liệu.
pubDate: 2026-11-30
tags: [ai, backend]
draft: true
---

Tháng 10/2025, Etsy, sàn bán đồ handmade với hơn 100 triệu sản phẩm từ hơn 5 triệu người bán, viết về việc dùng LLM để "hiểu" kho hàng của họ ([bài gốc](https://www.etsy.com/codeascraft/understanding-etsyas-vast-inventory-with-llms)). Bài này giải thích lại câu chuyện đó bằng ngôn ngữ đơn giản, rồi mở rộng ra: một web bán hàng bình thường gặp vấn đề gì, và LLM giúp được ở đâu.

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

## Etsy đã làm như thế nào

Vấn đề của Etsy là phiên bản cực đoan của ví dụ trên. Hàng trên Etsy do người bán tự làm hoặc tự thiết kế, nên **không có mã SKU chung** như hàng sản xuất hàng loạt, và cũng không có bảng tra sẵn "mã này là áo len cotton màu be". Thuộc tính thì vô cùng đa dạng: từ màu, chất liệu cho tới những thứ rất ngách như "kích thước lỗ hạt cườm" hay "chất phụ gia cho slime". Có những món nhìn như áo thun nhưng thực ra là một tác phẩm điêu khắc bằng sứ.

Etsy có cho người bán điền thuộc tính, nhưng hầu hết các ô là **không bắt buộc**, để việc đăng bài không bị phiền. Kết quả là đa số chỉ viết tiêu đề, mô tả và đăng ảnh. Những thông tin như kích thước thường nằm lẫn trong mô tả, hoặc chỉ có trong ảnh.

Vì sao không để công cụ tìm kiếm tự đọc mô tả và ảnh? Vì tìm kiếm phải trả kết quả trong vài phần nghìn giây. Đọc mô tả dài và phân tích ảnh cho mỗi lượt tìm là quá chậm. Vì vậy Etsy chọn cách **chuyển dữ liệu tự do thành dữ liệu có cấu trúc từ trước**, rồi tìm kiếm chỉ cần đọc phần đã được sắp xếp.

Trước khi có LLM, họ đã thử các mô hình ML truyền thống. Những mô hình đó cần rất nhiều dữ liệu huấn luyện riêng, và làm kém với những thuộc tính hiếm, mà Etsy thì có vô số thuộc tính hiếm. LLM thay đổi bài toán vì nó đã có sẵn kiến thức chung, đọc được văn bản dài và ảnh, và chỉ cần vài ví dụ là làm theo được.

**Cung cấp ngữ cảnh cho LLM.** Mỗi sản phẩm được gửi cho LLM kèm:

- Tiêu đề, mô tả và ảnh do người bán đăng.
- Vài ví dụ mẫu do chuyên gia của Etsy chọn tay.
- Quy tắc của hệ thống danh mục: danh mục nào có những thuộc tính nào, giá trị nào hợp lệ.
- Quy tắc trích xuất riêng cho từng danh mục.

Kết quả LLM trả về được kiểm tra lại bằng code (Pydantic trong Python): sai kiểu hay vi phạm quy tắc nghiệp vụ thì bị loại. Phần hợp lệ được đưa vào database và hệ thống tìm kiếm. Các request được chia qua nhiều vùng hạ tầng của nhà cung cấp (thông qua LiteLLM) để chạy song song nhiều hơn và không phụ thuộc vào một vùng duy nhất.

**Kiểm tra chất lượng.** Đây là phần thú vị nhất của bài Etsy:

- Lúc đầu họ thuê người gán nhãn thủ công một mẫu lớn, rồi so kết quả của LLM với nhãn của người.
- Nhưng **người cũng sai**. Trong một ví dụ, người gán nhãn ghi chiếc đèn rộng ½ inch, còn LLM đọc đúng là 5,5 inch. Gán nhãn thủ công cũng chậm và tốn kém khi phải làm cho hàng nghìn danh mục.
- Nên họ chuyển sang dùng **một LLM mạnh nhất để tạo "đáp án chuẩn"**, có chuyên gia của Etsy xem lại và chỉnh prompt cho tới khi đáp án đủ tốt. Sau đó dùng bộ đáp án này để đánh giá một model rẻ hơn, nhanh hơn, là model sẽ chạy trên toàn bộ kho hàng.

**Giám sát khi chạy thật.** Với hàng trăm triệu lần gọi, lỗi là chuyện chắc chắn xảy ra: hết quota, lỗi mạng, bộ lọc an toàn chặn nhầm. Pipeline không dừng lại vì một lỗi lẻ; lỗi được ghi lại và đếm, vượt ngưỡng thì báo cho đội. Quan trọng hơn, **trước mỗi lần chạy lớn**, pipeline chạy thử trên một mẫu có đáp án. Nếu điểm chất lượng tụt so với bình thường, ví dụ vì nhà cung cấp âm thầm thay đổi model, thì pipeline dừng ngay, không ghi dữ liệu kém chất lượng vào hệ thống.

**Kết quả.** Ở các danh mục được áp dụng, tỷ lệ sản phẩm có đủ thuộc tính tăng từ **31% lên 91%**. Khi đưa thuộc tính do LLM trích xuất vào bộ lọc tìm kiếm, người mua dùng bộ lọc nhiều hơn và tỷ lệ mua sau khi bấm vào sản phẩm tăng (Etsy không công bố con số cụ thể cho hai chỉ số này). Thuộc tính màu sắc còn được dùng để hiện các ô màu nhỏ ngay trên trang kết quả tìm kiếm, để người mua thấy ngay mà không cần bấm vào từng sản phẩm.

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

**Đo chất lượng bằng một bộ đáp án chuẩn.** Lấy vài trăm sản phẩm, có đáp án đúng do người điền hoặc do model mạnh tạo rồi người duyệt lại như Etsy làm, sau đó so với kết quả của LLM. Chạy lại bài kiểm tra này mỗi khi đổi prompt, đổi model, và trước mỗi lần chạy lớn. Không đo thì không biết mình đang cải thiện hay đang làm tệ đi.

**Đo kết quả kinh doanh, không chỉ đo độ chính xác.** Mục tiêu cuối cùng không phải là "trích xuất đúng 95%", mà là người mua tìm thấy hàng nhanh hơn, tỷ lệ mua cao hơn, ít trả hàng vì "không giống mô tả" hơn. Bật tính năng cho một phần người dùng trước (A/B test) để thấy khác biệt thật.

**Không để LLM quyết định những thứ nhạy cảm.** Giá bán, hoàn tiền, khóa tài khoản người bán: LLM có thể đề xuất, nhưng quyết định phải qua quy tắc rõ ràng hoặc con người.
