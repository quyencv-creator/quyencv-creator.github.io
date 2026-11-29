---
title: "Nuốt lỗi trong im lặng: khi hệ thống lỗi mà không ai biết"
description: Một đoạn rescue trả về phí ship bằng 0 có thể làm mất tiền hàng tuần mà không ai phát hiện. Bài viết phân tích vì sao nuốt lỗi nguy hiểm hơn để lỗi nổ ra, và cách xử lý đúng áp dụng cho mọi ngôn ngữ - bắt đúng lỗi, fallback có chủ đích, gắn cờ dữ liệu, báo lỗi và alert.
pubDate: 2026-11-29
tags: [backend, architecture]
draft: false
---

Đoạn code này trông vô hại, thậm chí có vẻ cẩn thận:

```ruby
def shipping_fee(order)
  ShippingClient.quote(order)
rescue StandardError => e
  Rails.logger.error(e.message)
  0 # phí ship bằng 0 khi có lỗi?
end
```

Ví dụ viết bằng Ruby, nhưng cùng một kiểu code xuất hiện ở mọi ngôn ngữ: `except Exception: return 0` trong Python, `if err != nil { return 0 }` trong Go, `catch (e) { return 0 }` trong JavaScript. Vấn đề và cách xử lý dưới đây áp dụng như nhau.

Người viết nghĩ: API vận chuyển mà lỗi thì đừng để checkout chết, cứ cho đi tiếp. Nghe hợp lý. Nhưng thử xem chuyện gì xảy ra khi API đối tác đổi format response, hết hạn API key, hoặc bị timeout suốt một buổi tối flash sale:

- Mọi đơn hàng đều được **miễn phí ship**.
- User không thấy lỗi gì, còn thấy vui.
- Error tracking không có gì, vì exception đã bị bắt.
- Dashboard tỷ lệ lỗi vẫn xanh, vì request trả về 200.
- Log có một dòng `execution expired` lẫn giữa hàng triệu dòng log khác.

Người phát hiện ra thường là kế toán, khi đối soát cuối tháng thấy công ty trả cho đơn vị vận chuyển nhiều hơn số tiền ship thu từ khách. Lúc đó đã mất vài tuần doanh thu, và rất khó biết chính xác đơn nào bị ảnh hưởng.

## Vì sao nuốt lỗi tệ hơn để lỗi nổ ra

Lỗi nổ ra thì **ồn ào nhưng trung thực**: user thấy trang lỗi, Sentry báo, on-call được gọi dậy, sửa trong một giờ. Thiệt hại nhìn thấy được và có giới hạn.

Lỗi bị nuốt thì **yên lặng và tích lũy**: hệ thống tiếp tục chạy với dữ liệu sai, và dữ liệu sai đó lan sang những chỗ khác: hóa đơn, báo cáo doanh thu, hoa hồng đối tác, dữ liệu train model. Càng phát hiện muộn, càng khó sửa.

Đoạn code trên có bốn vấn đề riêng biệt:

1. **`rescue StandardError` bắt quá rộng.** Nó bắt cả lỗi mạng (đáng bắt), lẫn `NoMethodError` do chính code của mình sai, `KeyError` do đối tác đổi format. Lỗi do bug của mình mà bị nuốt thì không bao giờ được sửa.
2. **`0` là một giá trị hợp lệ.** Không ai phân biệt được "phí ship bằng 0 vì có khuyến mãi" với "phí ship bằng 0 vì API lỗi". Giá trị fallback trông y hệt dữ liệu thật.
3. **Chỉ log `e.message`.** Không có backtrace, không có order_id, không có class của lỗi. Dòng log này gần như vô dụng khi debug.
4. **Không ai được báo.** Log không phải là cơ chế cảnh báo. Không ai đọc log cho tới khi đã biết có chuyện.

## Câu hỏi đầu tiên: có nên fallback không

Trước khi viết `rescue`, hãy hỏi người làm sản phẩm (không phải tự quyết trong code): **khi không lấy được phí ship, business muốn gì?**

Thường có ba câu trả lời, và mỗi câu dẫn tới một cách code khác nhau.

### Cách 1: Không cho đặt hàng, báo user thử lại

Đây là lựa chọn mặc định an toàn nhất khi giá trị liên quan tới tiền. Mất một đơn hàng còn hơn bán lỗ hàng nghìn đơn.

```ruby
class ShippingUnavailable < StandardError; end

def shipping_fee(order)
  ShippingClient.quote(order)
rescue ShippingClient::TimeoutError, ShippingClient::ConnectionError => e
  raise ShippingUnavailable, "Không lấy được phí ship cho order #{order.id}: #{e.class}"
end
```

Controller bắt `ShippingUnavailable` và hiện thông báo cho user (chi tiết ở phần ngay dưới). Mọi lỗi khác (bug, format sai) **không bắt**, để nó nổ ra và vào Sentry như bình thường.

Điểm quan trọng: chỉ bắt **những lỗi mình biết cách xử lý**. Lỗi mạng là chuyện có thể xảy ra và có kịch bản xử lý. `NoMethodError` là bug, không có kịch bản nào ngoài việc sửa code.

#### Raise lỗi rồi thì user thấy gì?

Phản đối hay gặp nhất với cách 1: "cứ raise thì user vào màn hình lỗi 500, trải nghiệm rất tệ". Đúng, nếu để lỗi rơi thẳng ra ngoài. Nhưng raise ở tầng nghiệp vụ không có nghĩa là để user thấy stack trace. Lỗi được **bắt ở một chỗ duy nhất, ở biên của hệ thống** (controller, middleware), và tại đó mới quyết định hiển thị gì.

Nguyên tắc là tầng nghiệp vụ **chỉ báo chuyện gì đã xảy ra**, còn tầng giao diện **quyết định nói gì với user**. Hàm `shipping_fee` không cần biết nó đang được gọi từ trang web, API mobile hay background job.

Trước hết, chia lỗi thành hai nhóm:

- **Lỗi đã dự đoán** (`ShippingUnavailable`, hết hàng, hết hạn voucher): có kịch bản rõ ràng, user làm được gì đó, ví dụ thử lại, chọn đơn vị vận chuyển khác, sửa thông tin.
- **Lỗi không dự đoán** (bug, `NoMethodError`, lỗi format): user không làm được gì, việc của mình là báo lỗi và hiển thị một trang lỗi tử tế.

Trong Rails, `rescue_from` ở `ApplicationController` gom việc này về một chỗ:

```ruby
# Lỗi nghiệp vụ có thể hiển thị cho user
class UserFacingError < StandardError
  def user_message = "Đã có lỗi xảy ra, vui lòng thử lại."
  def retryable? = false
end

class ShippingUnavailable < UserFacingError
  def user_message = "Chưa tính được phí vận chuyển. Vui lòng thử lại sau ít phút."
  def retryable? = true
end

class ApplicationController < ActionController::Base
  rescue_from UserFacingError, with: :handle_user_facing_error

  private

  def handle_user_facing_error(error)
    Rails.error.report(error, handled: true)

    respond_to do |format|
      format.html do
        flash.now[:alert] = error.user_message
        render_current_form status: :service_unavailable
      end
      format.json do
        response.set_header("Retry-After", "30") if error.retryable?
        render status: :service_unavailable, json: {
          error: { code: error.class.name.demodulize.underscore,
                   message: error.user_message,
                   retryable: error.retryable?,
                   request_id: request.request_id }
        }
      end
    end
  end
end
```

Vài điểm quyết định trải nghiệm của user:

- **Giữ lại những gì user đã nhập.** Trang checkout phải render lại form với địa chỉ, giỏ hàng, phương thức thanh toán còn nguyên, kèm thông báo ngay trên form. Đẩy user ra trang lỗi rồi bắt nhập lại từ đầu mới là thứ làm họ bỏ đi, chứ không phải bản thân lỗi.
- **Nói điều user làm được**, không phải điều hệ thống bị: "Chưa tính được phí vận chuyển, vui lòng thử lại sau ít phút" thay vì "ShippingClient::TimeoutError".
- **Status code đúng**: `503` kèm `Retry-After` cho lỗi tạm thời, để app mobile và frontend biết nên tự thử lại. Đừng trả `200` kèm `success: false`, vì monitoring sẽ coi đó là request thành công, quay lại đúng vấn đề nuốt lỗi.
- **Format lỗi thống nhất cho API**: mọi lỗi đều có `code` (để frontend xử lý theo logic), `message` (để hiển thị), `retryable` và `request_id`. Frontend chỉ cần viết một chỗ xử lý lỗi chung: hiện toast, hiện nút "Thử lại" nếu `retryable`.

Với lỗi không dự đoán, Rails đã tự render trang `500` trên production. Việc cần làm là thay trang mặc định bằng một trang tử tế (có link về trang chủ, có hotline hỗ trợ), hiển thị `request_id` để user gửi cho bộ phận hỗ trợ, và đảm bảo lỗi đó vào error tracking. Không bao giờ hiển thị stack trace hay message gốc của exception cho user: vừa vô nghĩa với họ, vừa có thể làm lộ thông tin nội bộ.

`request_id` là cầu nối giữa user và developer: user báo "mã lỗi abc123", developer tìm đúng request đó trong log và trace, không cần hỏi lại "anh làm gì lúc đó".

Ngôn ngữ khác có cơ chế tương đương: `exception_handler` trong FastAPI, error-handling middleware trong Express, middleware bọc handler trong Go (map error về HTTP response bằng `errors.As`). Tên khác nhau nhưng ý tưởng là một: **raise ở trong, bắt ở biên, và chỉ bắt ở một chỗ**.

### Cách 2: Fallback về một giá trị an toàn, có chủ đích

Nếu business chấp nhận cho đặt hàng, fallback phải là **giá trị an toàn cho công ty**, không phải 0. Ví dụ phí ship cố định theo vùng, hoặc mức phí cao nhất của bảng giá, hoặc quote gần nhất đã được cache cho tuyến đó.

```ruby
Quote = Data.define(:amount, :source)

def shipping_fee(order)
  amount = ShippingClient.quote(order)
  Rails.cache.write(cache_key(order), amount, expires_in: 1.day)
  Quote.new(amount:, source: :live)
rescue ShippingClient::TimeoutError, ShippingClient::ConnectionError => e
  Rails.error.report(e, handled: true, context: { order_id: order.id })
  StatsD.increment("shipping.quote.fallback")

  cached = Rails.cache.read(cache_key(order))
  return Quote.new(amount: cached, source: :cached) if cached

  Quote.new(amount: flat_rate_for(order.region), source: :flat_rate)
end
```

Khác biệt so với đoạn code ban đầu:

- **Trả về cả nguồn gốc của giá trị** (`:live`, `:cached`, `:flat_rate`), không chỉ một con số. Code gọi hàm biết rõ đây là giá trị thật hay giá trị thay thế.
- **Lỗi vẫn được báo** lên error tracking (ở đây dùng `Rails.error.report`; ngôn ngữ khác thì gọi SDK của Sentry hay tool tương đương), có context để biết order nào bị ảnh hưởng. `handled: true` để phân biệt với lỗi chưa bắt.
- **Có metric** để vẽ biểu đồ và đặt alert.

### Cách 3: Cho đặt hàng, tính phí sau

Một số business cho phép tạo đơn trước và cập nhật phí sau, kèm thông báo cho user. Khi đó đơn hàng phải được gắn trạng thái rõ ràng:

```ruby
order.update!(shipping_fee: nil, shipping_fee_status: :pending)
RecalculateShippingFeeJob.set(wait: 5.minutes).perform_later(order.id)
```

`nil` kèm trạng thái `pending` trung thực hơn nhiều so với `0`. Mọi chỗ khác đọc dữ liệu (hóa đơn, báo cáo) buộc phải xử lý trường hợp "chưa có phí", thay vì vô tình coi nó là miễn phí.

## Lưu dấu vết vào dữ liệu, không chỉ vào log

Dù chọn cách 2 hay 3, hãy **lưu nguồn gốc của giá trị vào database** cùng với đơn hàng:

```ruby
order.update!(
  shipping_fee: quote.amount,
  shipping_fee_source: quote.source   # live / cached / flat_rate
)
```

Khi có sự cố, câu hỏi đầu tiên luôn là "bao nhiêu đơn bị ảnh hưởng, là những đơn nào". Có cột này thì trả lời bằng một câu SQL:

```sql
SELECT count(*), sum(shipping_fee)
FROM orders
WHERE shipping_fee_source <> 'live'
  AND created_at >= '2026-11-28';
```

Không có cột này thì phải đi lục log, nếu log còn giữ.

## Alert theo tỷ lệ, không theo từng lỗi

Fallback thỉnh thoảng xảy ra là bình thường: mạng chập chờn một giây, đối tác restart. Gọi on-call dậy vì một lần timeout là quá ồn, và người ta sẽ sớm tắt alert đó đi.

Cái cần alert là **tỷ lệ**: ví dụ hơn 5% số lần tính phí ship trong 10 phút dùng fallback. Đó là dấu hiệu đối tác đang có sự cố thật, hoặc vừa có thay đổi làm vỡ integration, và cần người xử lý ngay chứ không phải đợi cuối tháng.

## Timeout và circuit breaker

Một lý do phổ biến khiến người ta viết `rescue` rộng là API đối tác chậm làm treo checkout. Nhưng cách sửa đúng là ở tầng gọi:

- **Timeout ngắn và rõ ràng** (`open_timeout`, `read_timeout`), không dùng mặc định của thư viện HTTP vốn có thể tới 60 giây.
- **Circuit breaker** (ví dụ gem `stoplight` hoặc `circuitbox`): khi đối tác lỗi liên tục, ngừng gọi một lúc và đi thẳng vào nhánh fallback, thay vì bắt mọi request chờ timeout.

Hai thứ này làm cho nhánh lỗi nhanh và có thể dự đoán, nên không còn lý do gì để nuốt lỗi.

## Tìm những chỗ đang nuốt lỗi trong codebase

Đoạn code ở đầu bài hiếm khi chỉ có một chỗ. Một vài cách tìm:

- Grep những chỗ bắt lỗi quá rộng: `rescue StandardError`, `rescue nil` (Ruby), `except Exception`, `except: pass` (Python), `catch (e) {}` (JavaScript), `_ = err` hoặc `return 0, nil` sau khi gặp lỗi (Go).
- Dùng linter để chặn từ CI: RuboCop có `Lint/SuppressedException`, Python có ruff rule `BLE001` (bắt `Exception` quá rộng) và `S110` (`try/except/pass`), Go có `errcheck` trong golangci-lint, JavaScript có ESLint `no-empty` cho catch rỗng.
- Với mỗi chỗ tìm được, hỏi ba câu: lỗi này có được báo lên error tracking không, giá trị trả về có phân biệt được với dữ liệu thật không, và có ai được alert khi nó xảy ra nhiều không.

Nếu cả ba câu trả lời đều là "không", đó là một sự cố đang chờ được phát hiện bởi kế toán.
