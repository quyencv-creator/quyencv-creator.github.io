---
title: "Vector database là gì? Giải thích từ con số tới index, kèm ví dụ cụ thể"
description: "Vector database lưu và tìm dữ liệu theo ý nghĩa thay vì theo từ khóa. Bài viết giải thích từ đầu: embedding là gì, vì sao 'gần nhau' lại nghĩa là 'giống nhau', vì sao database thường không làm được việc này nhanh, các loại index như HNSW và IVF hoạt động thế nào, và khi nào nên dùng pgvector thay vì một vector database riêng - với ví dụ một shop online tìm câu hỏi thường gặp."
pubDate: 2026-12-15
tags: [ai, python, backend, architecture]
draft: true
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

## Ví dụ cụ thể với pgvector

Nếu đã dùng Postgres, cách nhanh nhất để thử là extension **pgvector**. Nó thêm kiểu dữ liệu `vector` và index HNSW, IVFFlat ngay trong Postgres.

```sql
CREATE EXTENSION vector;

CREATE TABLE faqs (
    id        bigserial PRIMARY KEY,
    section   text,               -- metadata để lọc: 'doi_tra', 'giao_hang'...
    question  text,
    answer    text,
    embedding vector(768)         -- số chiều phải khớp với mô hình embedding
);

CREATE INDEX ON faqs USING hnsw (embedding vector_cosine_ops);
```

Khi có câu hỏi của khách, ứng dụng tạo embedding cho câu đó rồi truy vấn:

```sql
SELECT question, answer
FROM faqs
WHERE section = 'doi_tra'                -- lọc theo metadata (tùy chọn)
ORDER BY embedding <=> $1                -- <=> là khoảng cách cosine
LIMIT 5;
```

Toàn bộ luồng:

```
Lúc nạp dữ liệu:   câu hỏi FAQ ─► mô hình embedding ─► vector ─► lưu vào bảng faqs
Lúc khách tìm:     câu của khách ─► mô hình embedding ─► vector ─► ORDER BY <=> LIMIT 5
```

Kết quả trả về câu "Hàng đã dùng có hoàn tiền không?" đứng đầu, đúng thứ khách cần, dù không chung từ khóa nào.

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
