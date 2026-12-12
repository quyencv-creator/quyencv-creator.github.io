---
title: "Feature flag trong production: 7 tình huống thật khiến deploy không có công tắc trở thành tai nạn"
description: "Các tình huống production cụ thể khi deploy tính năng mới: lỗi thanh toán, migration dữ liệu, traffic tăng, rollout theo tenant và cách feature flag giảm phạm vi sự cố."
pubDate: 2026-12-12
tags: [backend, deployment, feature-flags, production]
---

Feature flag là một cấu hình cho phép bật hoặc tắt hành vi của hệ thống mà không cần deploy code mới.

Ví dụ:

```go
if flags.Enabled(ctx, "new_checkout", user.ID) {
	return h.newCheckout(ctx, user, cart)
}
return h.oldCheckout(ctx, user, cart)
```

Tuy nhiên, feature flag không chỉ để làm A/B test. Giá trị lớn nhất của nó là **tách thời điểm deploy code khỏi thời điểm phát hành tính năng**.

Nếu deploy code đã lên production nhưng tính năng chưa bật, team có thời gian kiểm tra, rollout từng nhóm và tắt ngay khi phát hiện lỗi. Không có feature flag, một lỗi nhỏ sau deploy có thể biến thành sự cố ảnh hưởng toàn bộ người dùng.

Các tình huống dưới đây là những bối cảnh production cụ thể: có đúng thay đổi gì, xảy ra khi nào, tác động ra sao và feature flag giúp xử lý thế nào.

## 1. Thanh toán mới trả sai số tiền cho 1 trong 20 ngân hàng

Một sàn thương mại điện tử deploy phương thức thanh toán mới. Code mới thay thế luồng cũ cho tất cả đơn hàng:

```text
10:00  deploy checkout-v2
10:05  200 đơn hàng đầu tiên thành công
10:12  phát hiện ngân hàng A trả về amount theo đơn vị xu
10:13  3.000 đơn hàng đã qua checkout-v2
10:18  127 đơn hàng bị trừ sai số tiền
```

Đội vận hành phát hiện sai lệch nhưng không thể chỉ tắt ngân hàng A. Toàn bộ luồng checkout-v2 đã được deploy cho mọi khách hàng. Để khắc phục, team phải:

1. Rollback bản deploy.
2. Chờ build và deploy lại bản cũ.
3. Kiểm tra lại các đơn đã xử lý sai.
4. Hoàn tiền hoặc điều chỉnh giao dịch thủ công.

Nếu có feature flag:

```go
func (s *CheckoutService) Pay(ctx context.Context, req PayRequest) error {
	if s.flags.Enabled(ctx, "checkout_v2", req.UserID) {
		return s.payWithV2(ctx, req)
	}
	return s.payWithV1(ctx, req)
}
```

Team có thể:

- Bật `checkout_v2` cho 1% người dùng.
- Theo dõi tỷ lệ lỗi và sai lệch số tiền.
- Khi phát hiện ngân hàng A, tắt flag trong vài giây.
- Giữ lại 99% traffic trên luồng cũ.
- Chỉ bật lại sau khi sửa và test với ngân hàng A.

Không cần rollback, không cần rebuild và không cần làm gián đoạn các thay đổi khác trong bản deploy.

## 2. Migration dữ liệu chưa xong nhưng API mới đã nhận traffic

Một hệ thống CRM thêm field `customer_tier` để phân loại khách hàng. Deployment gồm hai phần:

- Worker migration điền `customer_tier` cho 8 triệu khách hàng.
- API mới bắt đầu đọc field này để tính giá và ưu đãi.

Lịch deploy:

```text
09:00  deploy API mới
09:02  migration bắt đầu
09:20  migration mới xử lý 1,2 triệu / 8 triệu khách hàng
09:21  API mới gặp 6,8 triệu khách hàng chưa có customer_tier
09:23  18% request trả về 500
09:30  42.000 khách hàng không xem được giá
```

API mới không thể đọc dữ liệu chưa được migration. Nếu không có feature flag, team phải rollback API và chờ migration hoàn tất.

Với feature flag:

```go
func (s *PricingService) GetPrice(ctx context.Context, customerID string) (int64, error) {
	if s.flags.Enabled(ctx, "customer_tier_pricing", customerID) {
		return s.getTierPrice(ctx, customerID)
	}
	return s.getLegacyPrice(ctx, customerID)
}
```

Team có thể giữ API mới trên production nhưng tắt `customer_tier_pricing`, dùng luồng cũ cho mọi khách hàng. Khi migration hoàn tất:

1. Bật cho 1% khách hàng.
2. Kiểm tra 100 giao dịch mẫu có `customer_tier`.
3. Bật cho 10%, 50%, 100%.
4. Giữ flag thêm một khoảng thời gian để rollback nhanh nếu phát hiện sai.

Feature flag không thay migration. Nó tạo một cửa thoát an toàn khi hai phần của một thay đổi chưa sẵn sàng cùng lúc.

## 3. Tính năng export làm database bị nghẽn

Một ứng dụng quản lý kho phát hành tính năng export báo cáo. Khi người dùng bấm **Xuất báo cáo**, API chạy truy vấn:

```sql
SELECT *
FROM inventory_movements
WHERE warehouse_id = $1
  AND created_at >= $2
  AND created_at <= $3;
```

Truy vấn đọc khoảng 20 triệu dòng, không có giới hạn thời gian và không chạy trong job nền.

Trong giờ cao điểm:

```text
14:00  120 người dùng bấm export
14:02  120 truy vấn chạy song song
14:03  DB connection pool đạt 100/100
14:04  API tạo đơn và cập nhật tồn kho bắt đầu timeout
14:06  35% request đặt hàng lỗi
14:08  database CPU đạt 96%
```

Feature flag không làm truy vấn nhanh hơn, nhưng cho phép tắt tính năng ngay khi phát hiện tác động:

```go
func (h *ExportHandler) Export(w http.ResponseWriter, r *http.Request) {
	if !h.flags.Enabled(r.Context(), "inventory_export", currentUser(r).ID) {
		http.Error(w, "Tính năng đang bảo trì", http.StatusServiceUnavailable)
		return
	}

	h.enqueueExport(r.Context(), currentUser(r).ID)
}
```

Thay vì để 120 truy vấn trực tiếp trên API, version an toàn sẽ:

- Chỉ cho phép một số tài khoản dùng tính năng.
- Đẩy export sang worker.
- Giới hạn tối đa 5 export cùng lúc.
- Tắt flag khi database vượt ngưỡng CPU hoặc connection pool.

Khi sự cố xảy ra, việc tắt flag trong vài giây giúp DB giảm tải. Rollback toàn bộ ứng dụng sẽ chậm hơn và có thể làm gián đoạn các tính năng không liên quan.

## 4. Chatbot mới trả lời sai tài liệu nội bộ

Một công ty deploy chatbot hỗ trợ nhân viên. Phiên bản mới đổi từ tìm kiếm theo từ khóa sang RAG:

```text
08:30  deploy chatbot-v2
08:45  50 nhân viên bắt đầu dùng
09:10  8 câu hỏi về chính sách nghỉ phép trả lời sai
09:20  3 nhân viên nhận thông tin lương không thuộc phòng ban
09:25  team phát hiện retriever lấy tài liệu của hai phòng ban
```

Lỗi không làm hệ thống sập, nhưng có thể phát tán thông tin sai hoặc nhạy cảm. Nếu chatbot-v2 được bật cho toàn công ty, team phải đóng toàn bộ chatbot hoặc rollback ngay.

Với feature flag theo nhóm:

```go
type User struct {
	ID       string
	Team     string
	IsTester bool
}

func (s *ChatService) Answer(ctx context.Context, user User, question string) (string, error) {
	if s.flags.Enabled(ctx, "chatbot_rag_v2", user.ID) {
		return s.answerWithRAG(ctx, user.Team, question)
	}
	return s.answerWithKeywordSearch(ctx, user.Team, question)
}
```

Team có thể:

- Chỉ bật cho 20 nhân viên của bộ phận IT.
- Kiểm tra câu trả lời theo từng phòng ban.
- Tắt ngay khi phát hiện truy cập tài liệu sai quyền.
- Mở rộng tới 10%, 50%, 100% sau khi có audit log và test phân quyền.

Đây là trường hợp feature flag không chỉ bảo vệ availability. Nó còn bảo vệ **độ chính xác và quyền truy cập dữ liệu**.

## 5. Tính năng mới làm API mobile tăng từ 120 ms lên 2,4 giây

Một app giao đồ ăn deploy màn hình khuyến mãi mới. API `/home` trước đây trả dữ liệu từ Redis trong khoảng 120 ms. Phiên bản mới gọi thêm ba dịch vụ:

```text
GET /home
├── lấy banner                    40 ms
├── lấy voucher của user         300 ms
├── tính recommendation          800 ms
└── lấy trạng thái đơn hàng       900 ms
```

Do các call được thực hiện tuần tự, API tổng cộng mất khoảng 2,4 giây.

Metric sau deploy:

| Chỉ số | Trước deploy | Sau deploy |
|---|---:|---:|
| p50 latency | 120 ms | 2.400 ms |
| p95 latency | 260 ms | 5.100 ms |
| Tỷ lệ timeout | 0,3% | 8,7% |
| Crash app | 0,1% | 1,6% |

Nếu không có feature flag, team phải rollback để trả lại màn hình cũ. Với feature flag:

```go
func (h *HomeHandler) Get(w http.ResponseWriter, r *http.Request) {
	if h.flags.Enabled(r.Context(), "home_recommendation_v2", currentUser(r).ID) {
		h.renderV2(w, r)
		return
	}
	h.renderV1(w, r)
}
```

Team có thể rollout theo tỷ lệ:

```text
10:00  bật 1%   -> p95 2,7 giây
10:10  bật 5%   -> p95 3,2 giây
10:15  phát hiện timeout tăng
10:16  hạ xuống 0%
10:18  p95 trở lại 280 ms
```

Nếu tính năng được bật trực tiếp cho 100%, 8,7% request timeout trong một khoảng thời gian dài có thể làm người dùng bỏ app. Rollout từng bước giúp phát hiện trước khi ảnh hưởng toàn bộ.

## 6. Partner mới được bật cho tất cả khách hàng nhưng API partner sập

Một hệ thống thanh toán thêm đối tác mới. Sau deploy, API gọi partner mới cho mọi giao dịch:

```text
11:00  deploy provider-new
11:05  partner mới trả 200
11:20  partner mới bắt đầu timeout
11:22  60% request thanh toán timeout
11:25  1.800 giao dịch chưa hoàn tất
11:27  customer care nhận 240 cuộc gọi
```

Khách hàng không thể thanh toán dù các đối tác cũ vẫn hoạt động bình thường.

Feature flag theo provider cho phép chuyển traffic:

```go
func (s *PaymentService) Charge(ctx context.Context, req ChargeRequest) error {
	if s.flags.Enabled(ctx, "payment_provider_new", req.UserID) {
		err := s.newProvider.Charge(ctx, req)
		if err == nil {
			return nil
		}
		s.logger.Error("new provider failed", "error", err)
	}

	return s.legacyProvider.Charge(ctx, req)
}
```

Khi partner mới timeout:

- Tắt `payment_provider_new`.
- Traffic quay lại provider cũ.
- Không cần rollback service thanh toán.
- Tiếp tục xử lý các giao dịch chưa hoàn tất bằng retry hoặc reconciliation.

Nếu hệ thống có circuit breaker, việc này càng chắc chắn: sau một ngưỡng lỗi, tự động chuyển sang provider cũ. Feature flag vẫn cần để team có thể bật lại khi partner phục hồi.

## 7. Một tenant doanh nghiệp không tương thích với giao diện mới

Một phần mềm SaaS deploy giao diện báo cáo mới. Giao diện này hoạt động tốt với 95% tenant, nhưng một khách hàng doanh nghiệp có 150 người dùng và cấu trúc dữ liệu đặc biệt:

```text
Tenant ACME:
- 12.000 report templates
- 380 custom fields
- 9 role permission levels
- dữ liệu từ 2019
```

Sau rollout:

- 23 người dùng không mở được report.
- 7 người dùng thấy sai quyền xem dữ liệu.
- 4 dashboard không tải được do field custom có tên trùng.

Nếu không có feature flag theo tenant, team phải:

- Rollback giao diện cho tất cả khách hàng.
- Chờ sửa riêng cho ACME.
- Trì hoãn tính năng cho 1.200 tenant khác đã hoạt động tốt.

Với flag theo tenant:

```go
if flags.Enabled(ctx, "report_v2", tenant.ID) {
	return renderReportV2(ctx, tenant, report)
}
return renderReportV1(ctx, tenant, report)
```

Team có thể:

- Tắt `report_v2` chỉ cho tenant ACME.
- Giữ giao diện mới cho các tenant còn lại.
- Chạy migration hoặc sửa compatibility cho ACME.
- Bật lại flag cho ACME khi đã pass test.

Không cần một deployment riêng cho một khách hàng và không làm gián đoạn toàn bộ khách hàng khác.

## Feature flag chỉ có giá trị nếu được quản lý

Feature flag không phải là một `if` thêm vào code rồi để đó mãi. Một flag thiếu owner và ngày xoá sẽ trở thành logic ngầm khó hiểu.

Mỗi flag nên có:

| Thông tin | Ví dụ |
|---|---|
| Owner | Team Checkout |
| Mục đích | Rollout checkout-v2 |
| Kiểu | Release flag |
| Target | 1%, 10%, 50%, 100% |
| Default | Luồng cũ |
| Ngày xoá | 30 ngày sau rollout |
| Audit log | Ai bật, ai tắt, lúc nào |
| Rollback plan | Tắt flag và kiểm tra metric |

Một flag release thường không nên tồn tại mãi:

```text
T+0   deploy code
T+1   bật 1%
T+2   bật 10%
T+3   bật 50%
T+7   bật 100%
T+30  xoá flag, giữ lại luồng mới
```

Nếu flag vẫn còn sau vài tháng, hệ thống có thể phát sinh:

- Hai luồng xử lý cùng một nghiệp vụ.
- Test phải chạy cho cả hai nhánh.
- Người mới không biết nhánh nào là nguồn sự thật.
- Dữ liệu được ghi theo hai định dạng khác nhau.
- Rollback không còn an toàn vì dữ liệu mới đã tồn tại.

## Khi nào feature flag là bắt buộc?

Feature flag nên có trong các thay đổi:

- Ảnh hưởng thanh toán hoặc dữ liệu tài chính.
- Thay đổi API hoặc schema dùng bởi nhiều service.
- Rollout tính năng theo tenant hoặc nhóm người dùng.
- Tích hợp đối tác bên thứ ba.
- Thay đổi latency, throughput hoặc cách dùng tài nguyên.
- Tính năng AI, recommendation hoặc quyết định tự động.
- Migration dữ liệu lớn chạy cùng lúc với code mới.

Không cần dùng flag cho mọi thay đổi nhỏ, nhưng với một thay đổi có thể gây mất tiền, mất dữ liệu hoặc gián đoạn người dùng, feature flag là một phần của thiết kế deploy.

## Kết luận

Không có feature flag, một deploy thường chỉ có hai trạng thái: **chưa deploy** hoặc **đã deploy cho toàn bộ**.

Có feature flag, team có thêm các trạng thái:

```text
deploy code
→ bật cho 1%
→ quan sát
→ bật 10%
→ quan sát
→ bật 50%
→ quan sát
→ bật 100%
```

Khi có lỗi, team không cần rollback toàn bộ hệ thống. Chỉ cần đưa traffic về luồng an toàn, xác định nguyên nhân và mở lại khi đã sửa.

Feature flag không loại bỏ lỗi. Nó làm lỗi **ảnh hưởng nhỏ hơn, phát hiện sớm hơn và khôi phục nhanh hơn**.
