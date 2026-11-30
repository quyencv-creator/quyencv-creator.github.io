---
title: "Hàm trong hàm và truyền hàm làm tham số trong Go: dùng khi nào, lợi gì"
description: Giải thích cách khai báo hàm ngay trong hàm và truyền hàm làm tham số trong Go, qua một đoạn main() khởi động nhiều worker thật. Các trường hợp hay dùng - gom code lặp, bọc logic trước/sau, transaction, middleware, functional options - và những chỗ không nên dùng.
pubDate: 2026-11-30
tags: [golang]
draft: false
---

Đoạn code này nằm trong `main()` của một payment service:

```go
run := func(name string, fn func()) {
	wg.Add(1)
	go func() {
		defer wg.Done()
		fn()
		logger.Info("stopped", "worker", name)
	}()
}

run("outbox-publisher", func() {
	if err := publisher.Run(ctx); err != nil {
		logger.Error("outbox publisher stopped", "err", err)
	}
})

run("grpc", func() {
	logger.Info("payment-service grpc listening", "addr", grpcAddr)
	if err := grpcServer.Serve(lis); err != nil {
		logger.Error("grpc server failed", "err", err)
	}
})

run("http", func() {
	logger.Info("payment-service http listening", "addr", httpAddr)
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		logger.Error("http server failed", "err", err)
	}
})

<-ctx.Done()
```

Có hai kỹ thuật trong đó: **khai báo một hàm ngay bên trong hàm khác** (`run := func...`), và **truyền một hàm làm tham số** (`fn func()`). Bài này giải thích cả hai, rồi đi qua những trường hợp chúng thật sự có ích.

## Trong Go, hàm là một giá trị

Trong Go, hàm cũng là một giá trị như `int` hay `string`: gán được vào biến, truyền vào hàm khác, trả về từ hàm khác.

```go
greet := func(name string) string {
	return "Xin chào " + name
}
fmt.Println(greet("An")) // Xin chào An
```

`greet` là một biến, kiểu của nó là `func(string) string`. Vì nó là biến nên có thể khai báo ngay bên trong `main` hay bất kỳ hàm nào, và chỉ tồn tại trong phạm vi hàm đó.

Truyền hàm làm tham số cũng vậy: khai báo tham số có kiểu là một hàm.

```go
func twice(fn func()) {
	fn()
	fn()
}

twice(func() { fmt.Println("hi") }) // in "hi" hai lần
```

`twice` không biết `fn` làm gì. Nó chỉ biết **khi nào** và **bao nhiêu lần** gọi `fn`. Đây là ý tưởng cốt lõi: **tách phần "làm gì" khỏi phần "làm thế nào"**.

## Đọc lại đoạn code: `run` làm gì

Không có `run`, mỗi worker phải viết đầy đủ như sau:

```go
wg.Add(1)
go func() {
	defer wg.Done()
	if err := publisher.Run(ctx); err != nil {
		logger.Error("outbox publisher stopped", "err", err)
	}
	logger.Info("stopped", "worker", "outbox-publisher")
}()

wg.Add(1)
go func() {
	defer wg.Done()
	// ... grpc ...
	logger.Info("stopped", "worker", "grpc")
}()

wg.Add(1)
go func() {
	defer wg.Done()
	// ... http ...
	logger.Info("stopped", "worker", "http")
}()
```

Ba khối gần giống hệt nhau, và mỗi khối có ba chỗ dễ quên: `wg.Add(1)`, `defer wg.Done()`, dòng log khi dừng. Thêm worker thứ tư mà quên `Add` hoặc `Done` thì shutdown sẽ bị lỗi theo những cách rất khó debug: thoát sớm, hoặc treo mãi (xem cơ chế `WaitGroup` trong bài [defer trong Go](/blog/defer-trong-go/)).

`run` gom phần **lặp lại** (chạy trong goroutine, tăng giảm bộ đếm, log khi dừng) vào một chỗ. Mỗi lời gọi `run` chỉ còn phần **khác nhau**: tên worker và việc nó thực sự làm.

```go
run := func(name string, fn func()) {
	wg.Add(1)           // phần chung: luôn đúng, không thể quên
	go func() {
		defer wg.Done() // phần chung
		fn()            // phần riêng, do người gọi truyền vào
		logger.Info("stopped", "worker", name) // phần chung
	}()
}
```

### Vì sao khai báo `run` bên trong `main` mà không tách ra ngoài

Vì `run` dùng trực tiếp `wg` và `logger`, hai biến chỉ có trong `main`. Hàm khai báo bên trong nhìn thấy được biến của hàm bao ngoài; cơ chế này gọi là **closure**. Nếu tách `run` thành hàm cấp package, bạn phải truyền `wg` và `logger` vào mỗi lần gọi, hoặc biến chúng thành biến toàn cục.

Các hàm truyền vào `run` cũng là closure: `func() { publisher.Run(ctx) }` dùng `publisher` và `ctx` của `main` mà không cần truyền qua tham số. Nhờ vậy `run` chỉ cần nhận `func()`, kiểu đơn giản nhất, mà vẫn chạy được mọi loại worker với tham số khác nhau.

Ngoài ra, `run` chỉ có ý nghĩa trong `main` của service này. Đặt nó bên trong `main` nói rõ điều đó: không ai ở chỗ khác gọi nhầm được.

## Những trường hợp hay dùng

### Bọc logic trước và sau: transaction

Đây là chỗ truyền hàm có lợi nhất. Mọi transaction đều có cùng khung: begin, làm việc, lỗi thì rollback, không lỗi thì commit. Chỉ phần giữa là khác nhau.

```go
func WithTx(ctx context.Context, db *sql.DB, fn func(tx *sql.Tx) error) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback() // không làm gì nếu đã commit

	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

err := WithTx(ctx, db, func(tx *sql.Tx) error {
	if err := debit(ctx, tx, from, amount); err != nil {
		return err
	}
	return credit(ctx, tx, to, amount)
})
```

Người gọi không thể quên rollback hay commit, vì họ không còn phải tự viết hai việc đó.

Cùng khuôn này dùng cho: lấy và nhả lock, retry có backoff, đo thời gian chạy, mở và đóng file.

### Middleware HTTP

```go
func logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		next.ServeHTTP(w, r)
		log.Printf("%s %s %v", r.Method, r.URL.Path, time.Since(start))
	})
}
```

Nhận một handler, trả về handler mới có thêm việc trước và sau. Auth, logging, recover panic, rate limit đều viết theo kiểu này và xếp chồng được lên nhau.

### Tùy biến hành vi của thư viện

```go
sort.Slice(orders, func(i, j int) bool {
	return orders[i].CreatedAt.Before(orders[j].CreatedAt)
})
```

`sort.Slice` biết cách sắp xếp, còn bạn chỉ cho nó biết thế nào là "nhỏ hơn". Tương tự: `slices.SortFunc`, `strings.Map`, `filepath.WalkDir`.

### Trả về hàm dọn dẹp

```go
func initTracing(ctx context.Context) (shutdown func(context.Context) error) {
	// ... khởi tạo ...
	return provider.Shutdown
}

shutdown := initTracing(ctx)
defer shutdown(context.Background())
```

Hàm khởi tạo trả về luôn cách dọn dẹp chính nó. Người gọi không cần biết bên trong đã mở những gì.

### Functional options

```go
srv := NewServer(
	WithPort(8080),
	WithTimeout(5*time.Second),
)
```

Mỗi `WithXxx` trả về một hàm sửa cấu hình. Thêm option mới không làm vỡ code đang gọi `NewServer`, vì chữ ký của nó không đổi.

## Lợi ích

- **Không thể quên phần chung**: `wg.Add`, `Done`, rollback, commit nằm ở một chỗ, viết đúng một lần.
- **Đọc thấy ngay phần khác nhau**: mỗi lời gọi `run(...)` chỉ còn logic riêng của worker đó, không bị lẫn trong code khung.
- **Sửa một chỗ áp dụng cho tất cả**: muốn thêm recover panic hay metric cho mọi worker thì chỉ sửa `run`.
- **Không cần tạo interface hay struct** cho những thứ chỉ có một hành vi.

## Khi nào không nên dùng

- **Lồng quá sâu.** Hàm trong hàm trong hàm, mỗi tầng một closure, sẽ rất khó đọc. Quá hai tầng thì nên tách thành hàm có tên.
- **Hàm local quá dài.** `run` ở trên vài dòng là hợp lý. Một hàm local 50 dòng nên được tách ra, đặt tên và viết test riêng.
- **Closure giữ biến lâu hơn mong đợi.** Closure giữ tham chiếu tới biến bên ngoài, nên biến đó không được giải phóng khi closure còn sống, và nếu closure chạy trong goroutine thì nó đọc **giá trị mới nhất** của biến chứ không phải giá trị lúc tạo. Từ Go 1.22, mỗi vòng `for` tạo biến lặp mới nên bẫy kinh điển "mọi goroutine cùng thấy phần tử cuối" không còn, nhưng biến khai báo ngoài vòng lặp thì vẫn dính.

## Hai điểm nên sửa trong đoạn code gốc

Phần này không thuộc chủ đề hàm trong hàm, nhưng đáng nói vì đoạn code là code chạy thật.

**Server chết thì service vẫn "sống".** Nếu gRPC server lỗi, `run` chỉ log rồi goroutine kết thúc. Process vẫn chạy, HTTP vẫn trả health check OK, nhưng không ai gọi được gRPC nữa. Đây là kiểu nuốt lỗi trong im lặng. Nên hủy `ctx` chung khi một worker chết, để cả service tắt và được restart. Đó chính là việc `errgroup` (gói `golang.org/x/sync/errgroup`) làm sẵn: worker đầu tiên trả lỗi sẽ hủy context của cả nhóm.

```go
g, ctx := errgroup.WithContext(ctx)
g.Go(func() error { return publisher.Run(ctx) })
g.Go(func() error { return grpcServer.Serve(lis) })
if err := g.Wait(); err != nil {
	logger.Error("service stopped", "err", err)
}
```

**`os.Exit(1)` sau khi đã chạy worker.** `net.Listen` lỗi thì gọi `os.Exit(1)`, nhưng lúc đó outbox publisher đã được `run` ở dòng trên. `os.Exit` bỏ qua mọi `defer` và không chờ goroutine nào. Nên mở hết các listener trước, rồi mới bắt đầu chạy worker.
