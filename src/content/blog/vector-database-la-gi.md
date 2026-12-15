---
title: "Vector database là gì? Giải thích từ con số tới index, kèm ví dụ cụ thể"
description: "Vector database lưu và tìm dữ liệu theo ý nghĩa thay vì theo từ khóa. Bài viết giải thích từ đầu: embedding là gì, vì sao 'gần nhau' lại nghĩa là 'giống nhau', vì sao database thường không làm được việc này nhanh, các loại index như HNSW và IVF hoạt động thế nào, và khi nào nên dùng pgvector thay vì một vector database riêng - với ví dụ một shop online tìm câu hỏi thường gặp."
pubDate: 2026-12-15
tags: [ai, python, backend, architecture]
draft: false
---

## Bài toán: khách hỏi một kiểu, tài liệu viết một kiểu

Một shop online có trang câu hỏi thường gặp với khoảng 300 câu. Khách gõ vào ô tìm kiếm:

> áo mặc rồi có trả lại được không

Trong tài liệu, câu trả lời nằm ở mục:

> **Chính sách đổi trả**: Sản phẩm đã qua sử dụng không được hoàn tiền, trừ trường hợp lỗi do nhà sản xuất.

Tìm theo từ khóa thì không ra. Câu của khách có "mặc rồi", "trả lại". Tài liệu viết "đã qua sử dụng", "hoàn tiền", "đổi trả". Gần như không có từ nào trùng, dù hai câu nói về cùng một chuyện.

Thứ cần ở đây là tìm theo **ý nghĩa**, không phải theo **chữ**. Vector database là công cụ làm việc đó.

## Bước 1: biến câu chữ thành tọa độ

Hãy tưởng tượng mỗi câu được đặt lên một tấm bản đồ, sao cho **những câu có nghĩa gần nhau thì nằm gần nhau**.

Để dễ hình dung, thử với bản đồ chỉ có 2 trục. Trục ngang: câu nói về **tiền và trả hàng** nhiều hay ít. Trục dọc: câu nói về **giao hàng** nhiều hay ít.

```
 giao hàng
   ▲
 1 │   • "Bao lâu thì nhận được hàng?"
   │        • "Phí ship bao nhiêu?"
   │
   │
   │                         • "Hàng đã dùng có hoàn tiền không?"
   │                       • "áo mặc rồi có trả lại được không"
 0 └──────────────────────────────────────────────► tiền, trả hàng
   0                                              1
```

Câu của khách nằm sát câu "Hàng đã dùng có hoàn tiền không?", dù hai câu không chung từ nào. Nó nằm xa câu về phí ship.

Mỗi câu giờ là một cặp số, ví dụ `[0.82, 0.10]`. Một dãy số như vậy gọi là **vector**. Quá trình biến câu chữ thành vector gọi là **embedding**.

Trong thực tế, không ai tự đặt trục. Một **mô hình embedding** (một mô hình AI chuyên dụng, nhỏ hơn nhiều so với ChatGPT) đọc câu và trả về một vector vài trăm tới vài nghìn chiều, thay vì 2 chiều. Mỗi chiều không có tên dễ hiểu như "tiền" hay "giao hàng", nhưng nguyên tắc vẫn giữ nguyên: **nghĩa gần thì vector gần**.

```python
# Minh họa với một thư viện embedding bất kỳ
v = embed("áo mặc rồi có trả lại được không")
print(len(v))   # ví dụ 768 hoặc 1536, tùy mô hình
print(v[:5])    # [0.021, -0.113, 0.087, 0.004, -0.051]  - một dãy số dài
```

## Bước 2: "gần nhau" đo bằng gì

Khi đã có vector, câu hỏi "câu nào giống câu của khách nhất" trở thành "vector nào gần vector của khách nhất". Có vài cách đo khoảng cách, phổ biến nhất là **cosine similarity**: đo góc giữa hai vector. Hai vector cùng hướng thì giống nhau, vuông góc thì không liên quan.

```python
import numpy as np

def cosine(a, b):
    return np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b))

q = np.array([0.80, 0.12])   # câu của khách
a = np.array([0.82, 0.10])   # "Hàng đã dùng có hoàn tiền không?"
b = np.array([0.15, 0.90])   # "Phí ship bao nhiêu?"

cosine(q, a)   # ~0.999 - rất giống
cosine(q, b)   # ~0.30  - ít liên quan
```

Đó là toàn bộ ý tưởng cốt lõi. Phần còn lại của vector database là làm việc này **nhanh**, với **rất nhiều** vector.

## Vì sao database thường không làm nhanh được

Với 300 câu hỏi, cách đơn giản nhất là so vector của khách với cả 300 vector, chọn ra vài cái gần nhất. Máy tính làm việc này trong chớp mắt.

Bây giờ thay 300 câu hỏi bằng **5 triệu sản phẩm**, mỗi vector 1536 chiều. Mỗi lần tìm phải làm 5 triệu phép so sánh, mỗi phép là 1536 phép nhân. Mỗi lần khách gõ một từ khóa là vài tỉ phép tính. Không thể chạy kiểu đó cho mỗi request.

Database thông thường như Postgres hay MySQL có index B-tree, rất giỏi trả lời câu hỏi "tìm dòng có `id = 42`" hay "tìm đơn có giá từ 100 tới 200 nghìn". B-tree hoạt động vì dữ liệu sắp được theo **một chiều**. Không có cách nào sắp 5 triệu điểm trong không gian 1536 chiều thành một hàng để tra cứu nhanh "điểm nào gần điểm này nhất".

Đây là chỗ vector database xuất hiện: nó có những loại index được thiết kế riêng cho câu hỏi "**tìm K vector gần nhất**".

## Bước 3: index cho vector, đánh đổi chính xác lấy tốc độ

Các index vector phổ biến đều đi theo cùng một hướng: **không đảm bảo tìm ra đúng những vector gần nhất tuyệt đối, nhưng tìm ra gần đúng, nhanh hơn rất nhiều lần**. Cách tìm này gọi là **ANN** (Approximate Nearest Neighbor, tìm láng giềng gần nhất xấp xỉ).

Với tìm kiếm theo nghĩa, "gần đúng" thường là đủ. Khách cần 5 câu trả lời liên quan, không cần đúng 5 câu toán học gần nhất.

Hai loại index hay gặp nhất:

### IVF: chia thành khu vực

Hình dung chia cả thành phố thành 1.000 phường. Mỗi ngôi nhà (vector) thuộc phường gần nó nhất. Khi cần tìm nhà gần một địa chỉ, không đi khắp thành phố mà chỉ tìm trong vài phường gần địa chỉ đó.

```
  ┌─────┬─────┬─────┐
  │ • • │  •  │ •   │      Câu hỏi ★ rơi vào phường giữa.
  │  •  │ •★• │  •  │      Chỉ so với những điểm trong phường đó
  │ •   │  •  │ • • │      và vài phường bên cạnh.
  └─────┴─────┴─────┘
```

Đánh đổi: nếu vector đúng nằm ở phường bên cạnh mà không được xét tới, nó bị bỏ sót. Xét càng nhiều phường thì càng chính xác, nhưng càng chậm.

### HNSW: mạng lưới người quen

Hình dung mỗi vector là một người, quen với vài chục người khác giống mình. Có thêm vài "người quen ở xa" để đi đường tắt. Muốn tìm người giống một mô tả nhất, bắt đầu từ một người bất kỳ, hỏi: "Trong số người quen của bạn, ai giống mô tả này hơn?", rồi chuyển sang người đó, lặp lại tới khi không ai gần hơn nữa.

Nhờ các tầng đường tắt, chỉ cần vài chục bước nhảy là tới đúng khu vực, thay vì phải hỏi cả triệu người.

HNSW thường cho kết quả chính xác và nhanh hơn IVF, đổi lại tốn nhiều RAM hơn và xây index chậm hơn. Đây là loại index mặc định của nhiều vector database hiện nay.

## Vector database làm thêm những gì

Ngoài lưu vector và index ANN, một vector database dùng được trên production còn cần:

- **Lưu metadata cùng vector**: danh mục sản phẩm, giá, ngôn ngữ, quyền truy cập.
- **Lọc kết hợp với tìm gần nhất**: "tìm câu hỏi gần nhất, nhưng chỉ trong mục *đổi trả*" hoặc "sản phẩm gần nhất, giá dưới 500 nghìn, còn hàng". Phần này khó hơn tưởng tượng: lọc trước rồi tìm, hay tìm rồi mới lọc, cho kết quả và tốc độ khác nhau.
- **Thêm, sửa, xóa** vector mà không phải xây lại cả index.
- **Scale**: chia dữ liệu ra nhiều máy khi vượt quá một máy.

## Ví dụ trọn vẹn: trợ lý trả lời chính sách của shop

Phần trên là lý thuyết. Phần này đi qua một ví dụ cụ thể từ đầu tới cuối: shop muốn ô chat trên web tự trả lời câu hỏi về chính sách đổi trả, giao hàng, thanh toán, bảo hành, dựa trên tài liệu chính sách nội bộ khoảng 40 trang.

Ví dụ dùng **pgvector**, extension thêm kiểu dữ liệu vector và index HNSW vào Postgres. Cách tổ chức dữ liệu tương tự với Qdrant, Milvus hay các vector database khác, chỉ khác cú pháp.

### Bước 1: cắt tài liệu thành các đoạn

Không lưu cả 40 trang thành một vector. Một vector cho 40 trang chỉ còn giữ được ý chung kiểu "tài liệu về chính sách shop", mất hết chi tiết. Tài liệu được cắt theo mục, mỗi đoạn vài trăm từ, đủ để tự đứng một mình:

```
Tài liệu "Chính sách bán hàng v3.2"
├── Mục 2.1  Điều kiện đổi trả              → đoạn #101
├── Mục 2.2  Hàng đã qua sử dụng            → đoạn #102
├── Mục 2.3  Thời hạn hoàn tiền              → đoạn #103
├── Mục 3.1  Phí giao hàng nội thành         → đoạn #201
├── Mục 3.2  Giao hàng tỉnh                  → đoạn #202
└── ...
```

### Bước 2: mỗi đoạn lưu những gì

Mỗi đoạn là một dòng trong bảng, gồm ba phần: **nội dung**, **vector**, và **metadata**.

```sql
CREATE EXTENSION vector;

CREATE TABLE policy_chunks (
    id              bigserial PRIMARY KEY,

    -- Nội dung: thứ sẽ đưa cho người đọc hoặc cho LLM
    content         text NOT NULL,
    title           text,                    -- "2.2 Hàng đã qua sử dụng"

    -- Vector: thứ dùng để tìm
    embedding       vector(768) NOT NULL,    -- số chiều phải khớp mô hình embedding

    -- Metadata: thứ dùng để lọc, trích dẫn, và vận hành
    doc_id          text NOT NULL,           -- "chinh-sach-ban-hang"
    doc_version     text NOT NULL,           -- "v3.2"
    section         text NOT NULL,           -- 'doi_tra', 'giao_hang', 'thanh_toan', 'bao_hanh'
    audience        text NOT NULL,           -- 'public' hoặc 'internal'
    language        text NOT NULL,           -- 'vi', 'en'
    source_url      text,                    -- link tới mục gốc để trích dẫn
    effective_from  date,                    -- chính sách áp dụng từ ngày nào
    effective_to    date,                    -- NULL nếu đang hiệu lực
    embedding_model text NOT NULL,           -- tên và phiên bản mô hình đã tạo vector
    content_hash    text NOT NULL,           -- để biết đoạn nào đổi nội dung cần tạo lại vector
    updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ON policy_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX ON policy_chunks (section, audience, language);
```

Một dòng dữ liệu thật trông như sau, vector cắt bớt cho dễ đọc:

| Trường | Giá trị |
|---|---|
| `id` | 102 |
| `title` | 2.2 Hàng đã qua sử dụng |
| `content` | Sản phẩm đã qua sử dụng, giặt hoặc mất tem mác không được đổi trả hay hoàn tiền, trừ trường hợp lỗi do nhà sản xuất được phát hiện trong vòng 7 ngày kể từ khi nhận hàng. |
| `embedding` | `[0.021, -0.113, 0.087, 0.004, …]` (768 số) |
| `doc_id` / `doc_version` | chinh-sach-ban-hang / v3.2 |
| `section` | doi_tra |
| `audience` | public |
| `language` | vi |
| `source_url` | /chinh-sach#hang-da-su-dung |
| `effective_from` / `effective_to` | 2026-01-01 / NULL |
| `embedding_model` | multilingual-embed-v2 |

Vì sao mỗi trường metadata tồn tại:

- **`section`**: thu hẹp phạm vi tìm khi đã biết khách hỏi về chủ đề gì. Câu hỏi về đổi trả không nên lấy nhầm đoạn về bảo hành, dù câu chữ đôi khi giống nhau.
- **`audience`**: tài liệu có cả phần nội bộ, ví dụ "nhân viên được phép linh động duyệt đổi trả tới 10 ngày cho khách VIP". Ô chat công khai **chỉ được** tìm trong `audience = 'public'`. Đây là bộ lọc an toàn, không phải bộ lọc chất lượng.
- **`language`**: khách hỏi tiếng Việt thì trả đoạn tiếng Việt.
- **`effective_from`, `effective_to`**: chính sách thay đổi theo thời gian. Bản cũ vẫn được giữ để tra cứu khiếu nại cũ, nhưng ô chat chỉ trả lời theo bản đang hiệu lực.
- **`source_url`**: để câu trả lời kèm link "Xem chính sách gốc". Khách và nhân viên kiểm tra lại được.
- **`embedding_model`**: đổi mô hình embedding thì vector cũ và mới không so sánh được với nhau. Trường này cho biết dòng nào cần tạo lại.
- **`content_hash`**: khi tài liệu được sửa, chỉ tạo lại vector cho những đoạn thật sự đổi nội dung, không chạy lại cả 40 trang.

Lúc nạp dữ liệu, mỗi đoạn đi qua mô hình embedding một lần:

```
đoạn văn bản ─► mô hình embedding ─► vector 768 số ─► INSERT kèm metadata
```

### Bước 3: khách hỏi, hệ thống so sánh thế nào

Khách gõ vào ô chat:

> áo mặc rồi có trả lại được không

**3a. Tạo vector cho câu hỏi**, bằng **đúng mô hình** đã dùng lúc nạp dữ liệu:

```
"áo mặc rồi có trả lại được không"  ─►  [0.019, -0.108, 0.091, 0.010, …]
```

**3b. Lọc bằng metadata, rồi tìm gần nhất:**

```sql
SELECT id, title, content, source_url,
       1 - (embedding <=> $1) AS similarity   -- <=> là khoảng cách cosine
FROM policy_chunks
WHERE audience = 'public'
  AND language = 'vi'
  AND effective_to IS NULL                    -- chỉ chính sách đang hiệu lực
ORDER BY embedding <=> $1
LIMIT 5;
```

Lưu ý `<=>` trả về **khoảng cách** (càng nhỏ càng gần), nên `1 - khoảng cách` là **độ tương đồng** (càng lớn càng giống).

**3c. Kết quả trả về** (điểm số mang tính minh họa):

| Hạng | Đoạn | Độ tương đồng |
|---|---|---|
| 1 | 2.2 Hàng đã qua sử dụng | 0.86 |
| 2 | 2.1 Điều kiện đổi trả | 0.81 |
| 3 | 2.3 Thời hạn hoàn tiền | 0.74 |
| 4 | 5.1 Bảo hành sản phẩm lỗi | 0.62 |
| 5 | 3.1 Phí giao hàng nội thành | 0.31 |

Đọc bảng này:

- Đoạn đúng nhất đứng đầu, dù câu của khách không chung từ khóa nào với nó: "mặc rồi" khớp với "đã qua sử dụng", "trả lại" khớp với "đổi trả, hoàn tiền".
- Ba đoạn đầu cùng nói về đổi trả, đều có ích làm ngữ cảnh.
- Đoạn về phí giao hàng vẫn lọt vào top 5 với điểm 0.31. Vector database **luôn trả đủ K kết quả**, kể cả khi kết quả cuối gần như không liên quan.

**3d. Cắt bằng ngưỡng.** Ứng dụng chỉ giữ những đoạn có độ tương đồng trên một ngưỡng, ví dụ 0.6. Ngưỡng này không có giá trị chung đúng cho mọi trường hợp. Nó phụ thuộc vào mô hình embedding và dữ liệu, và được chọn bằng cách thử trên một bộ câu hỏi mẫu. Nếu không đoạn nào vượt ngưỡng, ô chat trả lời "Mình chưa tìm thấy thông tin này, bạn để lại câu hỏi để nhân viên hỗ trợ nhé", thay vì cố trả lời từ một đoạn không liên quan.

**3e. Dùng kết quả.** Có hai cách:

- **Tìm kiếm thuần**: hiển thị 3 đoạn đầu kèm link `source_url`. Khách tự đọc.
- **RAG**: đưa 3 đoạn đầu cho LLM kèm câu hỏi, yêu cầu trả lời ngắn gọn **chỉ dựa trên các đoạn này** và trích dẫn nguồn. Khách nhận được: *"Áo đã mặc hoặc giặt thì không đổi trả được, trừ khi có lỗi từ nhà sản xuất và bạn báo trong 7 ngày kể từ khi nhận hàng. [Xem chính sách]"*

### Khi metadata cứu tình huống

Một tình huống thật dễ gặp: tháng sau, shop đổi chính sách, thời hạn báo lỗi từ 7 ngày thành 14 ngày. Đội nội dung sửa tài liệu thành v3.3.

- Đoạn #102 cũ được đánh dấu `effective_to = 2026-02-01`, **không xóa**. Khiếu nại của đơn tháng 1 vẫn tra được theo chính sách cũ.
- Đoạn mới được thêm với `doc_version = 'v3.3'`, `effective_from = 2026-02-01`.
- Nhờ `content_hash`, chỉ những đoạn thật sự thay đổi mới được tạo lại vector.
- Ô chat tự trả lời theo 14 ngày vì truy vấn có `effective_to IS NULL`.

Nếu không có metadata, hệ thống sẽ có hai đoạn gần như giống hệt nhau, một nói 7 ngày, một nói 14 ngày, cùng điểm tương đồng cao. LLM nhận cả hai và có thể trả lời bất kỳ con số nào.

## Dùng pgvector hay một vector database riêng

Có nhiều lựa chọn: pgvector, Qdrant, Milvus, Weaviate, Pinecone, và Elasticsearch hay OpenSearch cũng có tìm kiếm vector.

**Bắt đầu với pgvector khi:**

- Đã dùng Postgres. Không thêm hệ thống mới để vận hành, backup, giám sát.
- Dữ liệu ở mức vài triệu vector trở xuống.
- Cần kết hợp vector với dữ liệu quan hệ: join với bảng sản phẩm, lọc theo quyền, transaction.

**Cân nhắc vector database riêng khi:**

- Hàng chục triệu vector trở lên, cần chia ra nhiều máy.
- Tìm kiếm vector là tải chính, không muốn nó tranh tài nguyên với database giao dịch.
- Cần các tính năng chuyên sâu như lọc metadata phức tạp ở quy mô lớn, nhiều loại index, nén vector.

Các mốc số lượng trên chỉ là định hướng. Giới hạn thật phụ thuộc vào số chiều, RAM, yêu cầu độ trễ, và nên đo bằng dữ liệu của chính bạn.

## Những điểm hay vấp phải

- **Đổi mô hình embedding là phải tạo lại toàn bộ vector.** Vector từ hai mô hình khác nhau không so sánh được với nhau, kể cả khi cùng số chiều. Nên lưu tên và phiên bản mô hình cùng dữ liệu.
- **Văn bản dài phải cắt nhỏ.** Một tài liệu 20 trang gộp thành một vector sẽ mất gần hết chi tiết. Thường cắt thành các đoạn vài trăm từ, mỗi đoạn một vector. Cắt thế nào ảnh hưởng lớn tới chất lượng tìm kiếm.
- **Tìm theo nghĩa không thay được tìm theo từ khóa.** Mã sản phẩm `SM-221`, mã đơn, tên riêng: tìm theo từ khóa chính xác hơn nhiều. Hệ thống thật thường kết hợp cả hai, mình viết ở bài [Smart search: các lớp phía sau một ô tìm kiếm](/blog/smart-search-cac-lop-khi-tim-kiem/).
- **Kết quả "gần nhất" chưa chắc là đúng.** Vector database luôn trả về K kết quả gần nhất, kể cả khi không có kết quả nào thật sự liên quan. Cần một ngưỡng điểm tối thiểu, dưới ngưỡng thì trả lời "không tìm thấy".
- **Recall phải đo, không đoán.** Index ANN có tham số đánh đổi giữa tốc độ và độ chính xác. Lấy một bộ câu hỏi mẫu, so kết quả của index với kết quả tìm vét cạn, để biết index đang bỏ sót bao nhiêu.

Vector database là nền móng của RAG, kỹ thuật cho LLM đọc tài liệu riêng trước khi trả lời. Các thư viện và công cụ xung quanh RAG bằng Python có ở bài [Hệ sinh thái Python cho AI, LLM và RAG](/blog/he-sinh-thai-python-ai-llm-rag/).
