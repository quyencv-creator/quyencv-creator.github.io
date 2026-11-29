---
title: "Hệ sinh thái Python cho AI: LLM, RAG và dữ liệu"
description: Bản đồ hệ sinh thái Python khi làm sản phẩm AI - tầng dữ liệu, gọi LLM và structured output, RAG từ parse tài liệu tới rerank, agent và MCP, evaluation, observability, chạy model local - kèm lựa chọn thực tế và những chỗ hay sai.
pubDate: 2026-11-29
tags: [python, ai, backend]
draft: false
---

Python thắng trong mảng AI không phải vì ngôn ngữ nhanh hay đẹp. Nó thắng vì mọi thứ quanh model đều có sẵn: thư viện đọc dữ liệu, framework train, SDK của các nhà cung cấp LLM, vector database client, công cụ eval. Khi một paper hay một model mới ra, bản Python luôn có đầu tiên.

Vấn đề là hệ sinh thái này rộng và thay đổi rất nhanh. Bài này chia nó thành từng tầng, mỗi tầng nói rõ tool nào đang được dùng thật và chỗ nào hay chọn sai.

## Tầng dữ liệu: trước khi có AI phải có data sạch

Phần lớn thời gian của một dự án AI là xử lý dữ liệu, không phải gọi model.

- **pandas**: chuẩn de facto, ecosystem lớn nhất. Nhưng tốn RAM (thường gấp vài lần kích thước file) và chạy đơn luồng.
- **Polars**: viết bằng Rust, lazy evaluation, đa luồng. Với file vài GB, Polars thường chạy được trên laptop ở chỗ pandas bị tràn RAM.
- **DuckDB**: chạy SQL trực tiếp trên Parquet/CSV/S3 mà không cần dựng database. Rất hợp để khám phá dữ liệu và làm ETL vừa và nhỏ.
- **PyArrow / Parquet**: định dạng trao đổi chung. Pandas, Polars, DuckDB, Spark đều đọc ghi Arrow mà gần như không tốn chi phí copy.

Chỗ hay sai: lưu dữ liệu trung gian bằng CSV. CSV mất kiểu dữ liệu (ngày tháng thành chuỗi, số 0 ở đầu mã bị mất), đọc chậm, file to. Dùng Parquet ngay từ đầu.

Khi dữ liệu vượt quá một máy: **Spark (PySpark)** vẫn là lựa chọn phổ biến ở doanh nghiệp, **Ray** khi cần phân tán cả tính toán Python lẫn train/inference. Đừng dựng Spark khi dữ liệu chỉ vài chục GB, DuckDB hay Polars trên một máy đủ RAM thường nhanh hơn và đơn giản hơn nhiều.

Orchestration cho pipeline: **Airflow** (lâu đời, nhiều công ty dùng), **Dagster** (tư duy theo data asset, có lineage), **Prefect** (nhẹ, gần code Python thường).

Notebook: **Jupyter** vẫn phổ biến nhất, **marimo** là notebook dạng file `.py` thuần, tự chạy lại cell phụ thuộc, diff được trong git. Notebook dùng để khám phá; logic chạy production phải tách ra module có test.

## Tầng ML truyền thống và deep learning

Không phải bài toán nào cũng cần LLM. Phân loại ticket, dự đoán churn, phát hiện gian lận trên dữ liệu bảng thường làm tốt hơn và rẻ hơn rất nhiều với ML truyền thống.

- **scikit-learn**: baseline cho mọi bài toán tabular.
- **XGBoost / LightGBM / CatBoost**: gradient boosting, thường thắng deep learning trên dữ liệu bảng.
- **PyTorch**: framework deep learning chính, gần như toàn bộ research và model open source dùng nó.
- **Hugging Face** (`transformers`, `datasets`, `tokenizers`, Hub): nơi lấy model và dataset, gần như là chuẩn chung của cộng đồng.
- **MLflow / Weights & Biases**: theo dõi thí nghiệm, lưu model version.

Chỗ hay đau: cài PyTorch có GPU. Wheel của PyTorch tách theo phiên bản CUDA, và cài nhầm index thì được bản CPU mà không có lỗi nào. Với uv có thể khai báo index riêng cho `torch` trong `pyproject.toml` để cả team và CI cài cùng một bản. Trong Docker, nên dùng base image có sẵn CUDA runtime khớp với driver của máy chạy.

## Tầng gọi LLM: SDK và structured output

Với phần lớn sản phẩm, bạn không train model mà gọi API của nhà cung cấp: SDK `anthropic`, `openai`, `google-genai`, hoặc qua cloud (Bedrock, Vertex AI, Azure).

Điều quan trọng nhất ở tầng này không phải chọn SDK nào, mà là **ép LLM trả về dữ liệu có cấu trúc**. Output dạng text tự do rồi dùng regex để bóc tách sẽ vỡ ngay khi model trả lời khác đi một chút.

```python
from pydantic import BaseModel

class Invoice(BaseModel):
    vendor: str
    total: float
    currency: str
    due_date: str | None
```

Định nghĩa schema bằng Pydantic, rồi dùng tool use / structured output của nhà cung cấp, hoặc thư viện như **instructor** để validate và tự retry khi output sai schema. Pydantic gần như đã thành "ngôn ngữ chung" của tầng này: SDK, framework agent và MCP đều dùng nó để mô tả input/output.

Những thứ phải tự xử lý khi lên production:

- **Retry có backoff** cho lỗi 429/529/5xx, và timeout rõ ràng cho từng request.
- **Prompt caching**: phần prompt cố định dài (system prompt, tài liệu) nên được cache, giảm đáng kể chi phí và latency.
- **Đếm token và đặt giới hạn chi phí** theo user hoặc tenant. Một vòng lặp agent không có giới hạn có thể đốt hết budget trong một đêm.
- **Gateway** như **LiteLLM** khi cần một interface chung cho nhiều nhà cung cấp, fallback giữa các model, và theo dõi chi phí tập trung.

## Tầng RAG: phần khó nằm ở dữ liệu, không phải ở LLM

Mình đã viết về khái niệm và code cơ bản trong bài [RAG là gì](/blog/rag-la-gi-python/). Ở đây chỉ nói về hệ sinh thái và những chỗ quyết định chất lượng.

**Parse tài liệu** là chỗ chất lượng RAG hay mất nhiều nhất. PDF có bảng, có hai cột, có header/footer lặp lại, có ảnh scan. Parse sai thì retrieval tốt đến mấy cũng vô ích.

- **pypdf / PyMuPDF**: lấy text nhanh, hợp với PDF đơn giản.
- **Docling**, **Unstructured**, **Marker**: hiểu layout, bảng, tiêu đề, xuất ra Markdown có cấu trúc.
- Với tài liệu scan hoặc bảng phức tạp: gửi thẳng ảnh trang cho LLM có khả năng đọc ảnh thường cho kết quả tốt hơn OCR truyền thống, đổi lại tốn chi phí hơn.

**Chunking**: chia theo cấu trúc tài liệu (heading, section) thay vì cắt cứng mỗi N ký tự. Gắn metadata (tên tài liệu, section, ngày, quyền truy cập) vào từng chunk để lọc và trích dẫn nguồn.

**Embedding**: gọi API của nhà cung cấp, hoặc chạy model local bằng **sentence-transformers**. Với tiếng Việt, phải tự kiểm tra trên dữ liệu thật; model xếp hạng cao trên benchmark tiếng Anh chưa chắc tốt với tiếng Việt.

**Vector store**:

- **pgvector**: nếu đã dùng Postgres thì bắt đầu ở đây. Một database, transaction và phân quyền dùng chung với dữ liệu nghiệp vụ, đủ cho hàng triệu vector.
- **Qdrant**, **Weaviate**, **Milvus**: khi cần scale lớn, filter phức tạp, hoặc tính năng chuyên dụng.
- **Chroma**, **FAISS**: hợp để prototype và chạy local.

Đừng dựng một vector database riêng chỉ vì tutorial dùng nó. Thêm một hệ thống là thêm backup, monitoring, đồng bộ dữ liệu và phân quyền phải lo.

**Hybrid search và rerank**: vector search kém với mã sản phẩm, tên riêng, số hiệu văn bản. Kết hợp với BM25 / full-text search (Postgres có sẵn), rồi dùng **reranker** (cross-encoder) để sắp xếp lại top kết quả. Bước rerank thường cải thiện chất lượng rõ hơn việc đổi embedding model.

**Framework**: **LlamaIndex** mạnh ở tầng ingest và index, **LangChain** có nhiều integration nhất. Cả hai giúp prototype nhanh, nhưng lớp abstraction dày làm khó debug và khó kiểm soát prompt thật sự được gửi đi. Nhiều team sau giai đoạn prototype đã viết lại phần lõi bằng SDK gốc cộng vài trăm dòng code của mình. Pipeline RAG cơ bản không phức tạp đến mức cần một framework lớn.

## Tầng agent và MCP

Agent là LLM được gọi trong vòng lặp, tự chọn tool để gọi cho tới khi xong việc.

- **SDK agent của nhà cung cấp**: Claude Agent SDK, OpenAI Agents SDK.
- **LangGraph**: mô hình hóa agent thành graph trạng thái, hợp với luồng có nhiều bước rẽ nhánh và cần human-in-the-loop.
- **PydanticAI**: agent framework dựa trên type hint và Pydantic, gần với cách viết Python thông thường.

**MCP (Model Context Protocol)** là chuẩn để đưa tool và dữ liệu vào cho LLM. Thay vì viết integration riêng cho từng ứng dụng, bạn viết một MCP server, và mọi client hỗ trợ MCP (Claude, IDE, agent của bạn) đều dùng được. Python có SDK chính thức với API kiểu FastMCP:

```python
from mcp.server.fastmcp import FastMCP

mcp = FastMCP("orders")

@mcp.tool()
def get_order_status(order_id: str) -> dict:
    """Tra trạng thái đơn hàng theo mã."""
    return orders_repo.status(order_id)
```

Tool là code bình thường, nên mọi nguyên tắc backend vẫn áp dụng: phân quyền theo user thật chứ không theo agent, validate input, giới hạn những gì tool được phép làm. Agent có tool ghi dữ liệu thì phải tính tới chuyện nó bị prompt injection qua dữ liệu nó đọc.

## Tầng evaluation: không có eval thì không biết mình đang tốt hơn hay tệ hơn

Đổi prompt, đổi model, đổi cách chunking, và kết quả "có vẻ tốt hơn" qua vài câu hỏi thử tay. Đó là cách hầu hết team làm, và là lý do chất lượng đi xuống mà không ai nhận ra.

- Xây một **bộ câu hỏi chuẩn** từ câu hỏi thật của user, kèm đáp án hoặc tài liệu đúng. Vài trăm câu là đủ để bắt đầu.
- Đo riêng retrieval (tài liệu đúng có nằm trong top-k không) và generation (câu trả lời có đúng và bám vào tài liệu không).
- **Ragas**, **DeepEval**, **promptfoo**: framework eval, có sẵn các metric và dùng LLM làm giám khảo.
- Chạy eval trong CI mỗi khi đổi prompt hoặc model, như chạy test.

LLM làm giám khảo cũng sai, nên phải kiểm tra lại bằng tay một mẫu kết quả để biết giám khảo có đáng tin không.

## Tầng observability

Một request vào hệ thống AI có thể gồm: rewrite câu hỏi, embedding, search, rerank, gọi LLM, gọi tool, gọi LLM lần nữa. Khi user báo "trả lời sai", bạn cần xem lại toàn bộ chuỗi đó.

- **Langfuse** (open source, tự host được), **LangSmith**, **Arize Phoenix**: lưu trace từng bước, prompt, output, token, chi phí, latency.
- **OpenTelemetry** đã có semantic convention cho GenAI, nên có thể đưa trace LLM vào cùng hệ thống observability với phần backend còn lại.

Lưu ý: trace chứa nguyên văn prompt và dữ liệu user. Nếu là dữ liệu nhạy cảm thì phải tính chuyện che bớt và nơi lưu trữ ngay từ đầu.

## Tầng chạy model local và tự host

Khi dữ liệu không được ra khỏi hạ tầng, hoặc chi phí API quá lớn ở quy mô của bạn:

- **Ollama**, **llama.cpp**: chạy model trên laptop hoặc server nhỏ, dùng định dạng quantize GGUF. Hợp để thử nghiệm và dùng nội bộ ít người.
- **vLLM**, **SGLang**: serving cho throughput cao trên GPU, có continuous batching và API tương thích OpenAI. Đây là lựa chọn khi phục vụ nhiều user đồng thời.
- Fine-tune: **PEFT/LoRA**, **TRL**, **Unsloth**. Nhưng trước khi fine-tune, hãy chắc rằng RAG và prompt tốt đã không giải quyết được bài toán. Fine-tune dạy model cách trả lời, không phải cách nhớ dữ liệu luôn thay đổi.

Tự host không miễn phí: chi phí GPU chạy 24/7, người vận hành, cập nhật model. So sánh với chi phí API trên lượng traffic thật trước khi quyết định.

## Python ở đâu trong kiến trúc tổng thể

Không phải cả hệ thống phải viết bằng Python. Một cách chia phổ biến:

- **Python** cho phần cần hệ sinh thái AI: ingest, embedding, RAG, agent, eval, pipeline dữ liệu.
- **Ngôn ngữ backend chính của team** (Go, Java, Rails…) cho nghiệp vụ, thanh toán, phân quyền, gọi sang service AI qua HTTP/gRPC hoặc qua queue.

Cách chia này giữ được lợi thế hệ sinh thái của Python mà không phải viết lại toàn bộ hệ thống, và cô lập phần thay đổi nhanh nhất (prompt, model, framework AI) khỏi phần cần ổn định.
