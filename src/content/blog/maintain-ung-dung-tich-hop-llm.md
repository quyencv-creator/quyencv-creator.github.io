---
title: "Maintain ứng dụng có tích hợp LLM: không phải làm một lần là xong"
description: Tính năng LLM chạy tốt lúc ra mắt rồi hỏng dần theo những cách mà code thông thường không gặp - model bị thay, chất lượng trôi, tài liệu RAG lỗi thời, prompt phình to, chi phí tăng, người dùng dùng theo cách không ai ngờ. Bài viết đi qua từng vấn đề phát sinh, cách sửa, và những thứ đội dev phải duy trì lâu dài.
pubDate: 2026-12-04
tags: [ai, backend]
draft: false
---

Một tính năng code thông thường, nếu không ai đụng vào, sẽ chạy y như ngày đầu. Một tính năng dùng LLM thì không. Nó có thể hỏng dần dù không ai sửa dòng code nào, vì những thứ nó phụ thuộc vào luôn thay đổi: model do bên ngoài quản lý, dữ liệu do người dùng tạo ra, tài liệu do các phòng ban khác cập nhật, và cách người dùng hỏi cũng thay đổi theo thời gian.

Bài này đi qua những vấn đề thường phát sinh **sau khi** tính năng LLM đã lên production, mỗi vấn đề kèm triệu chứng, nguyên nhân và cách sửa. Cuối bài là danh sách những thứ đội dev phải duy trì lâu dài. Các ví dụ lấy từ những hệ thống trong các bài trước: [chatbot nội bộ](/blog/tich-hop-llm-chatbot-noi-bo/), [RAG](/blog/rag-la-gi-python/), [LLM cho ecommerce](/blog/llm-cho-ecommerce/), [tìm việc bằng AI](/blog/tim-viec-bang-ai-llm-search/) và [AI agent](/blog/eval-va-tracing-ai-agent/).

## 1. Model bị ngừng hỗ trợ hoặc được thay bản mới

**Triệu chứng.** Nhà cung cấp gửi email: phiên bản model bạn đang dùng sẽ ngừng hoạt động sau vài tháng. Đội đổi sang bản mới, chạy thử vài câu thấy ổn, rồi deploy. Một tuần sau: câu trả lời dài gấp đôi trước, JSON thỉnh thoảng có thêm một trường lạ, model từ chối một số câu hỏi trước đây vẫn trả lời bình thường, và chi phí tăng vì số token đầu ra tăng.

**Nguyên nhân.** Model mới "tốt hơn" theo tiêu chí chung của nhà cung cấp, nhưng không chắc tốt hơn theo tiêu chí riêng của bạn. Prompt được tinh chỉnh cho model cũ không đảm bảo cho cùng kết quả trên model mới.

**Cách sửa.**

- **Cố định phiên bản model** trong cấu hình, dùng mã phiên bản đầy đủ chứ không dùng tên chung kiểu "phiên bản mới nhất". Model chỉ thay đổi khi đội chủ động đổi.
- **Đổi model là một dự án nhỏ, không phải một dòng cấu hình**: chạy bộ eval trên model mới, so điểm với model cũ, chỉnh prompt cho tới khi đạt, rồi deploy dần cho một phần người dùng.
- **Theo dõi lịch ngừng hỗ trợ** của nhà cung cấp và đưa vào kế hoạch từ sớm, đừng để tới tuần cuối mới chạy.

```yaml
# Cấu hình của tính năng, nằm trong repo, đi qua review như code
feature: order-support-agent
model: <mã phiên bản đầy đủ, không dùng alias>
prompt_version: v14
max_output_tokens: 800
fallback_model: <model dự phòng đã qua eval>
```

## 2. Chất lượng trôi dần dù không ai đổi gì

**Triệu chứng.** Ba tháng sau khi ra mắt, đội chăm sóc khách hàng nói chatbot "dạo này hay trả lời sai". Không ai đổi code, prompt hay model. Eval trong CI vẫn xanh.

**Nguyên nhân.** Thế giới bên ngoài đã đổi:

- Công ty ra sản phẩm mới, đổi tên gói dịch vụ, nhưng prompt và ví dụ mẫu vẫn dùng tên cũ.
- Người dùng bắt đầu hỏi những kiểu câu mới, ví dụ mùa khuyến mãi thì hỏi về voucher nhiều gấp mười lần.
- Bộ eval được tạo lúc ra mắt nên chỉ phản ánh câu hỏi của ba tháng trước. Nó xanh vì đang kiểm tra những thứ không còn là vấn đề.

**Cách sửa.**

- **Eval trên dữ liệu thật, định kỳ**: mỗi tuần lấy một mẫu hội thoại thật, cho giám khảo (LLM hoặc người) chấm, và theo dõi điểm theo thời gian. Đây là cách duy nhất thấy chất lượng trôi trước khi người dùng phàn nàn.
- **Theo dõi tín hiệu từ người dùng**: tỷ lệ bấm "không hữu ích", tỷ lệ chuyển sang gặp nhân viên, tỷ lệ hỏi lại cùng một câu. Ba con số này tăng là dấu hiệu sớm.
- **Làm mới bộ eval**: mỗi tháng thêm các câu hỏi thật mới, nhất là những câu bị chấm điểm thấp.

## 3. Tài liệu trong RAG đã lỗi thời

**Triệu chứng.** Nhân viên hỏi chatbot nội bộ về chính sách nghỉ phép và nhận câu trả lời đúng theo chính sách **năm ngoái**. Tệ hơn, có lúc chatbot trộn cả chính sách cũ lẫn mới trong một câu trả lời.

**Nguyên nhân.** Phòng nhân sự đã đăng chính sách mới lên wiki, nhưng bản cũ vẫn nằm trong index của RAG. Khi tìm kiếm, cả hai bản đều liên quan, và LLM nhận cả hai.

**Cách sửa.**

- **Đồng bộ index theo sự kiện**: tài liệu được sửa hoặc xóa ở nguồn thì index cập nhật theo, không phải đợi chạy lại thủ công. Tài liệu bị xóa ở nguồn phải bị xóa khỏi index, đây là bước hay bị quên nhất.
- **Gắn metadata hiệu lực**: ngày hiệu lực, phiên bản, trạng thái "đã thay thế". Khi tìm kiếm, lọc bỏ tài liệu đã bị thay thế.
- **Mỗi nguồn tài liệu có người chịu trách nhiệm** về nội dung. Đội dev chịu trách nhiệm đường ống; phòng nhân sự chịu trách nhiệm tài liệu nhân sự đúng và mới nhất.
- **Hiển thị nguồn trích dẫn** kèm ngày cập nhật, để người dùng tự thấy khi câu trả lời dựa trên tài liệu cũ.

## 4. Prompt phình to và tự mâu thuẫn

**Triệu chứng.** Prompt lúc ra mắt dài 400 token. Sáu tháng sau, nó dài 3.000 token, với hàng chục dòng kiểu "KHÔNG ĐƯỢC nhắc tới đối thủ", "LUÔN LUÔN hỏi mã đơn trước", "Nếu khách hỏi về voucher thì...". Không ai dám xóa dòng nào vì không biết dòng đó sửa lỗi gì. Một số dòng mâu thuẫn nhau, và model xử lý mâu thuẫn theo cách không đoán trước được.

**Nguyên nhân.** Mỗi lần có lỗi, cách sửa nhanh nhất là thêm một câu vào prompt. Không có quy trình nào để dọn dẹp.

**Cách sửa.**

- **Prompt nằm trong repo, có phiên bản, qua review** như code. Mỗi thay đổi kèm lý do và link tới sự cố hoặc tình huống eval tương ứng.
- **Mỗi dòng "vá lỗi" trong prompt phải có một tình huống eval đi kèm.** Nhờ vậy, khi muốn xóa hay viết lại một dòng, chạy eval là biết nó còn cần không.
- **Định kỳ viết lại prompt** cho gọn: gom các quy tắc trùng, bỏ quy tắc mâu thuẫn, rồi chạy eval để chắc không làm hỏng gì.
- **Chuyển quy tắc cứng sang code.** "Không hoàn tiền quá 2 triệu" thuộc về code kiểm tra trong tool, không thuộc về prompt.

## 5. Chi phí tăng dần

**Triệu chứng.** Hóa đơn LLM tháng này gấp ba tháng đầu, trong khi số người dùng chỉ tăng 30%.

**Nguyên nhân.** Thường là cộng dồn của nhiều thứ nhỏ:

- Prompt phình to (vấn đề số 4), mà mỗi request đều gửi toàn bộ prompt.
- RAG lấy nhiều tài liệu hơn mỗi lần, ví dụ ai đó tăng top-k từ 5 lên 20 để "trả lời đầy đủ hơn".
- Lịch sử hội thoại không bị cắt bớt, nên cuộc trò chuyện càng dài thì mỗi lượt càng đắt.
- Agent thỉnh thoảng lặp vòng, gọi tool hàng chục lần cho một câu hỏi.
- Một nhóm nhỏ người dùng dùng cực nhiều, ví dụ dùng chatbot nội bộ để dịch tài liệu dài.

**Cách sửa.**

- **Theo dõi chi phí theo từng tính năng và từng request**, không chỉ nhìn tổng hóa đơn cuối tháng. Ghi số token vào và ra cho mỗi lời gọi (tracing đã có sẵn thông tin này).
- **Đặt giới hạn**: số token tối đa mỗi request, số bước tối đa mỗi lần chạy agent, hạn mức mỗi người dùng mỗi ngày.
- **Prompt caching** cho phần prompt cố định dài; cắt bớt hoặc tóm tắt lịch sử hội thoại cũ.
- **Phân luồng model**: câu hỏi đơn giản dùng model nhỏ và rẻ, chỉ những việc khó mới dùng model lớn. Việc chọn model cho từng loại câu cũng phải qua eval.
- **Alert khi chi phí trong ngày vượt ngưỡng**, để phát hiện vòng lặp hay lạm dụng trong vài giờ, không phải vài tuần.

## 6. Nhà cung cấp bị lỗi, quá tải hoặc giới hạn tốc độ

**Triệu chứng.** Vào giờ cao điểm, một phần request nhận lỗi 429 (vượt giới hạn tốc độ) hoặc lỗi quá tải từ nhà cung cấp. Có ngày nhà cung cấp gặp sự cố cả tiếng, và tính năng chết hoàn toàn.

**Cách sửa.**

- **Retry có backoff và jitter** cho lỗi tạm thời, với tổng thời gian chờ có giới hạn.
- **Model hoặc nhà cung cấp dự phòng** đã qua eval, tự chuyển sang khi nguồn chính lỗi liên tục (circuit breaker).
- **Suy giảm có kiểm soát**: tính năng tìm việc bằng AI rơi về tìm theo từ khóa; chatbot hiện "Trợ lý đang bận, bạn có thể liên hệ nhân viên" kèm nút chuyển. Tính năng LLM không được kéo sập luồng chính của sản phẩm.
- **Theo dõi hạn mức** đã dùng so với hạn mức được cấp, và xin tăng trước các đợt cao điểm như sale lớn.

## 7. Output sai định dạng

**Triệu chứng.** Pipeline trích xuất thuộc tính sản phẩm thỉnh thoảng lỗi parse JSON. Tỷ lệ nhỏ, nhưng với hàng triệu sản phẩm là hàng nghìn sản phẩm không có thuộc tính. Hoặc JSON đúng cú pháp nhưng giá trị nằm ngoài danh sách cho phép, như màu "be sữa kem nhạt".

**Cách sửa.**

- **Dùng structured output hoặc tool use** của nhà cung cấp để ép đúng schema, thay vì dặn "hãy trả về JSON" trong prompt.
- **Validate mọi output bằng code** (Pydantic, struct Go với kiểm tra giá trị), retry một lần khi sai, và **đếm tỷ lệ lỗi**. Lỗi bị bỏ qua mà không đếm chính là [nuốt lỗi trong im lặng](/blog/nuot-loi-trong-im-lang/).
- Tỷ lệ lỗi parse tăng đột ngột thường là dấu hiệu có gì đó thay đổi: model, prompt, hoặc một loại dữ liệu đầu vào mới.

## 8. Người dùng dùng theo cách không ai ngờ

**Triệu chứng.** Chatbot tra đơn hàng được dùng để viết email xin nghỉ phép. Khách hỏi chatbot bán hàng về sản phẩm của đối thủ. Có người cố tình dụ chatbot nói điều gây tranh cãi rồi chụp màn hình đăng mạng xã hội.

**Cách sửa.**

- **Phân tích chủ đề hội thoại định kỳ**: nhóm các câu hỏi theo chủ đề và xem chủ đề nào đang tăng. Đôi khi đó là nhu cầu thật đáng làm thành tính năng; đôi khi là thứ cần chặn.
- **Quyết định rõ phạm vi**: câu hỏi ngoài phạm vi thì từ chối lịch sự và hướng sang kênh phù hợp, có tình huống eval cho việc này.
- **Bổ sung tình huống tấn công mới vào eval** mỗi khi phát hiện một kiểu lạm dụng hay prompt injection mới. Danh sách này không bao giờ đóng.

## 9. Từ điển và dữ liệu chuẩn cần cập nhật

**Triệu chứng.** Tìm việc bằng AI không hiểu "MCP" hay "AI agent" là kỹ năng, vì từ điển kỹ năng được xây từ năm ngoái. Hệ thống bán hàng không có màu "xanh matcha" trong danh sách, nên sản phẩm màu đó bị gán nhầm sang "xanh lá".

**Cách sửa.**

- **Theo dõi những gì không khớp**: giá trị LLM trả về bị loại vì nằm ngoài danh sách, câu tìm kiếm không ra kết quả. Đây là nguồn gợi ý để bổ sung từ điển.
- **Quy trình cập nhật từ điển có người duyệt**, rồi **chạy lại** trích xuất cho phần dữ liệu bị ảnh hưởng (chỉ những danh mục liên quan, không phải toàn bộ kho).

## 10. Dữ liệu cá nhân và yêu cầu xóa dữ liệu

**Triệu chứng.** Một khách hàng yêu cầu xóa toàn bộ dữ liệu của mình. Dữ liệu trong database chính đã được xóa, nhưng tin nhắn của họ vẫn nằm trong log hội thoại, trong trace, trong bộ eval được tạo từ hội thoại thật, và có thể trong index RAG.

**Cách sửa.**

- **Biết dữ liệu nằm ở đâu**: liệt kê mọi nơi tính năng LLM lưu nội dung người dùng.
- **Che thông tin cá nhân trước khi lưu** vào trace và trước khi đưa vào bộ eval.
- **Thời hạn lưu trữ** rõ ràng cho log hội thoại và trace, tự động xóa khi hết hạn.

## Đội dev phải duy trì những gì

Một tính năng LLM trên production không chỉ là code. Đây là những thứ cần có người sở hữu và cập nhật thường xuyên:

| Thứ cần duy trì | Vì sao | Người tham gia |
|---|---|---|
| Prompt và mô tả tool | Hành vi của tính năng nằm ở đây | Dev, có phiên bản trong repo |
| Cấu hình model (phiên bản, dự phòng, giới hạn token) | Model thay đổi và bị ngừng hỗ trợ | Dev |
| Bộ eval và bộ dữ liệu chuẩn | Thước đo cho mọi thay đổi | Dev + chuyên gia nghiệp vụ duyệt đáp án |
| Guardrail bằng code (hạn mức, quyền, xác nhận) | Chặn rủi ro thật sự, không phụ thuộc model | Dev |
| Đường ống RAG và index | Tài liệu thay đổi liên tục | Dev lo đường ống, phòng ban lo nội dung |
| Từ điển chuẩn (kỹ năng, màu, danh mục) | Thế giới có từ mới | Đội sản phẩm/nghiệp vụ + dev |
| Dashboard và alert (lỗi, độ trễ, chi phí, chất lượng) | Phát hiện sớm | Dev, on-call |
| Ngân sách chi phí và hạn mức | Tránh hóa đơn bất ngờ | Dev + quản lý |
| Runbook sự cố LLM | Biết làm gì khi nhà cung cấp lỗi hay chi phí tăng vọt | Dev, on-call |
| Chính sách lưu trữ và che dữ liệu | Pháp lý và quyền riêng tư | Dev + pháp chế |

## Nhịp vận hành

Những việc trên không làm một lần, mà theo nhịp đều đặn:

- **Hằng ngày**: xem alert về tỷ lệ lỗi, độ trễ, chi phí trong ngày.
- **Hằng tuần**: đọc một mẫu hội thoại thật, đặc biệt những cái bị đánh giá thấp. Chuyển các trường hợp sai thành tình huống eval. Xem điểm eval online theo thời gian.
- **Hằng tháng**: xem lại chi phí theo tính năng, dọn prompt, bổ sung từ điển, kiểm tra lịch ngừng hỗ trợ model của nhà cung cấp.
- **Theo sự kiện**: model mới hoặc model bị ngừng hỗ trợ, công ty đổi chính sách hay ra sản phẩm mới, đợt cao điểm sắp tới, sự cố bảo mật hoặc lạm dụng mới.

Khi lập kế hoạch cho một tính năng LLM, phần vận hành này cần được tính vào nhân lực và chi phí ngay từ đầu, giống như khi tính chi phí vận hành một service backend, chứ không phải coi như việc phát sinh.
