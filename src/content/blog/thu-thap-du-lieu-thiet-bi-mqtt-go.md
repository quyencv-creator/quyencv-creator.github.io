---
title: "Thu thập dữ liệu từ hàng nghìn thiết bị bằng Go: MQTT, goroutine và giới hạn đồng thời"
description: Kiến trúc một collector bằng Go nhận dữ liệu từ hàng nghìn thiết bị IoT - MQTT broker và shared subscription, khi nào dùng goroutine cho mỗi kết nối, giới hạn đồng thời bằng semaphore và errgroup, backpressure, ghi theo lô, reconnect có jitter và shutdown không mất dữ liệu.
pubDate: 2026-12-02
tags: [golang, backend, architecture]
draft: false
---

Một hệ thống giám sát có 5.000 thiết bị: cảm biến nhiệt độ trong kho lạnh, đồng hồ điện, máy POS. Mỗi thiết bị gửi dữ liệu 5 giây một lần, tức khoảng 1.000 bản tin mỗi giây, và con số này tăng mỗi khi lắp thêm thiết bị. Thiết bị thì mất mạng, khởi động lại, gửi trùng, gửi lệch giờ.

Go hợp với bài toán này vì goroutine rẻ và mô hình đồng thời rõ ràng. Nhưng "rẻ" không có nghĩa là không giới hạn. Bài này dùng lại kiến thức từ các bài trước: [1.000 đơn hàng có nên chạy 1.000 goroutine](/blog/1000-don-hang-1000-goroutine/), [context](/blog/context-trong-go/) và [errgroup](/blog/errgroup-trong-go/), để thiết kế một collector chịu được tải và không mất dữ liệu.

## Hai mô hình: thiết bị đẩy lên, hay collector đi lấy

Câu "mỗi kết nối một goroutine" chỉ đúng với một trong hai mô hình, nên cần tách ra từ đầu.

**Mô hình đẩy (push) qua MQTT.** Thiết bị tự gửi dữ liệu lên một **MQTT broker** (EMQX, Mosquitto, HiveMQ...). Collector viết bằng Go **không** giữ kết nối với từng thiết bị. Nó chỉ là một client đăng ký nhận bản tin từ broker. Broker mới là nơi giữ 5.000 kết nối.

**Mô hình lấy (pull).** Thiết bị không tự gửi, collector phải chủ động kết nối tới từng thiết bị để đọc, ví dụ qua Modbus TCP với thiết bị công nghiệp, hoặc gọi HTTP tới thiết bị cũ. Đây là chỗ "mỗi thiết bị một goroutine" xuất hiện thật sự.

Hầu hết hệ thống IoT mới dùng MQTT, nên bài này đi sâu vào mô hình đẩy, rồi nói phần pull ở sau.

## MQTT trong một phút

MQTT là giao thức nhắn tin nhẹ, thiết kế cho thiết bị yếu và mạng chập chờn. Mô hình là **publish/subscribe** qua broker:

- Thiết bị **publish** bản tin lên một **topic**, ví dụ `site/hcm-01/device/temp-0042/telemetry`.
- Collector **subscribe** theo mẫu, ví dụ `site/+/device/+/telemetry` (`+` khớp một cấp bất kỳ).
- Broker nhận từ người gửi và chuyển tới người đăng ký. Hai bên không biết nhau.

Ba tính năng sẽ dùng tới trong bài:

- **QoS**: QoS 0 là gửi một lần, mất thì thôi. QoS 1 là đảm bảo tới **ít nhất một lần**, tức có thể **trùng**. Dữ liệu đo đạc thường dùng QoS 1.
- **Keepalive và Last Will**: thiết bị khai báo trước một "di chúc". Nếu thiết bị mất kết nối mà không ngắt đúng cách, broker tự publish di chúc đó, ví dụ `status = offline`. Nhờ vậy biết thiết bị chết mà không cần đoán.
- **Shared subscription**: nhiều collector cùng đăng ký theo dạng `$share/collectors/site/+/device/+/telemetry`, và broker **chia** bản tin cho chúng thay vì gửi mỗi bản tin cho tất cả. Đây là cách scale collector theo chiều ngang.

## Kiến trúc tổng thể

```
 5.000 thiết bị
   │ │ │ │  MQTT (QoS 1, keepalive, Last Will)
   ▼ ▼ ▼ ▼
┌──────────────────┐
│   MQTT broker    │   giữ 5.000 kết nối
└────────┬─────────┘
         │ shared subscription: broker chia bản tin
   ┌─────┴──────┬─────────────┐
   ▼            ▼             ▼
┌────────┐  ┌────────┐   ┌────────┐
│Collector│ │Collector│  │Collector│   Go, chạy 3 pod
└───┬────┘  └───┬────┘   └───┬────┘
    └───────────┼────────────┘
                ▼  ghi theo lô
     ┌──────────────────────┐
     │ Time-series database │   TimescaleDB / InfluxDB / ClickHouse
     └──────────────────────┘
```

Bên trong mỗi collector:

```
MQTT client ──▶ [ hàng đợi có giới hạn ] ──▶ N worker ──▶ bộ gom lô ──▶ DB
 (nhận bản tin)    channel, 10.000 chỗ        parse,        500 bản tin
                                              validate,     hoặc 1 giây
                                              khử trùng
```

Mỗi mảnh có một lý do tồn tại, các phần dưới đi qua từng cái.

## Vì sao không tạo goroutine cho mỗi bản tin

Cách viết đầu tiên ai cũng nghĩ tới:

```go
client.Subscribe(topic, func(msg Message) {
	go handle(msg) // mỗi bản tin một goroutine
})
```

Lúc bình thường thì ổn. Nhưng khi database chậm lại vài giây, ví dụ đang chạy vacuum hay bị khóa bảng, mỗi `handle` bị kẹt ở bước ghi DB. Bản tin vẫn tới 1.000 cái mỗi giây, goroutine cứ được tạo thêm mà không cái nào kết thúc. Sau một phút đã có 60.000 goroutine, mỗi cái giữ một bản tin và một kết nối DB đang chờ. RAM tăng vọt, pod bị OOMKilled, và toàn bộ bản tin đang giữ trong bộ nhớ bị mất.

Đây đúng là bài học trong bài [1.000 đơn hàng](/blog/1000-don-hang-1000-goroutine/): goroutine rẻ, nhưng **thứ mà goroutine giữ** (bộ nhớ, kết nối DB, file descriptor) thì không rẻ. Số goroutine phải bị giới hạn bởi sức chịu của **thứ chậm nhất phía sau**.

## Hàng đợi có giới hạn và backpressure

Thay vì tạo goroutine tùy ý, đặt một **channel có kích thước cố định** giữa MQTT client và các worker, cùng **số worker cố định**:

```go
type Reading struct {
	DeviceID string
	Seq      uint64    // số thứ tự do thiết bị gửi, dùng để khử trùng
	At       time.Time
	Metrics  map[string]float64
}

type Collector struct {
	queue   chan Message // ví dụ 10.000 chỗ
	workers int          // ví dụ 16
	sink    BatchWriter
}
```

Khi channel đầy, tức là worker và DB không theo kịp, collector phải chọn một trong hai:

- **Chặn lại (backpressure)**: hàm nhận bản tin đứng chờ cho tới khi channel có chỗ. Với QoS 1, collector chưa xác nhận đã nhận nên broker giữ bản tin lại và gửi lại sau. Dữ liệu không mất, chỉ chậm. Đây là lựa chọn mặc định đúng cho dữ liệu đo đạc.
- **Bỏ bớt**: với dữ liệu mà bản mới thay thế bản cũ (ví dụ vị trí GPS gửi mỗi giây), bỏ bản tin cũ khi quá tải là chấp nhận được, miễn là **đếm số bản tin bị bỏ** và có alert. Bỏ mà không đếm là nuốt lỗi trong im lặng.

Cách này đẩy áp lực ngược về broker, nơi được thiết kế để giữ bản tin lâu, thay vì dồn vào RAM của collector, nơi bản tin mất sạch khi pod chết.

Lưu ý với QoS 1: chỉ xác nhận (ack) bản tin **sau khi đã ghi vào DB**, không phải ngay lúc nhận. Ack sớm thì broker coi như đã giao xong, và nếu collector chết trước khi ghi, bản tin mất vĩnh viễn. Nhiều thư viện MQTT mặc định ack tự động, cần tắt đi nếu muốn đảm bảo này.

## Ghi theo lô

Ghi từng bản tin vào DB là 1.000 lần insert mỗi giây, mỗi lần một vòng mạng và một transaction. Gom lại ghi một lần nhẹ hơn nhiều lần.

```go
type BatchWriter interface {
	Write(ctx context.Context, batch []Reading) error
}
```

Bộ gom lô đẩy dữ liệu xuống DB khi **một trong hai điều kiện** xảy ra trước: đủ 500 bản tin, hoặc đã 1 giây kể từ lần ghi trước. Điều kiện thời gian đảm bảo lúc ít dữ liệu thì bản tin cũng không nằm chờ quá lâu.

**Khử trùng** nằm ở đây luôn: QoS 1 có thể gửi trùng, và thiết bị mất mạng rồi gửi lại cả loạt cũng gây trùng. Dùng khóa duy nhất `(device_id, seq)` trong DB với `ON CONFLICT DO NOTHING` (hoặc tương đương), thì ghi trùng bao nhiêu lần kết quả vẫn đúng. Đừng dựa vào thời gian để khử trùng, vì đồng hồ của thiết bị rất hay lệch.

## Scale theo chiều ngang

Một collector không theo kịp thì chạy thêm pod. Với shared subscription, broker tự chia bản tin cho các pod đang đăng ký trong cùng nhóm, không cần thêm thành phần nào.

Hai điểm cần biết:

- **Thứ tự không còn được đảm bảo giữa các pod.** Hai bản tin của cùng một thiết bị có thể rơi vào hai pod khác nhau và được ghi theo thứ tự ngược. Với dữ liệu đo đạc có `seq` và thời gian thì không sao. Nếu nghiệp vụ cần thứ tự tuyệt đối theo thiết bị, cần một tầng như Kafka với partition theo `device_id`.
- **Không đặt số worker theo cảm tính.** Tổng số kết nối DB là số pod × số worker mỗi pod. Tăng pod mà không tính lại sẽ làm cạn connection pool của database, đúng kiểu sự cố trong bài [12 vấn đề khi chạy Python trên production](/blog/loi-python-thuong-gap-production/).

## Mô hình pull: mỗi thiết bị một goroutine, có giới hạn

Khi collector phải tự đi lấy dữ liệu, mỗi thiết bị là một vòng lặp riêng: kết nối, đọc, chờ, đọc tiếp. Một goroutine cho mỗi thiết bị là cách mô hình hóa tự nhiên nhất, vì mỗi thiết bị có nhịp riêng, lỗi riêng, trạng thái kết nối riêng.

```go
type Device interface {
	ID() string
	Read(ctx context.Context) (Reading, error)
}

func pollDevice(ctx context.Context, d Device, out chan<- Reading) error {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil // collector đang tắt
		case <-ticker.C:
			readCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
			r, err := d.Read(readCtx)
			cancel()
			if err != nil {
				markUnhealthy(d.ID(), err) // một thiết bị lỗi không kéo cả nhóm
				continue
			}
			out <- r
		}
	}
}
```

Ở đây **không dùng `errgroup.WithContext` để fail fast**: một thiết bị hỏng không được làm dừng việc đọc 4.999 thiết bị còn lại. Mỗi goroutine tự xử lý lỗi của thiết bị mình, như phần "khi nào không dùng fail fast" trong bài [errgroup](/blog/errgroup-trong-go/).

**Giới hạn số kết nối đồng thời.** 5.000 goroutine thì Go chịu được dễ dàng. Thứ không chịu được là 5.000 kết nối TCP mở cùng lúc: giới hạn file descriptor của process (`ulimit -n`), băng thông của mạng nội bộ, hoặc gateway phía trước thiết bị chỉ cho vài trăm kết nối. Dùng một semaphore, tức một channel có kích thước cố định, để chỉ tối đa N goroutine được **đang kết nối** cùng lúc:

```go
sem := make(chan struct{}, 200) // tối đa 200 thiết bị đang được đọc cùng lúc

// trong pollDevice, quanh lời gọi Read:
sem <- struct{}{}        // xin chỗ, đứng chờ nếu đã đủ 200
r, err := d.Read(readCtx)
<-sem                    // trả chỗ
```

Có 5.000 goroutine tồn tại, nhưng chỉ 200 cái đang thật sự dùng mạng tại một thời điểm, số còn lại đứng chờ gần như không tốn gì. Khác với `errgroup.SetLimit` (giới hạn số goroutine được **tạo**), semaphore ở đây giới hạn số goroutine **đang làm một việc cụ thể**, hợp với các vòng lặp chạy mãi.

## Reconnect: đừng để 5.000 thiết bị cùng gõ cửa

Broker khởi động lại lúc 2 giờ sáng. Cả 5.000 thiết bị mất kết nối cùng một giây, và nếu tất cả cùng thử lại sau đúng 5 giây, broker vừa dậy sẽ nhận 5.000 yêu cầu kết nối cùng lúc và có thể sập lần nữa. Hiện tượng này gọi là **thundering herd**.

Cách xử lý chuẩn, áp dụng cho cả thiết bị lẫn collector (khi collector reconnect tới broker hoặc tới thiết bị):

- **Exponential backoff**: chờ 1 giây, rồi 2, 4, 8... tới một mức trần, ví dụ 60 giây.
- **Jitter**: cộng thêm một khoảng ngẫu nhiên vào thời gian chờ, để các thiết bị không thử lại cùng một nhịp.

Phần này thường nằm ở firmware thiết bị, ngoài tầm của đội backend. Nhưng đội backend cần biết để yêu cầu, và để giới hạn tốc độ nhận kết nối mới ở broker.

## Theo dõi thiết bị chết

Thiết bị không gửi dữ liệu có thể vì hai lý do khác nhau: nó **chết**, hoặc nó **không có gì để gửi**. Cần phân biệt.

- **Last Will**: broker tự publish trạng thái offline khi thiết bị mất kết nối bất thường. Collector đăng ký topic trạng thái và cập nhật vào DB.
- **Last seen**: lưu thời điểm nhận bản tin gần nhất của mỗi thiết bị. Một job định kỳ tìm thiết bị quá 3 chu kỳ không gửi gì và tạo cảnh báo.

Cảnh báo theo **tỷ lệ**, không theo từng thiết bị: một thiết bị mất mạng là chuyện thường ngày, còn 10% thiết bị của một chi nhánh cùng mất là sự cố mạng ở chi nhánh đó.

## Shutdown không mất dữ liệu

Khi Kubernetes gửi SIGTERM (xem bài [defer](/blog/defer-trong-go/) và [Kubernetes](/blog/kubernetes-cho-nguoi-moi-probe-resource-rolling-update/)), thứ tự tắt quyết định có mất dữ liệu hay không:

```
SIGTERM → ctx bị hủy
  1. Ngừng nhận: hủy đăng ký / ngắt kết nối MQTT
     (bản tin chưa ack sẽ được broker giao cho pod khác)
  2. Đóng channel hàng đợi, worker xử lý nốt những gì còn trong đó
  3. Bộ gom lô ghi nốt lô cuối, dùng context mới có timeout
     (ctx gốc đã bị hủy, ghi bằng nó sẽ thất bại ngay)
  4. Ack các bản tin vừa ghi xong
  5. Thoát
```

Đảo thứ tự, ví dụ đóng kết nối DB trước khi worker xử lý xong, là cách nhanh nhất để mất vài nghìn bản tin mỗi lần deploy.

Toàn bộ các thành phần (MQTT client, worker, bộ gom lô) chạy trong một `errgroup.WithContext`: một thành phần chết vì lỗi thật (mất kết nối DB không khôi phục được) thì cả collector dừng và được Kubernetes khởi động lại, thay vì tiếp tục nhận bản tin mà không ghi được.

## Những con số cần theo dõi

- **Bản tin nhận mỗi giây** và **bản tin ghi mỗi giây**: hai đường này tách xa nhau là collector đang tụt lại.
- **Độ dài hàng đợi**: luôn gần đầy là thiếu worker hoặc DB quá chậm.
- **Số bản tin bị bỏ** (nếu có chính sách bỏ bớt): phải luôn bằng 0 hoặc có alert.
- **Thời gian ghi một lô** vào DB.
- **Độ trễ đầu cuối**: từ lúc thiết bị đo (`At`) tới lúc dữ liệu có trong DB.
- **Số thiết bị offline** theo chi nhánh hoặc khu vực.
