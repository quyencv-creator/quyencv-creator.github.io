---
title: "Service chạy trên Kubernetes thế nào: probe, resource limit, rolling update"
description: Giải thích cho người chưa biết gì về Kubernetes - pod là gì, Kubernetes biết service còn sống bằng probe, giới hạn CPU và RAM bằng requests/limits, và cập nhật phiên bản mới không downtime bằng rolling update. Có ví dụ YAML và những lỗi hay gặp.
pubDate: 2026-11-29
tags: [devops, backend]
draft: false
---

Bạn viết xong một service, đóng vào Docker image. Câu hỏi tiếp theo: chạy nó ở đâu, chạy mấy bản, chết thì ai bật lại, ra phiên bản mới thì thay thế thế nào mà user không bị lỗi?

Kubernetes (thường viết tắt là **K8s**) làm những việc đó. Bài này không đi vào cài đặt cluster, chỉ giải thích ba thứ quyết định service của bạn chạy ổn hay không: **probe**, **resource limit** và **rolling update**.

## Vài khái niệm cần biết trước

Hình dung Kubernetes như một **người quản lý nhà hàng**:

- **Node**: một máy chủ, giống một **căn bếp**. Cluster có nhiều node.
- **Pod**: một bản đang chạy của service, giống **một đầu bếp**. Pod chứa một (hoặc vài) container chạy image của bạn.
- **Deployment**: bản mô tả bạn muốn gì, ví dụ "luôn có 3 đầu bếp nấu món này, dùng công thức phiên bản 2". Kubernetes liên tục so sánh thực tế với mô tả này và tự sửa cho khớp.
- **Service**: một địa chỉ cố định đứng trước các pod, giống **quầy nhận order**. Khách không cần biết đầu bếp nào nấu, quầy tự chia việc cho các đầu bếp đang rảnh.

Điểm quan trọng nhất: bạn không ra lệnh "bật pod này lên". Bạn **khai báo trạng thái mong muốn**, Kubernetes tự lo phần còn lại. Pod chết thì nó tạo pod mới. Node hỏng thì nó dời pod sang node khác.

Nhưng để làm được việc đó, Kubernetes cần biết: pod này **còn sống không**, **sẵn sàng nhận khách chưa**, và **được dùng bao nhiêu tài nguyên**. Đó là ba phần dưới đây.

## Probe: Kubernetes hỏi thăm service của bạn

Process đang chạy không có nghĩa là service đang hoạt động. Service có thể bị treo (deadlock), mất kết nối database, hoặc vẫn đang khởi động. Kubernetes không tự biết những chuyện này, nên nó định kỳ **hỏi thăm** pod. Việc hỏi thăm đó gọi là **probe**.

Có ba loại probe, mỗi loại trả lời một câu hỏi khác nhau.

### Liveness probe: "Còn sống không?"

Nếu trả lời "không" vài lần liên tiếp, Kubernetes **giết container và khởi động lại**.

Giống quản lý thấy đầu bếp đứng bất động, gọi mãi không trả lời, thì cho về và gọi người khác vào thay.

### Readiness probe: "Sẵn sàng nhận khách chưa?"

Nếu trả lời "chưa", Kubernetes **không giết pod**, chỉ **ngừng gửi request tới** pod đó cho tới khi nó sẵn sàng lại.

Giống đầu bếp đang bận dọn bếp: không đuổi về, chỉ tạm không giao order mới.

### Startup probe: "Khởi động xong chưa?"

Dành cho service khởi động chậm (load model, warm cache, chạy migration). Trong lúc startup probe chưa thành công, Kubernetes **tạm không kiểm tra liveness**, để service không bị giết oan khi đang khởi động.

### Ví dụ cấu hình

```yaml
containers:
  - name: order-service
    image: myrepo/order-service:2.0
    ports:
      - containerPort: 8080
    startupProbe:
      httpGet: { path: /healthz, port: 8080 }
      periodSeconds: 5
      failureThreshold: 30     # cho tối đa 5s x 30 = 150s để khởi động
    livenessProbe:
      httpGet: { path: /healthz, port: 8080 }
      periodSeconds: 10
      failureThreshold: 3      # 3 lần fail liên tiếp mới restart
    readinessProbe:
      httpGet: { path: /ready, port: 8080 }
      periodSeconds: 5
```

Service cần có hai endpoint:

- `/healthz`: chỉ trả lời "process còn chạy được". Không kiểm tra database hay service khác.
- `/ready`: kiểm tra những thứ cần có để phục vụ request, ví dụ đã kết nối được database.

### Lỗi hay gặp nhất: liveness kiểm tra database

Nghe thì hợp lý: database chết thì service cũng vô dụng, cho liveness fail luôn. Nhưng hậu quả là: database chậm vài giây, **toàn bộ** pod fail liveness cùng lúc, Kubernetes restart tất cả. Các pod khởi động lại cùng lúc ồ ạt kết nối vào database vốn đang yếu, khiến database càng chết hẳn. Một sự cố nhỏ thành sự cố lớn.

Restart service không làm database sống lại. Vì vậy liveness chỉ kiểm tra chính service; chuyện phụ thuộc bên ngoài để readiness lo.

## Resource limit: mỗi pod được dùng bao nhiêu

Nhiều pod chạy chung một node. Nếu không giới hạn, một pod bị lỗi ăn hết RAM sẽ kéo chết cả những pod khác trên cùng máy.

Mỗi container khai báo hai con số cho CPU và RAM:

- **requests**: lượng tài nguyên **tối thiểu được đảm bảo**. Kubernetes dùng con số này để chọn node: chỉ đặt pod vào node còn đủ chỗ.
- **limits**: lượng tài nguyên **tối đa được phép dùng**.

Giống đặt bàn ở nhà hàng: **requests** là số ghế giữ chắc cho bạn, **limits** là số ghế tối đa bạn được kê thêm nếu nhà hàng còn trống.

```yaml
resources:
  requests:
    cpu: "250m"       # 0.25 core
    memory: "256Mi"
  limits:
    cpu: "1"          # 1 core
    memory: "512Mi"
```

`250m` nghĩa là 250 millicore, tức một phần tư của một core CPU.

### Vượt limit thì chuyện gì xảy ra

CPU và RAM bị xử lý **khác nhau**, và đây là chỗ người mới hay bất ngờ:

- **Vượt CPU limit**: pod **bị làm chậm lại** (throttling), không bị giết. Service vẫn chạy nhưng phản hồi chậm.
- **Vượt memory limit**: container **bị giết ngay** với trạng thái `OOMKilled`, rồi restart.

Thấy pod restart liên tục và `kubectl describe pod` hiện `OOMKilled` thì gần như chắc chắn là memory limit thấp hơn mức service thật sự cần, hoặc service đang bị rò rỉ bộ nhớ.

### Đặt con số bao nhiêu

Đừng đoán. Cho service chạy với tải thật một thời gian, xem nó dùng bao nhiêu (qua `kubectl top pod` hoặc hệ thống monitoring), rồi:

- **requests** đặt gần mức dùng bình thường.
- **memory limit** đặt cao hơn mức đỉnh một khoảng an toàn.

Lỗi hay gặp:

- **Không đặt requests**: Kubernetes không biết pod cần bao nhiêu, nên có thể dồn quá nhiều pod vào một node. Lúc tải cao, cả node bị nghẽn.
- **Đặt limit quá sát**: service chạy ổn lúc bình thường nhưng bị `OOMKilled` đúng lúc traffic cao nhất, tức lúc cần nó nhất.
- **Service không biết mình bị giới hạn**: trong container, nhiều chương trình vẫn thấy toàn bộ CPU của máy chủ (ví dụ 32 core) dù limit chỉ là 1 core, và tạo ra quá nhiều thread hoặc worker. Cần cấu hình số worker khớp với limit.

## Rolling update: thay phiên bản mới không downtime

Bạn ra phiên bản 2.0 và chỉ cần đổi image trong Deployment:

```yaml
image: myrepo/order-service:2.0
```

Kubernetes không tắt hết pod cũ rồi mới bật pod mới, vì làm vậy service sẽ chết trong lúc chờ. Thay vào đó, nó **thay dần từng phần**:

1. Tạo một pod phiên bản mới.
2. Chờ pod mới **pass readiness probe**.
3. Bắt đầu gửi request tới pod mới, rồi tắt một pod cũ.
4. Lặp lại cho tới khi toàn bộ là phiên bản mới.

Giống đổi ca ở nhà hàng: đầu bếp ca mới vào bếp, sẵn sàng rồi thì một người ca cũ mới được về. Lúc nào trong bếp cũng có người nấu.

Tốc độ thay được điều chỉnh bằng hai thông số:

```yaml
spec:
  replicas: 3
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1          # được chạy dư tối đa 1 pod so với replicas
      maxUnavailable: 0    # không lúc nào được thiếu pod sẵn sàng
```

Với cấu hình này, trong lúc update luôn có ít nhất 3 pod phục vụ, tối đa 4 pod cùng lúc.

### Vì sao readiness probe quyết định tất cả

Rolling update dựa hoàn toàn vào readiness để biết pod mới đã "sẵn sàng" chưa. Nếu không có readiness probe, Kubernetes coi pod sẵn sàng ngay khi container vừa chạy, kể cả khi service chưa khởi động xong. Kết quả là request bị gửi vào pod chưa sẵn sàng và user nhận lỗi trong lúc deploy.

Ngược lại, có readiness thì nếu phiên bản mới bị lỗi không khởi động được, pod mới sẽ không bao giờ ready, và **pod cũ vẫn tiếp tục chạy**. Bản lỗi không thay được bản đang chạy tốt. Bạn quay lại bản cũ bằng:

```bash
kubectl rollout undo deployment/order-service
```

### Tắt pod cũ cho đúng cách

Khi tắt một pod, Kubernetes gửi tín hiệu `SIGTERM` cho service, chờ một khoảng thời gian (mặc định 30 giây), hết giờ thì giết hẳn bằng `SIGKILL`.

Service cần xử lý `SIGTERM` đúng cách: ngừng nhận request mới, **làm xong các request đang dở**, đóng kết nối database, rồi mới thoát. Nếu không, mỗi lần deploy sẽ có một số request bị cắt ngang giữa chừng.

Ngoài ra còn một chi tiết: việc gỡ pod khỏi Service và việc gửi `SIGTERM` diễn ra gần như cùng lúc, nên có thể vẫn còn vài request được gửi tới pod vừa bắt đầu tắt. Cách xử lý phổ biến là thêm một khoảng chờ ngắn trước khi tắt:

```yaml
lifecycle:
  preStop:
    exec:
      command: ["sleep", "5"]
```

## Ghép lại thành một Deployment hoàn chỉnh

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: order-service
spec:
  replicas: 3
  selector:
    matchLabels: { app: order-service }
  strategy:
    type: RollingUpdate
    rollingUpdate: { maxSurge: 1, maxUnavailable: 0 }
  template:
    metadata:
      labels: { app: order-service }
    spec:
      terminationGracePeriodSeconds: 30
      containers:
        - name: order-service
          image: myrepo/order-service:2.0
          ports:
            - containerPort: 8080
          resources:
            requests: { cpu: "250m", memory: "256Mi" }
            limits:   { cpu: "1",    memory: "512Mi" }
          startupProbe:
            httpGet: { path: /healthz, port: 8080 }
            periodSeconds: 5
            failureThreshold: 30
          livenessProbe:
            httpGet: { path: /healthz, port: 8080 }
            periodSeconds: 10
            failureThreshold: 3
          readinessProbe:
            httpGet: { path: /ready, port: 8080 }
            periodSeconds: 5
          lifecycle:
            preStop:
              exec: { command: ["sleep", "5"] }
```

Đọc lại file này bằng ngôn ngữ thường: "Luôn chạy 3 bản order-service. Mỗi bản được đảm bảo một phần tư core và 256MB RAM, không được dùng quá 1 core và 512MB. Cho tối đa 150 giây để khởi động. Treo quá 30 giây thì restart. Chưa kết nối được database thì đừng gửi request tới. Khi có phiên bản mới thì thay từng bản một, không lúc nào được thiếu bản đang phục vụ. Khi tắt thì chờ 5 giây cho request cuối đi hết, tính cả 5 giây đó thì có tổng cộng tối đa 30 giây để dọn dẹp."
