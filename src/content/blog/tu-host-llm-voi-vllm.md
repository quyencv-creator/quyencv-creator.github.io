---
title: "Tự host LLM bằng vLLM: từ một chiếc GPU đến API chạy production"
description: "Thay vì gửi dữ liệu ra ngoài cho OpenAI hay Anthropic, nhiều team muốn tự chạy model mã nguồn mở trên GPU của mình. Bài viết đi qua 5 việc cần làm với vLLM - tính GPU, tải model, chạy server, dựng cổng bảo vệ phía trước, và theo dõi - bằng ngôn ngữ dễ hiểu, kèm những chỗ hay tính sai."
pubDate: 2026-12-17
tags: [ai, golang, backend, architecture]
draft: false
---

## Vì sao lại tự host

Một công ty có chatbot nội bộ trả lời nhân viên về chính sách, quy trình, hợp đồng. Dùng API của OpenAI hay Anthropic thì nhanh, nhưng có hai chuyện khiến team cân nhắc tự chạy model:

- **Dữ liệu không được rời khỏi công ty.** Hợp đồng, lương thưởng, thông tin khách hàng - pháp chế không muốn chúng đi qua máy chủ bên ngoài.
- **Chi phí khi dùng nhiều.** Gọi API trả tiền theo từng chữ. Lượng câu hỏi lớn và đều đặn thì thuê hẳn một máy GPU có thể rẻ hơn. Còn rẻ hơn thật hay không thì phải tính với số liệu của từng hệ thống - không có câu trả lời chung.

Tự host nghĩa là: tải một model mã nguồn mở (Qwen, Llama, DeepSeek...) về, chạy trên GPU của mình, và mở một API để ứng dụng gọi vào - giống hệt cách gọi OpenAI.

**vLLM** là phần mềm làm việc "chạy model và mở API" đó. Nó được dùng nhiều vì hai lý do: chạy nhanh khi nhiều người hỏi cùng lúc, và API của nó giống hệt API của OpenAI - ứng dụng đang gọi OpenAI chỉ cần đổi địa chỉ là chuyển sang được.

Dưới đây là 5 việc cần làm để đi từ con số 0 đến chạy thật.

## 1. Chọn GPU: tính xem model cần bao nhiêu bộ nhớ

Đây là bước quan trọng nhất, và cũng là chỗ hay tính sai nhất.

Model AI là một khối số khổng lồ. Model "8B" nghĩa là có 8 tỷ con số. Khi chạy, cả khối số này phải nằm trong **bộ nhớ của card đồ họa (VRAM)**, không phải RAM thường của máy.

### Phần 1: bộ nhớ cho bản thân model

Ở định dạng thông thường, mỗi con số chiếm 2 byte. Vậy:

> **Bộ nhớ cho model ≈ số tỷ tham số × 2 GB**

- Model 7–8B → khoảng 15–16 GB.
- Model 14B → khoảng 28 GB.
- Model 70B → khoảng 140 GB (phải ghép nhiều card).

### Phần 2: bộ nhớ cho "trí nhớ ngắn hạn" (KV cache)

Phần này hay bị quên. Khi model đang trả lời, nó phải nhớ toàn bộ đoạn hội thoại đang xử lý. Chỗ nhớ đó gọi là **KV cache**, cũng nằm trên VRAM.

KV cache không cố định. Nó phình ra theo:

- **Độ dài hội thoại.** Đưa cho model một tài liệu 30 trang thì tốn hơn nhiều so với một câu hỏi ngắn.
- **Số người hỏi cùng lúc.** Mỗi người một phần trí nhớ riêng.

Vì vậy cách nhẩm "cộng thêm 20%" chỉ đúng khi câu hỏi ngắn và ít người. Ví dụ hay được nhắc là model 8B trên card RTX 4090 (24 GB): model chiếm khoảng 16 GB, còn lại khoảng 6 GB cho KV cache. Chạy được, nhưng chỉ đủ cho vài người cùng lúc với hội thoại không quá dài. Đông người hơn hoặc tài liệu dài hơn là thiếu.

Một điều nữa cần biết: vLLM **chiếm trước** phần lớn VRAM ngay khi khởi động (mặc định 90%), rồi tự chia phần dư sau khi nạp model cho KV cache. Nhìn công cụ giám sát thấy GPU "đầy 90%" ngay lúc chưa có ai hỏi là bình thường, không phải lỗi.

### Thiếu bộ nhớ thì làm gì: nén model

Nếu card không đủ, có thể dùng bản model đã **nén (quantization)** - lưu mỗi con số bằng ít byte hơn:

- **FP8:** mỗi số 1 byte → giảm khoảng một nửa. Chất lượng gần như giữ nguyên. Cần card đời mới hỗ trợ (như L4, L40S, H100).
- **AWQ / GPTQ 4-bit:** mỗi số nửa byte → giảm khoảng 4 lần. Chất lượng giảm nhẹ, tuỳ model và tuỳ việc.

Nén model không chỉ để vừa card. Model nhỏ đi thì còn nhiều chỗ hơn cho KV cache, tức là phục vụ được nhiều người hơn cùng lúc.

"Chất lượng gần như giữ nguyên" là nhận định chung. Với tiếng Việt hay nghiệp vụ riêng, nên tự kiểm tra bằng bộ câu hỏi của chính mình trước khi tin.

### Thuê ở đâu

- **Cloud GPU giá rẻ** (RunPod, Vast.ai): thuê theo giờ, hợp để thử nghiệm.
- **Cloud lớn** (AWS, GCP, Azure): đắt hơn nhưng nằm cùng mạng với hệ thống đang chạy, có hợp đồng bảo mật - thường là lựa chọn cho production của doanh nghiệp.
- **Máy chủ tự mua:** hợp khi đã chắc chắn dùng lâu dài.

Các card hay gặp: RTX 4090 (24 GB, rẻ, hợp thử nghiệm), L4 (24 GB), L40S (48 GB), A100 / H100 (80 GB, cho model lớn hoặc nhiều người dùng).

## 2. Chọn và tải model

Model mã nguồn mở được tải từ **Hugging Face** - giống "GitHub cho model AI".

- Tạo tài khoản, tạo một **token** để tải.
- Một số model (như Llama) yêu cầu bấm đồng ý điều khoản trước khi được tải.

Chọn model theo việc cần làm, không theo bảng xếp hạng:

- **Qwen** (của Alibaba): thường được đánh giá tốt với tiếng Việt và việc tổng quát.
- **DeepSeek:** mạnh về suy luận và code.
- **Llama** (của Meta): phổ biến, nhiều tài liệu.

Mỗi dòng model có nhiều cỡ (7B, 14B, 32B...). Cách chọn thực tế: lấy 50–100 câu hỏi thật của hệ thống, chạy thử 2–3 model cỡ vừa GPU, so kết quả. Model nhỏ nhất mà trả lời đạt yêu cầu là model nên chọn - nhỏ hơn nghĩa là nhanh hơn và phục vụ được nhiều người hơn.

## 3. Chạy vLLM server

Máy chủ cần có sẵn: Linux, driver NVIDIA, Docker và NVIDIA Container Toolkit (để Docker dùng được GPU).

Cách gọn nhất là chạy bằng Docker Compose:

```yaml
services:
  vllm:
    image: vllm/vllm-openai:v0.x.y   # ghi rõ phiên bản, không dùng :latest
    ipc: host                        # vLLM cần bộ nhớ chia sẻ lớn
    ports:
      - "127.0.0.1:8000:8000"        # chỉ mở trong máy, không ra internet
    volumes:
      - ~/.cache/huggingface:/root/.cache/huggingface  # model tải một lần, lần sau dùng lại
    environment:
      - HF_TOKEN=${HF_TOKEN}
    command: >
      --model Qwen/Qwen2.5-7B-Instruct
      --max-model-len 8192
      --gpu-memory-utilization 0.90
      --api-key ${VLLM_API_KEY}
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]
```

Giải thích từng dòng đáng chú ý:

- **Ghi rõ phiên bản image.** Dùng `:latest` thì một ngày đẹp trời máy chủ khởi động lại, kéo về bản mới, và hành vi thay đổi mà không ai biết. `v0.x.y` ở trên là chỗ để điền phiên bản cụ thể mình đã thử.
- **`127.0.0.1:8000`** - chỉ mở cổng cho chính máy đó. Lý do ở bước 4.
- **Thư mục cache.** Model nặng hàng chục GB. Không giữ lại thì mỗi lần khởi động lại phải tải lại từ đầu.
- **`--max-model-len`** - độ dài hội thoại tối đa. Model có thể hỗ trợ tới 32 nghìn hay 128 nghìn token, nhưng đặt cao thì vLLM phải dành nhiều chỗ cho KV cache hơn, và có thể không khởi động được trên card nhỏ. Đặt vừa đủ cho nhu cầu thật.
- **`--gpu-memory-utilization`** - phần trăm VRAM vLLM được dùng. Để lại chút dư cho an toàn.
- **`--api-key`** - vLLM có sẵn kiểu khoá đơn giản này. Đủ để chặn người gọi bừa, nhưng chỉ là một khoá chung, chưa phải hệ thống phân quyền.

Khởi động xong, gọi thử giống hệt cách gọi OpenAI:

```bash
curl http://127.0.0.1:8000/v1/chat/completions \
  -H "Authorization: Bearer $VLLM_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "Qwen/Qwen2.5-7B-Instruct",
       "messages": [{"role": "user", "content": "Chính sách nghỉ phép năm là gì?"}]}'
```

Cũng có thể cài thẳng bằng `pip install vllm` rồi chạy `vllm serve <tên model>`. Cách này nhanh để thử, nhưng lên production thì Docker dễ quản lý phiên bản và dễ dựng lại hơn.

## 4. Dựng cổng bảo vệ phía trước (AI gateway)

**Không mở thẳng vLLM ra ngoài.** vLLM giỏi một việc là chạy model. Nó không được thiết kế để làm những việc như phân biệt ai được gọi, ai gọi bao nhiêu, hay câu hỏi nào không được phép.

Vì vậy đặt một lớp ở giữa, gọi là **gateway**:

```
Ứng dụng / nhân viên
        │
        ▼
   AI gateway (Go, Python, hoặc dùng sẵn LiteLLM / Kong)
   - Ai đang gọi? Có quyền không?
   - Gọi nhiều quá chưa?
   - Câu hỏi có chứa dữ liệu nhạy cảm không?
   - Câu này đã có ai hỏi chưa?
        │
        ▼
   vLLM (chỉ nhận yêu cầu từ gateway)
        │
        ▼
       GPU
```

Bốn việc chính của gateway:

- **Xác thực và phân quyền.** Mỗi ứng dụng, mỗi phòng ban một khoá riêng. Khoá lộ thì thu hồi một khoá, không ảnh hưởng người khác. Biết được ai đang dùng bao nhiêu.
- **Giới hạn lượng gọi.** Một script viết lỗi gửi liên tục có thể chiếm hết GPU, mọi người khác phải chờ. Giới hạn theo từng khoá: bao nhiêu yêu cầu mỗi phút, bao nhiêu yêu cầu cùng lúc.
- **Kiểm duyệt (guardrails).** Lọc câu hỏi có nội dung độc hại, hoặc che bớt dữ liệu nhạy cảm (số tài khoản, số CMND) trước khi đưa vào model.
- **Cache.** Câu hỏi lặp lại y hệt ("chính sách nghỉ phép là gì") thì trả lời từ Redis, không tốn GPU. Chỉ nên cache với câu hỏi không phụ thuộc người hỏi - câu trả lời có thông tin riêng của ai thì không cache chung.

Nếu viết bằng Go, phần chuyển tiếp yêu cầu sang vLLM rất ngắn, vì thư viện chuẩn đã có sẵn reverse proxy. Phần lớn công sức nằm ở các bước kiểm tra phía trước:

```go
vllm, _ := url.Parse("http://127.0.0.1:8000")
proxy := httputil.NewSingleHostReverseProxy(vllm)

http.Handle("/v1/", chain(proxy,
    requireAPIKey,     // ai đang gọi
    rateLimitPerKey,   // gọi nhiều quá chưa
    redactSensitive,   // che dữ liệu nhạy cảm
))
```

Mỗi hàm trong `chain` là một lớp kiểm tra; không qua được lớp nào thì trả lỗi luôn, yêu cầu không bao giờ chạm tới GPU.

Khi GPU quá tải hoặc model chết, gateway cũng là nơi đặt các cơ chế thử lại, đổi đường và tạm ngắt - mình viết riêng trong bài [retry, fallback, circuit breaker khi gọi model](/blog/retry-fallback-circuit-breaker-goi-llm/). Phần kiểm duyệt nội dung thì có trong bài [guardrail cho agent](/blog/guardrail-cho-agent-xu-ly-su-co/).

## 5. Theo dõi và tinh chỉnh

Chạy được rồi thì phải biết nó đang chạy thế nào. vLLM có sẵn một địa chỉ `/metrics` theo chuẩn Prometheus - nối vào Prometheus và Grafana là có biểu đồ.

Ba chỉ số nên nhìn đầu tiên:

- **Mức dùng KV cache.** Gần 100% nghĩa là "trí nhớ ngắn hạn" đã đầy, người hỏi mới phải xếp hàng chờ. Đây thường là dấu hiệu đầu tiên của quá tải. Tên chỉ số khác nhau giữa các phiên bản vLLM (từng tên `gpu_cache_usage_perc`), nên xem trực tiếp trang `/metrics` của phiên bản mình dùng.
- **Thời gian ra chữ đầu tiên (TTFT).** Người dùng bấm gửi, bao lâu thì thấy chữ đầu tiên hiện ra. Đây là thứ người dùng cảm nhận rõ nhất.
- **Độ trễ ở nhóm chậm nhất (p95, p99).** Trung bình 2 giây nghe ổn, nhưng nếu 1% người phải chờ 40 giây thì đó mới là thứ bị phàn nàn.

Thêm số yêu cầu đang chờ trong hàng đợi: con số này tăng đều là lúc cần thêm GPU.

### Thử tải trước khi mở cho mọi người

Trước khi cho cả công ty dùng, giả lập nhiều người hỏi cùng lúc bằng `k6` hoặc `Locust`. Điểm quan trọng: dùng **câu hỏi giống thật** - cả câu ngắn lẫn câu kèm tài liệu dài. Thử toàn câu "xin chào" thì số liệu đẹp nhưng vô nghĩa, vì câu ngắn gần như không tốn KV cache.

Từ kết quả đó, tinh chỉnh:

- `--max-model-len` - giảm nếu thực tế không ai gửi tài liệu dài đến thế, để có thêm chỗ phục vụ nhiều người.
- `--gpu-memory-utilization` - tăng nếu còn dư, giảm nếu thỉnh thoảng bị lỗi hết bộ nhớ.
- Đổi sang bản model nén, hoặc thêm GPU, nếu chỉnh tham số vẫn không đủ.

Chuyện tăng số máy khi lượng người dùng tăng đột biến có nhiều điểm giống với scale API thường, mình viết trong bài [scale API và worker khi traffic tăng đột biến](/blog/scale-api-worker-go-traffic-tang-dot-bien/). Khác biệt lớn nhất với LLM: máy GPU mới cần vài phút để tải model, nên phải tăng máy sớm hơn, không đợi đến lúc đã nghẽn.

## Những chỗ hay tính sai

- **Chỉ tính bộ nhớ cho model, quên KV cache.** Model vừa card không có nghĩa là phục vụ được nhiều người.
- **Mở thẳng cổng vLLM ra internet.** Chỉ cần một người tìm thấy là GPU của mình thành GPU miễn phí cho cả thế giới.
- **Dùng image `:latest`.** Hệ thống đổi hành vi mà không ai chủ động cập nhật.
- **Thử tải bằng câu hỏi quá ngắn.** Số liệu đẹp, lên thật thì nghẽn.
- **Tin "chất lượng gần như không đổi" khi nén model mà không tự kiểm tra** bằng câu hỏi thật, nhất là với tiếng Việt.

Tự host không khó ở bước chạy được model - bước đó chỉ mất một câu lệnh. Cái khó nằm ở phần còn lại: tính đúng bộ nhớ, đặt đúng lớp bảo vệ, và biết lúc nào hệ thống sắp quá tải trước khi người dùng biết.
