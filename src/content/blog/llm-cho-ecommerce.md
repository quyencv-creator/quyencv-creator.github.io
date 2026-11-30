---
title: "LLM giúp gì cho web bán hàng: giải thích đơn giản"
description: Giải thích dễ hiểu LLM đang được dùng thế nào trong ecommerce - biến mô tả sản phẩm lộn xộn thành dữ liệu có cấu trúc, tìm kiếm hiểu ý người mua, phân loại danh mục, tóm tắt đánh giá, hỗ trợ khách hàng - và cách làm thực tế để không tốn kém, không bịa dữ liệu.
pubDate: 2026-11-30
tags: [ai, backend]
draft: false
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

## Các bước đưa LLM vào hệ thống bán hàng

Lấy bài toán phổ biến nhất làm ví dụ: tự điền thuộc tính sản phẩm. Các bài toán khác (tìm kiếm, tóm tắt đánh giá, kiểm duyệt) đi theo cùng một khung.

```
Chọn bài toán & đo hiện trạng
        ↓
Định nghĩa đầu ra (thuộc tính, giá trị hợp lệ)
        ↓
Tạo bộ đáp án chuẩn
        ↓
Thử prompt, ngữ cảnh, chọn model, tính chi phí  ←──┐
        ↓                                          │ chưa đạt
Đánh giá trên bộ đáp án ───────────────────────────┘
        ↓ đạt
Xây pipeline chạy nền cho sản phẩm mới/sửa
        ↓
Chạy lại toàn bộ kho cũ theo lô
        ↓
Đưa ra cho một phần người dùng (A/B test)
        ↓
Vận hành: giám sát, đánh giá định kỳ, sửa theo phản hồi
        ↓
Mở rộng sang danh mục / bài toán tiếp theo
```

**1. Chọn một bài toán và đo hiện trạng.** Bắt đầu với một vấn đề cụ thể, ở vài danh mục bán chạy, không phải "áp dụng AI cho toàn sàn". Ghi lại con số hiện tại để sau này so sánh: bao nhiêu phần trăm sản phẩm có đủ thuộc tính, bao nhiêu người dùng bộ lọc, bao nhiêu lượt tìm kiếm không ra kết quả, tỷ lệ trả hàng vì "không giống mô tả".

**2. Định nghĩa đầu ra.** Với mỗi danh mục, liệt kê thuộc tính cần lấy và danh sách giá trị hợp lệ (ví dụ màu chỉ được chọn trong 30 màu chuẩn). Luôn có lựa chọn "không rõ", vì một thuộc tính bị đoán sai còn tệ hơn để trống. Bước này cần người làm sản phẩm và người quản lý danh mục tham gia, không chỉ kỹ sư.

**3. Tạo bộ đáp án chuẩn.** Vài trăm sản phẩm cho mỗi danh mục, có thuộc tính đúng. Đáp án có thể do người điền, hoặc do model mạnh nhất tạo ra rồi người kiểm tra lại như Etsy làm. Đây là thước đo cho mọi quyết định phía sau.

**4. Thử nghiệm và chọn model.** Viết prompt, quyết định đưa những gì vào ngữ cảnh (tiêu đề, mô tả, ảnh, ví dụ mẫu, quy tắc danh mục), rồi chạy trên bộ đáp án. Thử cả model mạnh lẫn model rẻ. Tính chi phí cho toàn bộ kho trước khi chọn. Lặp lại tới khi đạt mức chất lượng đã thống nhất ở bước 1.

**5. Xây pipeline chạy nền.** Mỗi khi sản phẩm được tạo hoặc sửa, đưa vào hàng đợi. Worker lấy ra, gọi LLM, kiểm tra kết quả đúng định dạng và đúng quy tắc, rồi lưu lại. Một vài nguyên tắc:

- Lưu vào **bảng riêng**, không ghi đè dữ liệu người bán tự điền. Ghi kèm nguồn ("do LLM"), phiên bản prompt và model, để biết dữ liệu đến từ đâu và chạy lại được khi cần.
- Lỗi lẻ (hết quota, timeout) thì thử lại sau, không làm dừng cả pipeline.
- Người mua không bao giờ phải chờ LLM: trang web chỉ đọc kết quả đã lưu.

**6. Chạy lại toàn bộ kho cũ.** Chia hàng triệu sản phẩm cũ thành từng lô, chạy dần, giới hạn tốc độ để không vượt quota hay làm nghẽn hệ thống. Ghi lại tiến độ để bị ngắt thì chạy tiếp từ chỗ dừng, không phải chạy lại từ đầu.

**7. Đưa ra cho người dùng từng phần.** Dùng dữ liệu mới cho bộ lọc và tìm kiếm ở một phần người dùng trước (A/B test), so với nhóm còn lại bằng các con số đã đo ở bước 1. Với người bán, hiện thuộc tính được điền sẵn để họ xác nhận hoặc sửa, và phần họ sửa lại chính là dữ liệu quý để cải thiện.

**8. Vận hành.** Theo dõi tỷ lệ lỗi và chi phí. Trước mỗi lần chạy lớn hoặc khi đổi model, chạy lại bộ đáp án chuẩn; điểm tụt thì dừng. Có kênh để người bán và người mua báo "thông tin sai", rồi dùng các báo cáo đó để sửa prompt và bổ sung bộ đáp án.

**9. Mở rộng.** Khi danh mục đầu tiên đã chạy ổn và có kết quả kinh doanh rõ ràng, mới mở sang danh mục khác hoặc bài toán khác. Mỗi lần mở rộng lặp lại từ bước 2.

Xuyên suốt các bước: LLM có thể **đề xuất**, nhưng những việc ảnh hưởng trực tiếp tới tiền và tài khoản (giá bán, hoàn tiền, khóa người bán) vẫn phải qua quy tắc rõ ràng hoặc con người quyết định.
