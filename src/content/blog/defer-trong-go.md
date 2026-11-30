---
title: "defer trong Go: giải thích dễ hiểu từ một đoạn code khó đọc"
description: Giải thích defer trong Go từ cơ bản tới đoạn code hay gặp khi shutdown service - defer func(){...}() với context.WithTimeout và defer cancel. Kèm thứ tự chạy, thời điểm tính tham số, closure, và những bẫy như defer trong vòng lặp hay os.Exit.
pubDate: 2026-11-30
tags: [golang]
draft: false
---

Đoạn code này xuất hiện trong `main()` của rất nhiều service Go:

```go
defer func() {
	flushCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = shutdownTracing(flushCtx)
}()
```

Lần đầu đọc, câu hỏi thường là: sao lại `defer` một cái hàm không tên? Sao lại có `defer` lồng trong `defer`? Dấu `()` ở cuối để làm gì? Sao không dùng `ctx` có sẵn mà phải tạo `context.Background()` mới?

Bài này đi từ `defer` cơ bản nhất, rồi quay lại đọc từng dòng đoạn code trên.

## defer là gì: "làm việc này trước khi rời khỏi hàm"

`defer` hoãn một lời gọi hàm lại, cho tới **ngay trước khi hàm hiện tại kết thúc**.

Hình dung như tờ giấy nhắc dán trên cửa: "trước khi ra về nhớ tắt đèn". Bạn dán nó lúc mới vào phòng, nhưng việc tắt đèn chỉ diễn ra lúc bạn bước ra, dù bạn ra bằng cửa nào.

```go
func readConfig(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close() // dán giấy nhắc: trước khi rời hàm thì đóng file

	data, err := io.ReadAll(f)
	if err != nil {
		return nil, err // f.Close() vẫn chạy
	}
	return data, nil // f.Close() vẫn chạy
}
```

Không có `defer`, bạn phải nhớ gọi `f.Close()` trước **mọi** `return`. Hàm có 5 chỗ return thì phải viết 5 lần, và chỉ cần quên một lần là rò rỉ file. `defer` cho phép viết việc dọn dẹp **ngay cạnh** chỗ mở tài nguyên, và Go đảm bảo nó chạy dù hàm kết thúc theo cách nào, kể cả khi `panic`.

## Nhiều defer thì chạy theo thứ tự ngược

```go
func main() {
	defer fmt.Println("1")
	defer fmt.Println("2")
	defer fmt.Println("3")
	fmt.Println("đang chạy")
}
```

Kết quả:

```
đang chạy
3
2
1
```

Giống chồng đĩa: đĩa đặt vào sau cùng được lấy ra đầu tiên. Thứ tự này có lý do: thứ được mở sau thường phụ thuộc vào thứ được mở trước, nên phải đóng trước.

```go
db := openDB()
defer db.Close()      // đóng cuối cùng

tx := db.Begin()
defer tx.Rollback()   // đóng trước, khi db vẫn còn mở
```

## Bẫy đầu tiên: tham số được tính ngay lúc defer

```go
func main() {
	x := 1
	defer fmt.Println("x =", x)
	x = 100
}
```

Kết quả là `x = 1`, không phải `100`.

Lúc gặp dòng `defer`, Go **tính giá trị của tham số ngay lập tức** và giữ lại. Chỉ có việc **gọi hàm** là bị hoãn. Giấy nhắc ghi "in ra số 1", không ghi "in ra giá trị x lúc đó".

Muốn lấy giá trị ở thời điểm hàm kết thúc thì bọc vào một hàm không tên:

```go
func main() {
	x := 1
	defer func() {
		fmt.Println("x =", x) // đọc x lúc hàm này thật sự chạy
	}()
	x = 100
}
```

Kết quả: `x = 100`. Hàm không tên này đọc trực tiếp biến `x` bên ngoài (gọi là **closure**), nên nó thấy giá trị mới nhất.

## `defer func() { ... }()` nghĩa là gì

Đây là chỗ nhìn khó hiểu nhất. Tách ra từng phần:

```go
defer func() {
	// ... nhiều dòng code ...
}()
```

- `func() { ... }` là **định nghĩa** một hàm không có tên.
- `()` ở cuối là **gọi** hàm đó.
- `defer` đứng trước: hoãn lời gọi đó tới cuối hàm.

Viết tách ra thì dễ nhìn hơn, và chạy y hệt:

```go
cleanup := func() {
	// ... nhiều dòng code ...
}
defer cleanup()
```

Vì sao cần cách viết này? Vì `defer` chỉ nhận **một lời gọi hàm**. Khi việc dọn dẹp cần nhiều dòng (tạo biến, gọi vài hàm, kiểm tra lỗi), cách duy nhất là gói chúng vào một hàm rồi defer lời gọi hàm đó.

Quên `()` ở cuối thì không biên dịch được: `defer func() {...}` không có `()` là defer một giá trị hàm chứ không phải lời gọi hàm, và Go báo lỗi `expression in defer must be function call`.

## Đọc lại đoạn code ban đầu

Giờ quay lại đoạn code ở đầu bài, đặt trong bối cảnh đầy đủ:

```go
func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	shutdownTracing := initTracing(ctx)
	defer func() {
		flushCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = shutdownTracing(flushCtx)
	}()

	runServer(ctx) // chạy cho tới khi nhận SIGTERM
}
```

Đọc bằng lời: "Khi `main` kết thúc, hãy tắt hệ thống tracing, cho nó tối đa 5 giây để gửi nốt dữ liệu còn lại."

Từng dòng:

**`defer func() { ... }()`**: việc tắt tracing cần ba dòng, nên gói vào hàm không tên như đã giải thích ở trên.

**`context.WithTimeout(context.Background(), 5*time.Second)`**: tạo một context **mới**, tự hết hạn sau 5 giây. Tracing thường gom dữ liệu (span) trong bộ nhớ rồi gửi đi theo lô. Lúc tắt, nó cần gửi nốt phần còn lại, nhưng không được chờ mãi nếu server nhận trace đang chết. 5 giây là giới hạn: gửi được thì tốt, không được thì bỏ.

**Vì sao `context.Background()` mà không dùng `ctx`?** Đây là câu hỏi quan trọng nhất. Lúc đoạn defer này chạy, `main` đang kết thúc **vì** đã nhận `SIGTERM`, tức là `ctx` **đã bị hủy** rồi. Dùng `ctx` đã hủy để gửi dữ liệu thì việc gửi thất bại ngay lập tức, và toàn bộ trace cuối cùng, thường chính là những trace quan trọng nhất để hiểu vì sao service tắt, bị mất. Nên phải tạo một context mới, độc lập, chỉ dùng cho việc dọn dẹp.

Từ Go 1.21 có thêm `context.WithoutCancel(ctx)`: giữ lại các giá trị trong `ctx` (như request id) nhưng không bị hủy theo `ctx`. Với việc shutdown như ở đây, `context.Background()` là đủ.

**`defer cancel()`**: `context.WithTimeout` trả về hàm `cancel` để giải phóng timer bên trong. Phải luôn gọi nó, kể cả khi context đã tự hết hạn; `go vet` sẽ cảnh báo nếu bạn quên. `defer` ở đây nằm **trong** hàm không tên, nên nó chạy khi hàm không tên kết thúc, tức là ngay sau `shutdownTracing` xong, chứ không phải khi `main` kết thúc. Mỗi hàm có danh sách defer riêng của nó.

**`_ = shutdownTracing(flushCtx)`**: `shutdownTracing` trả về `error`. `_ =` là cách nói rõ "tôi biết hàm này trả lỗi và tôi cố ý bỏ qua". Lúc service đang tắt thì cũng không còn làm gì được với lỗi đó. Nếu muốn tử tế hơn thì log ra:

```go
if err := shutdownTracing(flushCtx); err != nil {
	log.Printf("tắt tracing lỗi: %v", err)
}
```

## `go func() { ... }()` và `defer wg.Done()`

Cùng cách viết hàm không tên, nhưng thay `defer` bằng `go`. Đây là đoạn hay gặp ngay cạnh code shutdown ở trên:

```go
var workers sync.WaitGroup
workers.Add(2)

go func() {
	defer workers.Done()
	if err := publisher.Run(ctx); err != nil {
		logger.Error("outbox publisher stopped", "err", err)
	}
}()

go func() {
	defer workers.Done()
	orchestrator.RunWorkers(ctx)
}()

<-ctx.Done()    // chờ SIGTERM
workers.Wait()  // chờ cả 2 worker dừng hẳn rồi mới thoát
```

- **`go func() {...}()`**: `defer` thì hoãn tới cuối hàm, còn `go` thì **chạy ngay trong một goroutine riêng**. `main` đi tiếp xuống dòng dưới mà không chờ goroutine đó.
- **`sync.WaitGroup`** là một bộ đếm. `Add(2)` nghĩa là "có 2 việc chưa xong", `Done()` trừ đi 1, còn `Wait()` đứng chờ tới khi bộ đếm về 0.
- **`Add` phải gọi trước `go`**, không đặt bên trong goroutine. Nếu đặt bên trong, `Wait()` có thể chạy trước khi goroutine kịp `Add`, thấy bộ đếm bằng 0 và cho `main` thoát luôn.
- **`defer workers.Done()`** đảm bảo bộ đếm luôn được trừ, dù worker kết thúc bình thường, trả lỗi hay panic. Nếu gọi `Done()` ở dòng cuối thì chỉ cần một đường `return` sớm bỏ qua nó là `Wait()` treo mãi.

Vì sao phải `Wait()`? Không có nó, `main` return ngay khi nhận SIGTERM và các worker bị giết giữa chừng. Ví dụ outbox publisher đã gửi message đi nhưng chưa kịp đánh dấu "đã gửi" trong DB, lần sau sẽ gửi trùng. `ctx` báo cho worker biết "dừng lại", còn `Wait()` cho chúng thời gian dừng cho sạch.

Hai điều kiện để cơ chế này hoạt động:

- **Worker phải tôn trọng `ctx`**, tức là truyền nó xuống mọi lời gọi DB và HTTP. Worker kẹt ở một query không có `ctx` thì `Wait()` cũng kẹt theo, cho tới khi Kubernetes `SIGKILL`.
- **Worker chết vì lỗi thì đừng chỉ log.** Service vẫn chạy nhưng không còn gì đẩy outbox, message dồn lại mà không ai biết. Cần alert, hoặc hủy `ctx` chung để cả service tắt và được restart.

## Những bẫy hay gặp

### defer trong vòng lặp

```go
for _, path := range files { // 10.000 file
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close() // chỉ chạy khi CẢ HÀM kết thúc
	process(f)
}
```

`defer` gắn với **hàm**, không gắn với vòng lặp. Cả 10.000 file sẽ cùng mở cho tới khi hàm kết thúc, và rất dễ vượt giới hạn số file được mở cùng lúc của hệ điều hành (`too many open files`).

Sửa: tách thân vòng lặp ra một hàm riêng, để `defer` chạy sau mỗi lần lặp:

```go
for _, path := range files {
	if err := processFile(path); err != nil {
		return err
	}
}

func processFile(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close() // đóng ngay khi xử lý xong file này
	return process(f)
}
```

### `os.Exit` và `log.Fatal` bỏ qua mọi defer

```go
func main() {
	defer flushLogs()
	if err := run(); err != nil {
		log.Fatal(err) // gọi os.Exit(1): flushLogs KHÔNG chạy
	}
}
```

`os.Exit` kết thúc chương trình ngay lập tức, không chạy defer nào. `log.Fatal` gọi `os.Exit` bên trong. Đoạn tắt tracing ở trên sẽ không bao giờ chạy nếu ở đâu đó trong `main` có `log.Fatal`.

Cách phổ biến: dồn toàn bộ logic vào một hàm `run()` trả về error, `main` chỉ gọi `run()` rồi mới `os.Exit`:

```go
func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1) // lúc này mọi defer trong run() đã chạy xong
	}
}

func run() error {
	defer flushLogs()
	// ...
	return nil
}
```

### Bỏ qua lỗi của `Close()` khi ghi file

```go
defer f.Close()
```

Với file **đọc**, bỏ qua lỗi `Close` không sao. Nhưng với file **ghi**, dữ liệu có thể chỉ thật sự được ghi xuống đĩa lúc `Close`, và lỗi (đầy đĩa chẳng hạn) chỉ xuất hiện ở đó. Bỏ qua thì hàm báo thành công trong khi file bị thiếu dữ liệu.

Dùng named return value để defer có thể ghi đè lỗi trả về:

```go
func writeReport(path string, data []byte) (err error) {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer func() {
		if cerr := f.Close(); cerr != nil && err == nil {
			err = cerr // gán vào biến err của hàm, giá trị trả về bị đổi
		}
	}()
	_, err = f.Write(data)
	return err
}
```

Đây là chỗ thứ hai mà `defer func() {...}()` thực sự cần thiết: hàm không tên đọc và **sửa** được biến `err` của hàm bên ngoài, kể cả sau khi `return` đã chạy.

### `recover` chỉ hoạt động trong defer

```go
defer func() {
	if r := recover(); r != nil {
		log.Printf("panic: %v", r)
	}
}()
```

Khi có `panic`, Go vẫn chạy các defer trước khi dừng chương trình. `recover()` gọi bên trong một hàm được defer sẽ chặn panic lại. Gọi `recover()` ở chỗ khác thì luôn trả về `nil`. Đây là cách các HTTP server bảo vệ để một request bị panic không làm sập cả process.
