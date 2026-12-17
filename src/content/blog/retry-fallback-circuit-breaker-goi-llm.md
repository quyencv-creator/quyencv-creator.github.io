---
title: "Retry, fallback, circuit breaker: cách một ứng dụng AI tự đứng dậy khi model gặp sự cố"
description: "Ứng dụng gọi ChatGPT, Claude hay model tự làm thì sớm muộn cũng gặp lúc model quá tải, chậm hoặc chết hẳn. Bài viết giải thích bằng ngôn ngữ đời thường ba cơ chế giúp ứng dụng tự phục hồi: thử lại, đổi đường, và tạm ngắt - mỗi cái làm gì, dùng sai thì hỏng ra sao."
pubDate: 2026-12-17
tags: [golang, ai, backend, architecture]
draft: true
---

## Chuyện gì xảy ra khi model "đứng hình"

Hình dung một trang bán hàng có chatbot trả lời khách. Chatbot đó không tự nghĩ, nó gửi câu hỏi tới một model AI - có thể là của OpenAI, Anthropic, hoặc một model công ty tự chạy trên máy chủ riêng - rồi chờ câu trả lời.

Phần lớn thời gian mọi thứ ổn. Nhưng vào tối có khuyến mãi, lượng khách tăng vọt:

- Nhà cung cấp AI báo "bạn gửi nhiều quá, chờ chút".
- Vài phút sau, họ báo "hệ thống đang lỗi".
- Model tự chạy trên máy chủ riêng thì chậm như rùa vì quá nhiều người xếp hàng.

Bản đầu tiên của chatbot xử lý rất ngây thơ: lỗi thì hỏi lại ngay, 3 lần liền. Kết quả là mọi thứ tệ hơn. Nhà cung cấp vốn đang quá tải lại bị hỏi dồn gấp 4 lần. Khách nhìn vòng xoay chờ mãi rồi nhận một thông báo lỗi.

Không có gì "sập" cả, chỉ là mọi thứ chậm dần đến mức không dùng được. Ba cơ chế dưới đây sinh ra để xử lý đúng tình huống này.

## 1. Retry - thử lại, nhưng biết lúc nào nên thử

Giống gọi điện cho ai đó mà máy bận: gọi lại là hợp lý. Nhưng có hai điều cần tỉnh táo.

**Không phải lỗi nào cũng nên thử lại.** Máy bận thì gọi lại được. Nhưng nếu nhầm số, gọi lại 10 lần vẫn sai số. Với AI cũng vậy:

- Nên thử lại: hệ thống quá tải, lỗi tạm thời, mất mạng giữa chừng.
- Không nên thử lại: câu hỏi gửi sai định dạng, câu hỏi quá dài so với giới hạn, sai mật khẩu truy cập. Gửi lại y nguyên vẫn hỏng, lại còn tốn tiền - vì gọi AI là trả tiền theo từng lần.

**Đừng gọi lại ngay lập tức.** Nếu cả nghìn người cùng gặp lỗi và cùng gọi lại đúng sau 1 giây, máy chủ vừa hồi lại bị dội một đợt mới. Cách đúng:

- Lần đầu chờ một chút, lần sau chờ lâu hơn gấp đôi.
- Mỗi người chờ thêm một khoảng ngẫu nhiên, để không ai gọi trùng giờ với ai.
- Nếu nhà cung cấp nói rõ "chờ 5 giây nữa", thì nghe theo họ.

**Và phải có giới hạn.** Thử lại 2–3 lần là đủ. Quan trọng hơn: tổng thời gian khách phải chờ có trần, ví dụ 20 giây. Hết giờ thì dừng thử lại, chuyển sang phương án khác - không để khách nhìn vòng xoay 2 phút.

## 2. Fallback - có đường vòng khi đường chính tắc

Thử lại chỉ có ích khi lỗi thoáng qua. Nếu nhà cung cấp chính chết hẳn 15 phút, thử lại bao nhiêu cũng vô ích. Lúc đó cần đường khác.

Giống đi làm mà đường chính tắc: rẽ sang đường phụ, chậm hơn chút nhưng vẫn tới nơi.

Với chatbot trả lời khách, các "đường" xếp theo thứ tự:

1. Model chính (tốt nhất).
2. Model tương đương của một nhà cung cấp khác - hai công ty khác nhau ít khi cùng lỗi một lúc.
3. Model nhỏ hơn, rẻ hơn - trả lời ngắn và đơn giản hơn, nhưng vẫn đúng.
4. Một câu soạn sẵn: "Hệ thống đang bận, yêu cầu của bạn đã được ghi nhận, nhân viên sẽ phản hồi trong ít phút" - và chuyển cho người thật xử lý.

Với việc tự động phân loại yêu cầu (hoàn tiền, giao hàng, lỗi thanh toán...) bằng model tự chạy:

1. Model chạy trên máy chủ mạnh.
2. Bản sao model trên máy chủ thường - chậm hơn nhưng vẫn chạy.
3. Phân loại bằng từ khoá đơn giản: thấy chữ "hoàn tiền" thì xếp vào nhóm hoàn tiền.
4. Để nhãn "chưa phân loại", xử lý lại khi hệ thống khoẻ.

Nguyên tắc quan trọng nhất: **bước cuối cùng phải là thứ không thể hỏng**. Một câu soạn sẵn, hoặc ghi lại để làm sau. Nếu bước cuối vẫn phải gọi qua mạng, nó vẫn có thể lỗi, và khách vẫn trắng tay.

Hai điều hay bị quên:

- **Model khác thì "tính cách" khác.** Câu lệnh viết cho model A chưa chắc chạy tốt trên model B. Mỗi đường vòng phải được thử nghiệm trước, không phải đợi tới lúc sự cố mới biết nó trả lời lung tung.
- **Phải ghi lại là đã đi đường vòng.** Nếu 30% khách đang được model dự phòng trả lời mà không ai hay, chất lượng đang giảm âm thầm.

Chuyện chọn model nào cho câu hỏi nào, mình viết kỹ hơn trong bài [model routing và fallback cho AI agent](/blog/model-routing-fallback-ai-agent/).

## 3. Circuit breaker - cầu dao tự ngắt

Có thử lại và đường vòng rồi, vẫn còn một chỗ lãng phí. Khi nhà cung cấp chính chết hẳn, mỗi khách vẫn phải:

1. Gọi model chính, chờ hết giờ.
2. Thử lại 2 lần nữa, mỗi lần lại chờ.
3. Rồi mới được chuyển sang đường vòng.

Ai cũng phải chờ cả chục giây chỉ để phát hiện lại một điều cả hệ thống đã biết: model chính đang chết.

Circuit breaker hoạt động giống **cầu dao điện trong nhà**:

- **Bình thường (đóng):** điện chạy, yêu cầu đi tới model như thường. Cầu dao âm thầm đếm xem có bao nhiêu lần lỗi.
- **Ngắt (mở):** lỗi nhiều quá, cầu dao nhảy. Từ lúc này không gửi gì tới model đó nữa - khách được chuyển thẳng sang đường vòng ngay lập tức, không phải chờ.
- **Thử bật lại (nửa mở):** sau một lúc, cho vài yêu cầu đi qua để thăm dò. Ổn thì đóng cầu dao lại, vẫn lỗi thì ngắt tiếp.

Lợi ích kép: khách không phải chờ vô ích, còn model đang hỏng được yên để hồi lại thay vì bị dội thêm yêu cầu.

Vài điều cần cân nhắc khi cài cầu dao:

- **Mỗi model một cầu dao.** Một model của nhà cung cấp lỗi không có nghĩa là mọi model của họ đều lỗi.
- **Lỗi do mình thì không tính.** Nếu ứng dụng tự gửi câu hỏi sai, đó là lỗi của mình chứ không phải model hỏng. Đếm cả những lỗi này thì cầu dao có thể ngắt oan một model đang khoẻ.
- **Chậm quá cũng tính là hỏng.** Model trả lời được nhưng mất gấp 5 lần bình thường thì với khách, nó cũng như hỏng.
- **Đừng để quá nhạy.** Lúc vắng khách, 2 lỗi trên 3 yêu cầu chưa nói lên điều gì. Cần đủ số lượng mới quyết định ngắt.

## Riêng với model tự chạy trên máy chủ của mình

Với model của nhà cung cấp, họ tự lo bảo vệ máy chủ. Với model tự chạy, mình chính là nhà cung cấp, nên phải tự lo thêm:

- **Đông quá thì từ chối sớm.** Giống quán ăn hết chỗ thì nói luôn "hết chỗ" để khách đi quán khác, thay vì để khách đứng chờ 30 phút rồi mới báo. Từ chối sớm thì ứng dụng còn kịp chuyển sang đường vòng.
- **Kiểm tra sức khoẻ thật.** Máy chủ bật không có nghĩa là model đã sẵn sàng. Kiểm tra bằng cách cho model trả lời thử một câu nhỏ.
- **Máy mới chưa sẵn sàng thì chưa nhận khách.** Khi thêm máy chủ lúc đông, model cần thời gian khởi động. Đưa khách vào trước khi xong thì khách đầu tiên nào cũng gặp lỗi.

## Ba thứ ghép lại

Quay lại tối khuyến mãi, lần này có đủ ba cơ chế:

1. Khách gửi câu hỏi. Cầu dao của model chính đang ngắt vì vừa lỗi nhiều → bỏ qua ngay, không mất thời gian.
2. Chuyển sang nhà cung cấp thứ hai. Họ báo "chờ 2 giây" → chờ đúng 2 giây, hỏi lại, nhận được câu trả lời.
3. Hệ thống ghi lại "câu này do model dự phòng trả lời", người trực nhận cảnh báo.
4. Cùng lúc, việc phân loại yêu cầu: máy chủ AI nội bộ báo hết chỗ → chuyển sang phân loại bằng từ khoá, đánh dấu để làm lại sau.

Khách nhận câu trả lời sau vài giây thay vì vòng xoay mãi (con số minh hoạ, không phải đo thật). Không ai phải can thiệp tay. Khi model chính khoẻ lại, cầu dao tự thăm dò và tự bật lại.

Ba cơ chế này không thay thế nhau mà bù cho nhau. Thiếu thử lại thì một lỗi thoáng qua cũng thành lỗi với khách. Thiếu đường vòng thì thử lại hết lượt là hết cách. Thiếu cầu dao thì khách nào cũng phải trả giá bằng thời gian chờ cho một sự cố đã rõ.
