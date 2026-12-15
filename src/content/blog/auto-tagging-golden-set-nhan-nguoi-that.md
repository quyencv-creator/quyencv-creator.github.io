---
title: "Auto tagging bằng AI: vì sao vẫn cần người thật dán nhãn, và giá trị của một bộ golden set 1.000 mẫu"
description: "LLM gắn tag cho sản phẩm hay bài viết rất nhanh và trông rất đúng. Nhưng 'trông đúng' không đo được. Bài viết giải thích vì sao bài toán auto tagging cần một bộ golden set do người thật dán nhãn, vì sao khoảng 1.000 mẫu là con số hợp lý, cách xây bộ nhãn cho đáng tin, và golden set được dùng vào những quyết định nào - kèm ví dụ một shop thời trang và phác thảo bằng Go."
pubDate: 2026-12-15
tags: [ai, golang, backend, architecture]
draft: true
---

## Bài toán

Một shop thời trang có khoảng 40 nghìn sản phẩm. Mỗi sản phẩm cần được gắn tag để lọc và tìm kiếm: loại sản phẩm, chất liệu, kiểu dáng, dịp sử dụng, mùa, tính năng như "chống thấm" hay "co giãn". Bộ tag có khoảng 120 tag.

Trước đây đội nội dung gắn tag bằng tay khi đăng sản phẩm. Mỗi người gắn một kiểu, nhiều sản phẩm thiếu tag, sản phẩm cũ thì gần như không có tag nào. Bộ lọc "Chất liệu: Linen" trên web chỉ ra một phần nhỏ số sản phẩm linen thật sự có trong kho.

Đội quyết định dùng LLM để gắn tag tự động: đưa tên, mô tả, thông số và ảnh cho model, model trả về danh sách tag từ bộ 120 tag. Thử trên 20 sản phẩm, kết quả trông rất ổn. Mọi người hào hứng, muốn chạy luôn cho 40 nghìn sản phẩm.

Câu hỏi mà không ai trả lời được lúc đó: **"Ổn" là ổn bao nhiêu?**

## "Trông đúng" không phải là một con số

Khi xem 20 kết quả bằng mắt, ta gặp ba vấn đề:

- **Ta chỉ thấy cái được gắn, không thấy cái bị thiếu.** Model gắn "áo sơ mi, cotton, công sở" trông hoàn toàn hợp lý. Nhưng nó quên "dài tay" và "form rộng", và không ai để ý vì ta không tự liệt kê đủ tag đúng trước khi nhìn.
- **20 mẫu không đại diện cho 40 nghìn.** 20 mẫu thử thường là áo thun, quần jean, những sản phẩm phổ biến và dễ. Những tag hiếm và khó, như "chống tia UV", "may đo", "đồ bầu", có thể không xuất hiện lần nào.
- **Không so sánh được.** Tuần sau sửa prompt, hoặc đổi sang model rẻ hơn, lại nhìn 20 mẫu khác và thấy "cũng ổn". Không biết tốt lên hay tệ đi.

Muốn đo, cần biết **đáp án đúng** cho một tập sản phẩm, rồi so kết quả của model với đáp án đó. Tập sản phẩm có đáp án đúng này gọi là **golden set**.

## Vì sao đáp án phải do người làm

Ý tưởng hấp dẫn là dùng model mạnh nhất để tạo đáp án, rồi dùng đáp án đó chấm model rẻ hơn. Có ba lý do không nên làm vậy cho golden set:

**1. Vòng tròn tự xác nhận.** Nếu model mạnh nhất hiểu sai một tag, ví dụ luôn gắn "công sở" cho mọi áo sơ mi kể cả sơ mi họa tiết đi biển, thì đáp án cũng sai theo. Mọi model sau đó được chấm là "đúng" khi lặp lại cùng lỗi đó. Golden set phải độc lập với thứ nó dùng để đo.

**2. Định nghĩa tag là quyết định nghiệp vụ, không phải kiến thức chung.** "Form rộng" bắt đầu từ đâu? Áo khoác mỏng có tính là "thu đông" không? Đồ "công sở" có bao gồm quần jean tối màu không? Model không biết shop định nghĩa thế nào. Người dán nhãn, làm theo một bộ hướng dẫn do đội kinh doanh thống nhất, mới tạo ra được định nghĩa đó.

**3. Quá trình dán nhãn làm lộ ra chỗ mơ hồ trong bộ tag.** Khi hai người dán cùng một sản phẩm mà ra kết quả khác nhau, đó thường không phải lỗi của ai, mà là **định nghĩa tag chưa rõ**. Đây là phát hiện quý nhất của cả quá trình, và chỉ có khi người thật ngồi làm.

Model vẫn có chỗ trong quá trình này: gợi ý nhãn để người duyệt nhanh hơn, hoặc dán nhãn cho tập huấn luyện quy mô lớn. Nhưng **bộ dùng để đo** thì phải là người quyết định cuối cùng.

## Vì sao khoảng 1.000 mẫu

Con số 1.000 không phải ngẫu nhiên. Nó đến từ hai yêu cầu.

**Đủ để con số đo được có ý nghĩa.** Giả sử model gắn đúng 90% tag. Đo trên 100 mẫu, sai số thống kê vào khoảng ±6 điểm phần trăm: con số thật có thể nằm đâu đó từ 84% tới 96%. Đo trên 1.000 mẫu, sai số còn khoảng ±2 điểm. Khi so prompt A đạt 89% và prompt B đạt 92%, chỉ với 1.000 mẫu mới bắt đầu nói được B tốt hơn thật hay chỉ do may.

**Đủ để mỗi tag có số mẫu tối thiểu.** Đây mới là lý do chính. Với 120 tag, chọn ngẫu nhiên 1.000 sản phẩm thì tag phổ biến như "cotton" xuất hiện vài trăm lần, còn tag hiếm như "đồ bầu" có thể chỉ 2 lần, hoặc không lần nào. Không đo được độ chính xác của một tag chỉ có 2 mẫu.

Nên 1.000 mẫu không được chọn hoàn toàn ngẫu nhiên, mà theo kiểu **lấy mẫu phân tầng**:

- Khoảng 600 sản phẩm chọn ngẫu nhiên, để phản ánh đúng phân bố thật của kho hàng.
- Khoảng 400 sản phẩm chọn có chủ đích, để mỗi tag có **ít nhất 20 đến 30 mẫu dương tính** (sản phẩm thật sự mang tag đó).
- Trong nhóm có chủ đích, cố ý đưa vào **ca khó**: sản phẩm mô tả sơ sài, sản phẩm nhiều tag, sản phẩm nằm giữa hai tag dễ nhầm như "áo khoác mỏng" với "áo sơ mi khoác ngoài".

Khi tính chỉ số tổng, phần chọn có chủ đích được tính lại theo trọng số để không làm lệch con số chung.

## Cách xây golden set cho đáng tin

Một golden set dán nhãn ẩu còn nguy hiểm hơn không có, vì nó cho ta một con số sai mà ai cũng tin. Quy trình đội mình áp dụng:

**1. Viết hướng dẫn dán nhãn trước khi dán.** Mỗi tag có định nghĩa, ví dụ đúng, ví dụ sai, và cách xử lý ca biên. Ví dụ:

> **Form rộng**: áo có độ rộng ngực lớn hơn số đo ngực chuẩn của size đó từ 10cm trở lên, hoặc mô tả ghi rõ "oversize", "form rộng", "boxy". *Không* gắn cho áo chỉ ghi "thoải mái".

**2. Hai người dán độc lập cho cùng một sản phẩm.** Không xem kết quả của nhau.

**3. Đo mức đồng thuận giữa hai người.** Với mỗi tag, xem hai người thống nhất được bao nhiêu phần trăm. Có chỉ số chuẩn cho việc này như Cohen's kappa, đã trừ đi phần trùng do ngẫu nhiên. Tag nào hai người đồng thuận thấp thì **sửa định nghĩa trước**, rồi dán lại. Không có lý do gì để kỳ vọng model gắn đúng một tag mà chính hai người trong đội còn không thống nhất được.

**4. Người thứ ba phân xử chỗ bất đồng.** Thường là người nắm nghiệp vụ nhất. Quyết định của họ được ghi lại vào hướng dẫn dưới dạng ví dụ mới.

**5. Lưu golden set có phiên bản.** Mỗi lần sửa định nghĩa tag hoặc sửa nhãn là một phiên bản mới. Kết quả đo luôn gắn với phiên bản golden set đã dùng.

Ở quy mô 1.000 sản phẩm, hai người dán và một người phân xử, việc này mất vài ngày công. Đó là chi phí lớn nhất của cả dự án auto tagging, và cũng là khoản đầu tư có lợi nhất.

## Đo cái gì

Mỗi sản phẩm có nhiều tag, nên không đo "đúng hay sai" cho cả sản phẩm, mà đo **theo từng tag**:

- **Precision**: trong những sản phẩm model gắn tag "linen", bao nhiêu phần trăm thật sự là linen. Precision thấp nghĩa là gắn bừa. Khách lọc "linen" sẽ thấy đồ polyester.
- **Recall**: trong những sản phẩm thật sự là linen, model gắn được bao nhiêu phần trăm. Recall thấp nghĩa là bỏ sót. Khách lọc "linen" sẽ không thấy hết hàng.

```go
type TagMetrics struct {
    Tag       string
    Support   int     // số sản phẩm thật sự mang tag này trong golden set
    Precision float64
    Recall    float64
}

func evaluate(golden, predicted map[string][]string) map[string]*TagMetrics {
    tp, fp, fn := map[string]int{}, map[string]int{}, map[string]int{}
    for productID, truth := range golden {
        want := toSet(truth)
        got := toSet(predicted[productID])
        for tag := range got {
            if want[tag] {
                tp[tag]++
            } else {
                fp[tag]++ // gắn sai
            }
        }
        for tag := range want {
            if !got[tag] {
                fn[tag]++ // bỏ sót
            }
        }
    }
    return buildMetrics(tp, fp, fn)
}
```

**Không chỉ nhìn con số trung bình.** Một con số trung bình 90% có thể che giấu việc 10 tag quan trọng nhất đạt 98%, còn tag "chống thấm", thứ khách lọc nhiều nhất mùa mưa, chỉ đạt 60%. Báo cáo theo từng tag, sắp theo mức độ quan trọng với kinh doanh, mới cho biết nên sửa ở đâu.

## Golden set dùng vào những quyết định nào

### Chọn model và prompt

Đội thử ba cấu hình: model mạnh chỉ đọc văn bản, model mạnh đọc cả ảnh, và model rẻ chỉ đọc văn bản. Chạy cả ba trên 1.000 mẫu, so precision và recall theo từng tag. Có thể sẽ thấy model rẻ ngang ngửa ở hầu hết tag, chỉ thua rõ ở những tag cần nhìn ảnh như họa tiết hay kiểu cổ áo. Quyết định lúc đó trở thành dữ liệu: dùng model rẻ, chỉ gọi model đọc ảnh cho nhóm tag cần thị giác. Cách chọn model theo từng bước có ở bài [Model routing và fallback](/blog/model-routing-fallback-ai-agent/).

### Chọn ngưỡng cho từng tag

Model trả về độ tự tin cho mỗi tag. Golden set cho phép chọn ngưỡng riêng từng tag thay vì một ngưỡng chung:

- Tag dùng làm **bộ lọc trên web** như "linen" hay "chống thấm": ưu tiên precision, ngưỡng cao. Thà thiếu còn hơn sai.
- Tag dùng cho **gợi ý sản phẩm tương tự**: ưu tiên recall, ngưỡng thấp hơn. Sót còn tệ hơn hơi lệch.

Sản phẩm có tag nằm giữa hai ngưỡng thì vào hàng chờ cho người duyệt, thay vì tự động gắn hay tự động bỏ.

### Chặn thay đổi làm hỏng chất lượng

Mỗi lần sửa prompt, đổi model, hay nhà cung cấp cập nhật phiên bản model, chạy lại golden set trong CI. Tag nào tụt quá ngưỡng cho phép thì chặn deploy. Không có golden set, những lần tụt chất lượng này chỉ được phát hiện khi đội kinh doanh phàn nàn bộ lọc trên web "dạo này sai nhiều". Quy trình này mình viết chi tiết ở bài [Eval và tracing cho AI agent](/blog/eval-va-tracing-ai-agent/) và [Maintain ứng dụng tích hợp LLM](/blog/maintain-ung-dung-tich-hop-llm/).

### Biết khi nào nên dừng cải thiện

Nếu hai người dán nhãn chỉ đồng thuận 85% ở một tag, thì model đạt 84% ở tag đó đã gần chạm trần. Cố thêm cũng không đáng. Mức đồng thuận giữa người với người cho biết **giới hạn thực tế** có thể đạt được.

## Những sai lầm hay gặp

- **Dùng golden set làm ví dụ trong prompt.** Đưa vài mẫu của golden set vào prompt làm ví dụ, rồi đo trên chính golden set đó, thì kết quả đẹp giả tạo. Ví dụ trong prompt phải lấy từ một tập riêng.
- **Golden set đóng băng trong khi sản phẩm thay đổi.** Một năm sau, shop bán thêm đồ thể thao, có thêm 15 tag mới, nhưng golden set vẫn là 1.000 sản phẩm cũ. Mỗi quý nên bổ sung mẫu cho danh mục và tag mới, và lấy thêm mẫu từ những sản phẩm model gắn sai trên production.
- **Sửa nhãn vàng cho khớp với model.** Khi model "sai", cảm giác tự nhiên là mở golden set ra và thấy "à, thật ra model đúng". Có khi đúng là vậy. Nhưng mọi chỉnh sửa phải qua người phân xử và ghi lại lý do. Nếu không, golden set dần biến thành bản sao của model.
- **Chỉ một người dán nhãn.** Không đo được độ đồng thuận, nên không biết sai số nằm ở model hay ở định nghĩa tag.
- **Tag quá nhiều, định nghĩa quá mỏng.** 120 tag mà mỗi tag chỉ có một dòng mô tả thì cả người lẫn model đều gắn theo cảm tính. Thường nên gộp bớt tag trùng nghĩa trước khi đầu tư dán nhãn.
