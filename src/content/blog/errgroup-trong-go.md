---
title: "errgroup trong Go: chạy song song, trả lỗi và dừng cả nhóm khi có lỗi"
description: errgroup là WaitGroup có thêm trả lỗi, hủy context khi có lỗi và giới hạn số goroutine. Bài viết giải thích cơ chế, ba cách dùng hay gặp - gọi song song trong một request, xử lý danh sách lớn với số worker giới hạn, chạy các thành phần của service - cùng những bẫy hay gặp.
pubDate: 2026-11-30
tags: [golang, backend]
draft: false
---

Trong bài [hàm trong hàm](/blog/ham-trong-ham-go/), đoạn `main()` khởi động gRPC, HTTP và outbox publisher bằng `sync.WaitGroup` có một vấn đề: gRPC server chết thì chỉ có một dòng log, process vẫn chạy, health check vẫn trả OK. `WaitGroup` chỉ biết đếm, không biết lỗi.

`errgroup` (gói `golang.org/x/sync/errgroup`) giải quyết đúng chuyện đó. Nó là `WaitGroup` có thêm ba thứ: **trả lỗi về**, **hủy context khi có lỗi**, và **giới hạn số goroutine chạy cùng lúc**.

## Cơ chế

```go
g, ctx := errgroup.WithContext(parentCtx)

g.Go(func() error { ... })   // chạy trong goroutine riêng
g.Go(func() error { ... })

err := g.Wait()              // chờ tất cả xong, trả về lỗi ĐẦU TIÊN
```

- **`g.Go(fn)`**: tự `Add(1)`, chạy `fn` trong goroutine và tự `Done()`. Không thể quên `Add` hay `Done` như khi dùng `WaitGroup` (xem cơ chế trong bài [defer trong Go](/blog/defer-trong-go/)).
- **`g.Wait()`**: chờ **tất cả** goroutine kết thúc, rồi trả về lỗi đầu tiên khác `nil`. Các lỗi sau đó bị bỏ.
- **`WithContext`**: tạo `ctx` con. `ctx` này bị hủy khi **một goroutine bất kỳ trả lỗi**, hoặc khi `Wait()` trả về. Các goroutine khác thấy `ctx` bị hủy thì dừng sớm. Đây là cơ chế **fail fast**: một việc hỏng thì cả nhóm dừng, không chạy tiếp vô ích.
- **`g.SetLimit(n)`**: chỉ cho tối đa `n` goroutine chạy cùng lúc. Khi đã đủ `n`, lời gọi `g.Go` sẽ **đứng chờ** cho tới khi có chỗ trống. `TryGo` là bản không chờ: hết chỗ thì trả `false`.
- **`var g errgroup.Group`** (không qua `WithContext`) vẫn dùng được: có `Go`, `Wait`, trả lỗi, nhưng không có cơ chế hủy.

## Cách 1: Gọi song song nhiều nguồn dữ liệu trong một request

```go
func (s *Service) Dashboard(ctx context.Context, userID string) (*Dashboard, error) {
	g, ctx := errgroup.WithContext(ctx)

	var user *User
	var orders []Order
	g.Go(func() error {
		var err error
		user, err = s.users.Get(ctx, userID)
		return err
	})
	g.Go(func() error {
		var err error
		orders, err = s.orders.ListByUser(ctx, userID)
		return err
	})

	if err := g.Wait(); err != nil {
		return nil, err
	}
	return &Dashboard{User: user, Orders: orders}, nil
}
```

Thời gian xử lý bằng lời gọi **chậm nhất**, không phải tổng của tất cả. Nếu lấy `user` lỗi thì `ctx` bị hủy, query `orders` đang chạy cũng dừng theo, không tốn thêm tài nguyên DB.

Mỗi goroutine ghi vào một biến riêng, và chỉ đọc các biến đó **sau** `Wait()`, nên không cần mutex. `Wait()` đảm bảo mọi lệnh ghi trong goroutine đã hoàn tất trước khi nó trả về.

## Cách 2: Xử lý danh sách lớn với số worker giới hạn

```go
g, ctx := errgroup.WithContext(ctx)
g.SetLimit(20)

results := make([]Result, len(ids))
for i, id := range ids {
	if ctx.Err() != nil {
		break // đã có lỗi, không tạo thêm goroutine
	}
	g.Go(func() error {
		r, err := process(ctx, id)
		if err != nil {
			return fmt.Errorf("process %s: %w", id, err)
		}
		results[i] = r // mỗi goroutine ghi vào một index riêng, không cần lock
		return nil
	})
}
if err := g.Wait(); err != nil {
	return err
}
```

Kiểu này thay cho cả một worker pool tự viết với channel. `SetLimit` bắt buộc phải có. Không có nó, 10.000 id sẽ tạo 10.000 goroutine cùng lúc gọi vào DB, và connection pool (thường vài chục connection) sẽ bị nghẽn, rồi timeout hàng loạt.

Chọn `n` theo **thứ đang bị giới hạn**:

- Việc nặng CPU: khoảng `runtime.GOMAXPROCS(0)`.
- Việc gọi DB: nhỏ hơn kích thước connection pool, để còn chỗ cho request khác.
- Việc gọi API bên ngoài: theo rate limit của bên đó.

## Cách 3: Chạy các thành phần của service, một cái chết thì cả service dừng

Đây là cách sửa đoạn `main()` ở đầu bài:

```go
g, ctx := errgroup.WithContext(ctx) // ctx gốc bị hủy khi nhận SIGTERM

g.Go(func() error {
	if err := grpcServer.Serve(lis); err != nil {
		return fmt.Errorf("grpc: %w", err)
	}
	return nil
})
g.Go(func() error {
	if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return fmt.Errorf("http: %w", err)
	}
	return nil
})
g.Go(func() error {
	return publisher.Run(ctx)
})
// Goroutine chuyên lo việc tắt: chờ ctx bị hủy (do SIGTERM hoặc do một thành phần khác lỗi)
g.Go(func() error {
	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	grpcServer.GracefulStop()
	return httpServer.Shutdown(shutdownCtx)
})

if err := g.Wait(); err != nil && !errors.Is(err, context.Canceled) {
	logger.Error("service stopped", "err", err)
	os.Exit(1)
}
```

Cách này chạy như sau: gRPC lỗi thì goroutine của nó trả lỗi, `ctx` bị hủy, publisher dừng, goroutine shutdown tắt HTTP, và `Wait()` trả về lỗi gRPC. Process thoát với mã 1, Kubernetes restart nó. Không còn trạng thái "nửa sống nửa chết".

Có goroutine thứ tư vì `Serve()` và `ListenAndServe()` không nhận `ctx`, nên không tự dừng khi `ctx` bị hủy. Cần một goroutine riêng đứng chờ `ctx` rồi gọi `GracefulStop` và `Shutdown`.

Phải lọc `context.Canceled` vì khi tắt bình thường bằng SIGTERM, `publisher.Run(ctx)` thường trả về `ctx.Err()`. Không lọc thì mỗi lần deploy, log sẽ báo lỗi giả.

## Những bẫy hay gặp

- **Dùng nhầm `ctx` cha bên trong goroutine.** Nếu goroutine dùng `parentCtx` thay vì `ctx` của `WithContext`, việc hủy không truyền xuống và fail fast mất tác dụng. Vì vậy idiom thường thấy là đặt trùng tên `g, ctx := errgroup.WithContext(ctx)` để không thể dùng nhầm.
- **Dùng `ctx` đó sau khi `Wait()` xong.** `ctx` của `WithContext` **luôn bị hủy khi `Wait()` trả về**, kể cả khi không có lỗi. Gọi DB tiếp bằng `ctx` này sẽ nhận `context canceled`. Đây là lỗi rất hay gặp vì đặt trùng tên đã che mất `ctx` gốc. Nếu cần làm tiếp sau `Wait()`, tách phần errgroup ra một hàm riêng.
- **Goroutine không tôn trọng `ctx`.** `errgroup` chỉ **báo hiệu** hủy, không giết được goroutine. Goroutine gọi `time.Sleep`, hay query không truyền `ctx`, thì vẫn chạy tới hết và `Wait()` phải chờ.
- **Chỉ trả về lỗi đầu tiên.** Muốn biết **tất cả** những gì đã lỗi, ví dụ để báo cáo trong batch job, thì tự gom lỗi vào slice theo index rồi dùng `errors.Join`, và không dùng `WithContext` để các việc khác không bị hủy.
- **Panic không được biến thành error.** `errgroup` không `recover`. Một goroutine panic vẫn làm hỏng process. Cần thì tự thêm `recover` trong hàm truyền vào `g.Go`.
- **`SetLimit` phải gọi trước `g.Go`.** Đổi limit trong lúc còn goroutine đang chạy sẽ gây panic.

## Khi nào dùng cái gì

- **`sync.WaitGroup`**: các việc không trả lỗi, hoặc lỗi được xử lý ngay tại chỗ. Từ Go 1.25 có `wg.Go(fn)`, gọn tương tự `g.Go`.
- **`errgroup.Group` (giá trị rỗng)**: cần lỗi nhưng không cần hủy các việc khác.
- **`errgroup.WithContext`**: các việc phụ thuộc nhau, một việc hỏng thì kết quả chung vô nghĩa. Ví dụ request cần đủ dữ liệu mới trả được, hoặc service cần đủ mọi thành phần mới chạy được.
- **Không dùng fail fast** khi từng phần là tùy chọn. Ví dụ dashboard có widget gợi ý sản phẩm lỗi thì vẫn hiện các phần còn lại. Lúc đó mỗi goroutine tự xử lý lỗi của mình và trả `nil`.
