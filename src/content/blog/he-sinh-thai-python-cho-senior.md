---
title: "Hệ sinh thái Python: những thứ senior cần biết ngoài syntax"
description: Những lỗi Python chỉ lộ ra khi lên production - connection pool cạn vì gunicorn worker, event loop bị chặn, asyncpg vỡ sau pgbouncer, worker phình RAM, Celery chạy task hai lần, container đếm sai CPU. Mỗi case gồm triệu chứng, nguyên nhân và cách sửa.
pubDate: 2026-11-29
tags: [python, backend]
draft: true
---

Viết Python cho đúng syntax thì không khó. Cái khó là những lỗi không nằm trong code bạn viết mà nằm ở cách code đó chạy: process model của app server, connection pool, event loop, broker, container. Những lỗi này không hiện ra lúc chạy ở local, chỉ lộ ra khi có tải thật.

Dưới đây là các case gặp trên hệ thống thật. Mỗi case gồm triệu chứng, nguyên nhân và cách sửa.

## 1. Postgres báo `too many connections` dù traffic không tăng

**Triệu chứng**: deploy thêm vài pod là Postgres bắt đầu từ chối kết nối với lỗi `FATAL: sorry, too many clients already`. Lượng request vẫn như cũ.

**Nguyên nhân**: tính lại số connection có thể mở:

```
pods × gunicorn workers × (pool_size + max_overflow)
  4  ×        8         × (   5      +     10     ) = 480
```

Mỗi gunicorn worker là một process riêng, và mỗi process có một SQLAlchemy engine với pool riêng. `max_connections` mặc định của Postgres là 100. Lỗi này không phải do traffic mà do scale ngang: cứ thêm pod là số connection tối đa nhân lên.

**Sửa**:

- Đặt pgbouncer ở giữa, app trỏ vào pgbouncer.
- Giảm `pool_size` / `max_overflow` cho khớp với số worker thật, đừng để mặc định.
- Coi tổng số connection là một con số phải tính khi cấu hình HPA, giống như CPU và RAM.

## 2. asyncpg lỗi `prepared statement already exists` sau khi thêm pgbouncer

**Triệu chứng**: sửa xong case 1 thì service async bắt đầu lỗi ngẫu nhiên:

```
asyncpg.exceptions.DuplicatePreparedStatementError:
prepared statement "__asyncpg_stmt_a__" already exists
```

**Nguyên nhân**: pgbouncer ở chế độ `transaction` trả connection server về pool sau mỗi transaction. asyncpg mặc định cache prepared statement theo connection, nên lần sau nó gặp một connection server khác đã có statement cùng tên, hoặc không có statement nó tưởng đã có.

**Sửa**: tắt statement cache phía client:

```python
engine = create_async_engine(
    url,
    connect_args={"statement_cache_size": 0, "prepared_statement_cache_size": 0},
    poolclass=NullPool,  # pgbouncer đã pool rồi, không pool thêm lần nữa
)
```

pgbouncer từ bản 1.21 có hỗ trợ prepared statement ở transaction mode (`max_prepared_statements`), nhưng vẫn phải kiểm tra version thực tế đang chạy trên hạ tầng.

## 3. p99 latency của FastAPI tăng vọt khi một API bên ngoài chậm

**Triệu chứng**: một API đối tác chậm từ 200ms lên 5s, và **toàn bộ** endpoint của service chậm theo, kể cả `/health`. Kubernetes thấy health check fail nên restart pod, làm tình hình tệ hơn.

**Nguyên nhân**:

```python
@app.post("/orders")
async def create_order(...):
    resp = requests.post(PARTNER_URL, json=payload)  # sync, chặn event loop
```

Trong `async def`, mọi lời gọi blocking đều chặn event loop. Một worker uvicorn chỉ có một event loop, nên khi một request đứng chờ 5s thì mọi request khác trên worker đó cũng đứng chờ theo.

Điều nhiều người không biết: FastAPI xử lý `def` và `async def` khác nhau. Endpoint `def` thường được đẩy vào threadpool (anyio, mặc định 40 thread), còn `async def` chạy thẳng trên event loop. Vì vậy cùng một đoạn code sync, đặt trong `def` thì chạy ổn, đặt trong `async def` thì gây sự cố cho cả worker.

**Sửa**:

- Dùng `httpx.AsyncClient` (tạo một lần, dùng chung, có `timeout` rõ ràng) cho mọi I/O trong `async def`.
- Code sync không có bản async thì để endpoint là `def`, hoặc bọc bằng `await asyncio.to_thread(...)`.
- Bật ruff rule `ASYNC` để chặn `requests`, `time.sleep`, `open()` trong coroutine ngay từ CI.
- Health check không được phụ thuộc vào dependency bên ngoài.

## 4. `MissingGreenlet` khi chuyển SQLAlchemy sang async

**Triệu chứng**: code chạy ổn ở bản sync, chuyển sang `AsyncSession` thì lỗi:

```
sqlalchemy.exc.MissingGreenlet: greenlet_spawn has not been called;
can't call await_only() here.
```

**Nguyên nhân**: truy cập `order.items` khi relationship đó chưa được load. Ở bản sync, SQLAlchemy lazy load âm thầm bằng một query mới, và đó cũng chính là cách N+1 query lọt vào code mà không ai để ý. Ở bản async thì không thể tự phát I/O ngầm, nên nó báo lỗi luôn.

**Sửa**: load relationship tường minh với `selectinload` / `joinedload`, và đặt `lazy="raise"` trên relationship để bản sync cũng báo lỗi thay vì âm thầm sinh N+1. Lỗi này thực ra có ích, vì nó chỉ ra đúng những chỗ đang có N+1.

## 5. Worker gunicorn phình RAM rồi bị OOMKilled

**Triệu chứng**: RAM mỗi pod tăng dần đều trong vài ngày, tới ngưỡng limit thì bị `OOMKilled`, restart xong lại tăng từ đầu.

**Nguyên nhân**: không phải lúc nào cũng là memory leak. Hay gặp nhất là:

- **Fragmentation**: CPython giữ lại arena đã cấp phát, object được giải phóng nhưng RSS không giảm.
- **Cache không giới hạn**: `@lru_cache` không đặt `maxsize`, hoặc một dict ở cấp module dùng làm cache.
- **`preload_app = True` nhưng copy-on-write không như mong đợi**: fork xong, refcount của object trong mỗi worker thay đổi, làm page bị copy sang worker. Memory "shared" dần thành memory riêng của từng worker.

**Sửa**:

- Đo trước khi sửa: `memray` để xem cấp phát theo stack, `py-spy dump` để xem process đang làm gì mà không cần restart.
- `max_requests = 1000` + `max_requests_jitter = 100` trong gunicorn để worker tự recycle. Đây là cách xử lý triệu chứng chứ không phải chữa gốc, nhưng giữ được hệ thống ổn định trong lúc tìm nguyên nhân.
- Với `preload_app`, gọi `gc.freeze()` trước khi fork để GC không đụng vào object của process cha.

## 6. Container 1 CPU nhưng spawn 65 worker

**Triệu chứng**: pod có limit 1 CPU, chạy chậm bất thường, bị CPU throttling liên tục, RAM cũng cao hơn dự kiến.

**Nguyên nhân**: config gunicorn kinh điển:

```python
workers = multiprocessing.cpu_count() * 2 + 1
```

`cpu_count()` trả về số core của **node** (ví dụ 32), không biết gì về cgroup quota của container. Kết quả là 65 process tranh nhau 1 CPU. `os.process_cpu_count()` (3.13) chỉ tính theo CPU affinity, vẫn không đọc CPU quota.

**Sửa**: cấu hình số worker bằng biến môi trường, set tường minh trong manifest khớp với `resources.limits.cpu`. Không để app tự đoán.

## 7. Pod không shutdown sạch, request bị cắt khi deploy

**Triệu chứng**: mỗi lần rolling deploy có một nhóm request bị lỗi 502, và pod mất đúng 30 giây mới tắt.

**Nguyên nhân**:

```dockerfile
CMD uvicorn app.main:app --host 0.0.0.0   # shell form
```

Shell form chạy qua `/bin/sh -c`, nên PID 1 là shell chứ không phải uvicorn. `SIGTERM` của Kubernetes gửi tới shell, shell không chuyển tiếp cho uvicorn. Hết `terminationGracePeriodSeconds` thì pod bị `SIGKILL`, request đang dở bị cắt ngang.

**Sửa**: dùng exec form `CMD ["uvicorn", ...]`, hoặc dùng `tini` làm init. Thêm `preStop` sleep vài giây để endpoint kịp bị gỡ khỏi Service trước khi app ngừng nhận request.

## 8. Celery chạy một task hai lần

**Triệu chứng**: email gửi hai lần, trừ tiền hai lần, chỉ với những task chạy lâu hoặc task có `countdown` / `eta` dài.

**Nguyên nhân**: với Redis/SQS làm broker, message chưa được ack sau `visibility_timeout` (Redis mặc định 1 giờ) sẽ được giao lại cho worker khác. Task có `eta` 2 giờ, hoặc task chạy quá lâu với `acks_late=True`, sẽ bị chạy lại trong khi lần đầu vẫn đang chạy hoặc đang chờ.

Ngoài ra, `worker_prefetch_multiplier` mặc định là 4: một worker giữ sẵn 4 task, trong khi các worker khác ngồi không, còn task bị giữ thì nằm chờ sau một task chạy lâu.

**Sửa**:

- Task phải **idempotent**: dùng idempotency key, unique constraint trong DB, đừng chỉ tin vào broker.
- Không dùng `eta` dài cho lịch hẹn, lưu lịch vào DB và để scheduler quét.
- Task dài: `acks_late=True` + `worker_prefetch_multiplier=1`, và `visibility_timeout` lớn hơn thời gian chạy tối đa của task.

## 9. `request_id` biến mất khỏi log ở một số đoạn code

**Triệu chứng**: log có `request_id` gắn qua `contextvars`, nhưng các dòng log trong đoạn xử lý nặng lại không có, nên không trace được.

**Nguyên nhân**: đoạn đó chạy qua `loop.run_in_executor(executor, fn)`. Hàm này **không** copy context sang thread. Trong khi `asyncio.to_thread` thì có copy. Hai API trông gần như nhau nhưng hành vi khác nhau.

Còn nếu dùng `threading.local` để lưu request_id trong app async thì sai ngay từ đầu, vì nhiều request chạy xen kẽ trên cùng một thread.

**Sửa**: dùng `asyncio.to_thread`, hoặc `contextvars.copy_context().run(fn)` khi bắt buộc phải dùng executor riêng.

## 10. Build lại image cũ, production vỡ dù không đổi dòng code nào

**Triệu chứng**: rebuild một service ổn định suốt nửa năm để vá CVE ở base image, và service lỗi khi start.

**Nguyên nhân**: `requirements.txt` chỉ pin dependency trực tiếp, còn dependency bắc cầu thì không. Các ví dụ hay gặp:

- `urllib3` 2.x đòi OpenSSL 1.1.1+, nên vỡ trên image cũ build với OpenSSL 1.0.
- `bcrypt` 4.1 đổi cấu trúc module, làm `passlib` in lỗi `module 'bcrypt' has no attribute '__about__'`.
- `numpy` 2.0 làm vỡ các package có C extension build với numpy 1.x.

**Sửa**: application phải có lockfile chứa **mọi** dependency kèm hash (`uv.lock`, `poetry.lock`, hoặc `pip-compile --generate-hashes`), và build với `uv sync --frozen`. Library thì ngược lại, chỉ khai báo range và không pin cứng. Lẫn hai cách này là nguồn gốc của rất nhiều sự cố.

Dự án mới hiện nên dùng **uv** (thay pip, pip-tools, pyenv, pipx, virtualenv bằng một binary, cài nhanh hơn nhiều) và **ruff** (thay flake8, isort, black, pyupgrade). Lý do không chỉ là tốc độ: cả team dùng một tool và một lockfile, nên không còn tình trạng máy dev và CI resolve ra hai bộ version khác nhau.

## 11. Migrate Pydantic v1 → v2: test xanh, production đỏ

**Triệu chứng**: test pass hết, lên production thì webhook từ đối tác bị reject với lỗi `422`.

**Nguyên nhân**: v2 bỏ nhiều kiểu coercion ngầm mà v1 làm. Ví dụ field `str` nhận `123` (int): v1 tự chuyển thành `"123"`, v2 báo lỗi. Test dùng fixture do mình viết nên luôn đúng kiểu, còn dữ liệu đối tác gửi thì không.

**Sửa**: trước khi migrate, lấy một lượng payload thật (đã ẩn dữ liệu nhạy cảm) để làm test case. Field nào đối tác gửi lộn xộn thì khai báo tường minh bằng `BeforeValidator` hoặc `coerce_numbers_to_str`, thay vì trông vào hành vi mặc định.

## 12. So sánh datetime báo lỗi, hoặc tệ hơn là không báo lỗi

**Triệu chứng**: `TypeError: can't compare offset-naive and offset-aware datetimes` ở một số chỗ. Còn những chỗ không lỗi thì báo cáo theo ngày bị lệch 7 tiếng.

**Nguyên nhân**: code dùng lẫn `datetime.utcnow()` (naive, đã deprecated từ 3.12) với `datetime.now(timezone.utc)` (aware), và driver DB trả về kiểu tùy theo cột là `timestamp` hay `timestamptz`.

**Sửa**: quy ước toàn hệ thống: chỉ dùng datetime aware ở UTC, cột DB là `timestamptz`, chỉ chuyển sang `Asia/Ho_Chi_Minh` (qua `zoneinfo`) ở tầng hiển thị. Bật ruff rule `DTZ` để chặn `utcnow()` và `datetime.now()` không có tz.
