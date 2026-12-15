---
title: "Auto tagging bằng AI: vì sao vẫn cần người thật dán nhãn, và giá trị của một bộ golden set 1.000 mẫu"
description: "Phân loại 1 triệu bài báo vào 50 tag bằng phễu 3 tầng: từ khóa, vector embedding, rồi LLM cho ca khó. Rẻ và nhanh, nhưng mỗi tầng đều dựa trên một con số kiểu 'độ tin cậy 100%' hay 'ngưỡng 0.85'. Bài viết giải thích vì sao những con số đó chỉ đáng tin khi có một bộ golden set do người thật dán nhãn, vì sao khoảng 1.000 mẫu là đủ, cách xây bộ nhãn, và golden set quyết định những gì trong pipeline - kèm phác thảo bằng Go."
pubDate: 2026-12-15
tags: [ai, golang, backend, architecture]
draft: false
---

## Bài toán: 1 triệu bài báo, 50 tag

Một hệ thống tổng hợp tin tức vừa thu thập về **1.000.000 bài báo tiếng Việt**, cần gắn vào **50 tag chuẩn**: Chứng khoán, Bất động sản, Trí tuệ nhân tạo, Bóng đá, Y tế, Giáo dục... Một bài có thể mang nhiều tag.

Gọi thẳng LLM cho cả triệu bài thì đắt, chậm và vướng rate limit. Nên hệ thống được thiết kế thành một **phễu lọc**: bài dễ được xử lý bằng cách rẻ nhất, chỉ bài khó mới đi tới LLM.

## Phễu 3 tầng

```
1.000.000 bài
     │
 Bước 0: lọc trùng ──────────► 100.000 bài là bản copy → lấy tag của bài gốc
     │ 900.000
 Tầng 1: từ khóa, luật ──────► 300.000 bài rõ ràng → gắn tag ngay
     │ 600.000
 Tầng 2: vector embedding ───► 450.000 bài đủ tự tin → gắn tag
     │ 150.000
 Tầng 3: LLM theo lô ────────► 150.000 bài khó, đa chủ đề
```

**Bước 0, lọc trùng.** Tính mã băm gần đúng (SimHash) của nội dung, tra trong Redis. Bài copy từ báo khác thì lấy luôn tag của bài gốc đã có. Các bài còn lại chỉ giữ tiêu đề, sapo và khoảng 150 từ đầu, rồi đẩy `article_id` vào hàng đợi.

**Tầng 1, từ khóa và luật.** Regex và từ điển từ khóa. Bài có tiêu đề *"VN-Index giảm 15 điểm, cổ phiếu ngân hàng đồng loạt đỏ sàn"* khớp "VN-Index" và "cổ phiếu", gắn ngay tag Chứng khoán. Không tốn tiền, chạy trong vài mili giây.

**Tầng 2, vector embedding.** 50 tag được chuyển sẵn thành 50 vector. Mỗi bài cũng được chuyển thành vector, rồi so độ tương đồng với 50 vector tag. Bài *"HLV Kim Sang-sik triệu tập 30 cầu thủ chuẩn bị cho giải đấu khu vực"* không có chữ "bóng đá" nên lọt qua tầng 1. Nhưng vector của nó gần vector tag Bóng đá với điểm 0.89, **vượt ngưỡng 0.85**, nên được gắn tag Bóng đá. Nếu chưa rõ vector và độ tương đồng là gì, đọc bài [Vector database là gì](/blog/vector-database-la-gi/).

**Tầng 3, LLM cho ca khó.** Những bài giật tít, ẩn dụ, hoặc giao thoa nhiều lĩnh vực như *"Doanh nghiệp địa ốc ứng dụng AI để định giá nhà đất"* (vừa Bất động sản vừa AI). Gom 10 bài vào một prompt, gửi qua Batch API của nhà cung cấp để được giá rẻ hơn, nhận kết quả dạng JSON sau vài giờ.

Với cách chia này, chi phí cho cả triệu bài chỉ còn vài đô la thay vì vài trăm đô nếu gọi LLM cho từng bài nguyên văn. Đây là thiết kế hợp lý. Nhưng hãy nhìn lại các câu trong mô tả trên:

- Tầng 1: "khớp chính xác từ khóa, **độ tin cậy 100%**".
- Tầng 2: "vượt **ngưỡng tự tin 0.85**".
- Tầng 3: model giá rẻ "đủ tốt" cho ca khó.

**Ai đã kiểm chứng những điều đó?** Nếu không trả lời được, cả phễu đang chạy dựa trên niềm tin.

## Mỗi tầng sai theo một kiểu

Thử vài bài thật qua phễu:

**Tầng 1 không phải lúc nào cũng 100%.**

- *"Cổ phiếu Manchester United tăng mạnh sau thương vụ chuyển nhượng"*: khớp "cổ phiếu", bị gắn Chứng khoán. Nhưng người đọc tìm tin về CLB này thì muốn nó nằm ở Bóng đá, hoặc cả hai.
- Từ khóa "AI" khớp với bài *"Du lịch Ai Cập mùa thấp điểm"* nếu bộ lọc bỏ dấu và không phân biệt hoa thường.
- *"Thị trường chứng khoán nhỏ của các CLB nghiệp dư"*: chữ "chứng khoán" dùng theo nghĩa bóng.

Từ khóa đúng **trong đa số** trường hợp, nhưng "đa số" là bao nhiêu phần trăm thì chỉ đo mới biết.

**Ngưỡng 0.85 ở tầng 2 là con số chọn từ đâu?**

- Đặt 0.85, có thể 3% bài được gắn tag sai, và 20% bài đáng lẽ xử lý được lại bị đẩy xuống tầng 3, tốn tiền.
- Đặt 0.80, có thể tầng 2 xử lý thêm được nhiều bài hơn, nhưng tỉ lệ sai tăng lên.
- Và ngưỡng hợp lý cho tag Bóng đá, nơi từ vựng rất đặc trưng, chưa chắc hợp cho tag Kinh tế vĩ mô, nơi từ vựng chồng lấn với Chứng khoán và Bất động sản.

Không có golden set thì 0.85 chỉ là một con số chọn vì "nghe hợp lý".

**Tầng 3 sai một cách khó thấy.**

- Trả về tag ID không tồn tại, ví dụ tag 57 khi chỉ có 50 tag. Lỗi này dễ bắt bằng code.
- Bài đa chủ đề chỉ được gắn một tag, bỏ sót tag thứ hai. Lỗi này **không bắt được bằng code**, vì kết quả vẫn hợp lệ, chỉ là thiếu.
- Gom 10 bài vào một prompt, model nhầm thứ tự, gắn tag của bài 3 cho bài 4.

**Bước 0 cũng có thể sai.** Hai bài có nội dung gần giống nhau nhưng một bài là tin gốc về chứng khoán, bài kia là bình luận lại dưới góc độ bất động sản. SimHash coi là trùng, bài thứ hai nhận nhầm tag của bài thứ nhất.

Tất cả những lỗi này có điểm chung: **nhìn vài kết quả bằng mắt thì thấy ổn**. Ta chỉ thấy tag được gắn, không thấy tag bị thiếu. Và vài chục bài thử thường là bài dễ.

## Golden set: bộ đề có đáp án

**Golden set** là một tập bài, ví dụ 1.000 bài, mà mỗi bài đã có **đáp án đúng do người thật dán nhãn**. Giống như bộ đề thi có đáp án: muốn biết học sinh giỏi tới đâu, cho làm đề rồi chấm, không hỏi học sinh "em thấy mình làm đúng không".

Với golden set, mỗi câu hỏi ở trên trở thành một con số đo được:

- Tầng 1 gắn tag đúng bao nhiêu phần trăm? Tag nào hay sai nhất?
- Với ngưỡng 0.80, 0.85, 0.90, tầng 2 đúng bao nhiêu và đẩy xuống tầng 3 bao nhiêu bài?
- Model giá rẻ ở tầng 3 bỏ sót tag thứ hai bao nhiêu phần trăm, so với model đắt hơn?

## Vì sao đáp án phải do người làm

Ý tưởng hấp dẫn là dùng model mạnh nhất tạo đáp án rồi chấm các tầng còn lại. Không nên, vì ba lý do:

**1. Đề do học sinh tự ra thì luôn đúng.** Nếu model mạnh luôn gắn bài về cổ phiếu CLB bóng đá vào Chứng khoán, đáp án cũng như vậy. Mọi tầng lặp lại lỗi đó đều được chấm là đúng. Bộ đo phải độc lập với thứ được đo.

**2. Định nghĩa tag là quyết định của hệ thống, không phải kiến thức chung.** Bài về cổ phiếu Manchester United là Bóng đá, Chứng khoán, hay cả hai? Bài về chính sách lãi suất ảnh hưởng tới giá nhà thuộc Kinh tế vĩ mô hay Bất động sản? Không có câu trả lời đúng tuyệt đối. Đội sản phẩm phải quyết định, ghi vào hướng dẫn, và người dán nhãn làm theo. Model không biết những quyết định đó.

**3. Quá trình dán nhãn làm lộ ra chỗ mơ hồ.** Khi hai người dán cùng một bài mà ra kết quả khác nhau, thường không phải ai sai, mà là **định nghĩa tag chưa rõ**. Đây là phát hiện quý nhất, và chỉ có khi người thật ngồi làm.

Model vẫn có chỗ trong quá trình: gợi ý nhãn để người duyệt nhanh hơn. Nhưng người là người quyết định cuối cùng.

## Vì sao khoảng 1.000 bài

**Đủ để con số có ý nghĩa.** Giả sử một tầng đúng 90%. Đo trên 100 bài, sai số thống kê khoảng ±6 điểm phần trăm: con số thật nằm đâu đó từ 84% tới 96%. Đo trên 1.000 bài, sai số còn khoảng ±2 điểm. Chỉ với 1.000 bài mới bắt đầu phân biệt được ngưỡng 0.85 đạt 91% và ngưỡng 0.80 đạt 89% là khác biệt thật hay do may.

**Đủ cho từng tag.** 50 tag, mỗi tag cần ít nhất khoảng 20 bài mang tag đó để đo riêng: 50 × 20 = 1.000. Nếu chọn hoàn toàn ngẫu nhiên từ 1 triệu bài, tag phổ biến như Bóng đá có hàng trăm bài, còn tag hiếm như Hàng không có thể chỉ 2 hoặc 3 bài. Nên 1.000 bài được chọn theo kiểu **phân tầng**:

- Khoảng 600 bài ngẫu nhiên, phản ánh đúng phân bố thật.
- Khoảng 400 bài chọn có chủ đích, để mỗi tag đủ mẫu.
- Trong nhóm có chủ đích, cố ý đưa vào **ca khó**: bài đa chủ đề, bài giật tít, bài có từ khóa dễ gây nhầm như "cổ phiếu CLB".

Một điểm quan trọng với phễu nhiều tầng: golden set phải chạy được **qua từng tầng riêng**, không chỉ qua cả phễu. Nghĩa là cho cả 1.000 bài đi qua tầng 1, rồi cả 1.000 bài đi qua tầng 2, rồi tầng 3, mỗi tầng chấm riêng. Có vậy mới biết tầng nào đang kéo chất lượng xuống.

## Cách dán nhãn cho đáng tin

Golden set dán ẩu còn nguy hiểm hơn không có, vì nó cho một con số sai mà ai cũng tin.

**1. Viết hướng dẫn trước khi dán.** Mỗi tag có định nghĩa, ví dụ đúng, ví dụ sai, cách xử lý ca biên:

> **Chứng khoán**: bài có nội dung chính về giao dịch, giá, phát hành hoặc niêm yết cổ phiếu, trái phiếu, chứng chỉ quỹ. Bài về cổ phiếu của một CLB thể thao: gắn **cả** Chứng khoán và Bóng đá. Bài chỉ nhắc chứng khoán theo nghĩa bóng: **không** gắn.

**2. Hai người dán độc lập** cho cùng một bài, không xem kết quả của nhau.

**3. Đo mức đồng thuận giữa hai người** theo từng tag. Có chỉ số chuẩn cho việc này như Cohen's kappa, đã trừ phần trùng do ngẫu nhiên. Tag nào hai người đồng thuận thấp thì sửa định nghĩa trước, rồi dán lại. Không có lý do để kỳ vọng máy gắn đúng một tag mà chính người còn không thống nhất được.

**4. Người thứ ba phân xử** chỗ bất đồng. Quyết định được ghi vào hướng dẫn dưới dạng ví dụ mới.

**5. Lưu golden set có phiên bản.** Mỗi lần sửa định nghĩa hoặc sửa nhãn là một phiên bản mới, và mọi kết quả đo gắn với phiên bản đã dùng.

Với 1.000 bài, hai người dán và một người phân xử, việc này mất vài ngày công. Đó là chi phí lớn nhất của cả dự án, lớn hơn nhiều so với vài đô la chạy phễu, và cũng là khoản đầu tư có lợi nhất.

## Đo cái gì

Mỗi bài có thể nhiều tag, nên đo **theo từng tag** và **theo từng tầng**:

- **Precision**: trong những bài được gắn Chứng khoán, bao nhiêu phần trăm thật sự là Chứng khoán. Thấp nghĩa là gắn bừa, người đọc mục Chứng khoán thấy tin bóng đá.
- **Recall**: trong những bài thật sự là Chứng khoán, bao nhiêu phần trăm được gắn. Thấp nghĩa là bỏ sót, mục Chứng khoán thiếu tin.
- **Tỉ lệ chuyển tầng**: tầng 1 và tầng 2 tự quyết được bao nhiêu phần trăm, bao nhiêu bị đẩy xuống tầng sau. Con số này quyết định chi phí.

```go
type Stage string // "dedup", "rule", "embedding", "llm"

type TagMetrics struct {
    Tag       string
    Stage     Stage
    Support   int // số bài thật sự mang tag này trong golden set
    Precision float64
    Recall    float64
}

// predicted: kết quả của MỘT tầng chạy trên toàn bộ golden set.
// Bài mà tầng đó không đủ tự tin thì không có trong predicted (bị đẩy xuống tầng sau).
func evaluate(golden, predicted map[string][]string) (map[string]*TagMetrics, float64) {
    tp, fp, fn := map[string]int{}, map[string]int{}, map[string]int{}
    decided := 0
    for articleID, truth := range golden {
        got, ok := predicted[articleID]
        if !ok {
            continue // tầng này bỏ qua bài, không tính đúng sai
        }
        decided++
        want, gotSet := toSet(truth), toSet(got)
        for tag := range gotSet {
            if want[tag] {
                tp[tag]++
            } else {
                fp[tag]++ // gắn sai
            }
        }
        for tag := range want {
            if !gotSet[tag] {
                fn[tag]++ // bỏ sót
            }
        }
    }
    coverage := float64(decided) / float64(len(golden)) // tầng này tự quyết được bao nhiêu
    return buildMetrics(tp, fp, fn), coverage
}
```

**Đừng chỉ nhìn con số trung bình.** Trung bình 92% có thể che giấu việc Bóng đá đạt 99%, còn Kinh tế vĩ mô chỉ 70%. Báo cáo theo từng tag mới cho biết nên sửa ở đâu.

## Golden set quyết định những gì trong phễu

### Chọn ngưỡng cho tầng 2, theo từng tag

Chạy tầng 2 trên golden set với nhiều ngưỡng, vẽ ra bảng:

| Ngưỡng | Precision | Tầng 2 tự quyết | Đẩy xuống LLM |
|---|---|---|---|
| 0.80 | thấp hơn | nhiều bài hơn | ít bài hơn |
| 0.85 | ... | ... | ... |
| 0.90 | cao hơn | ít bài hơn | nhiều bài hơn |

Chọn ngưỡng là chọn điểm cân bằng giữa **chất lượng** và **chi phí**, và giờ là lựa chọn có số liệu. Thường sẽ thấy mỗi tag cần một ngưỡng riêng: Bóng đá có thể hạ xuống 0.80 mà vẫn chính xác, Kinh tế vĩ mô phải giữ 0.90.

### Sửa từ điển của tầng 1

Golden set chỉ ra chính xác từ khóa nào gây sai: "cổ phiếu" gắn nhầm bài thể thao, "AI" khớp nhầm "Ai Cập". Sửa luật, chạy lại golden set, thấy precision tăng mà recall không giảm thì giữ. Không có golden set, mỗi lần sửa luật là một lần đoán.

### Chọn model cho tầng 3

So model giá rẻ với model đắt hơn trên đúng những bài khó của golden set. Nếu model rẻ ngang ngửa ở hầu hết tag, chỉ thua ở bài đa chủ đề, có thể dùng model rẻ và chỉ gửi bài đa chủ đề sang model đắt. Cách chọn model theo từng bước có ở bài [Model routing và fallback](/blog/model-routing-fallback-ai-agent/).

### Chặn thay đổi làm hỏng chất lượng

Mỗi lần sửa từ điển, đổi ngưỡng, đổi mô hình embedding, đổi prompt hay đổi model LLM, chạy lại golden set trong CI. Tag nào tụt quá mức cho phép thì chặn deploy. Không có golden set, những lần tụt chất lượng chỉ được phát hiện khi người đọc phàn nàn mục Chứng khoán "dạo này toàn tin bóng đá". Quy trình này mình viết ở bài [Eval và tracing cho AI agent](/blog/eval-va-tracing-ai-agent/) và [Maintain ứng dụng tích hợp LLM](/blog/maintain-ung-dung-tich-hop-llm/).

### Biết khi nào nên dừng

Nếu hai người dán nhãn chỉ đồng thuận 85% ở tag Kinh tế vĩ mô, thì phễu đạt 84% ở tag đó đã gần chạm trần. Cố thêm cũng không đáng. Mức đồng thuận giữa người với người là **giới hạn thực tế** có thể đạt được.

## Những sai lầm hay gặp

- **Lấy bài trong golden set làm ví dụ trong prompt tầng 3.** Đo trên chính những bài model đã được xem đáp án thì kết quả đẹp giả tạo. Ví dụ trong prompt phải lấy từ một tập riêng.
- **Chỉ đo cả phễu, không đo từng tầng.** Con số tổng 92% không cho biết lỗi nằm ở từ khóa, ở ngưỡng embedding hay ở LLM.
- **Golden set đóng băng trong khi tin tức thay đổi.** Một năm sau có chủ đề mới, tag mới, từ vựng mới, nhưng golden set vẫn là 1.000 bài cũ. Mỗi quý nên bổ sung mẫu, đặc biệt lấy từ những bài bị gắn sai trên production.
- **Sửa nhãn vàng cho khớp với máy.** Khi máy "sai", mở golden set ra và thấy "à, thật ra máy đúng". Có khi đúng là vậy. Nhưng mọi chỉnh sửa phải qua người phân xử và ghi lại lý do, nếu không golden set dần thành bản sao của máy.
- **Chỉ một người dán nhãn.** Không đo được mức đồng thuận, nên không biết sai số nằm ở máy hay ở định nghĩa tag.
