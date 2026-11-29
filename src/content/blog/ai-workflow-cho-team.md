---
title: "Thiết lập AI workflow cho team: từ rule file tới CI/CD"
description: "Mỗi người dùng AI một kiểu thì team nhận về code không nhất quán, quy ước bị lặp lại trong từng prompt, secret có nguy cơ lộ, và PR to tới mức không ai review nổi. Cách đưa AI vào quy trình của team như một phần của repo: rule file dùng chung (AGENTS.md, CLAUDE.md, Copilot, Cursor), lệnh dùng chung, rào chắn trên máy dev, PR template, kiểm tra trong CI, AI review tự động, đo lường và lộ trình triển khai."
pubDate: 2026-11-29
draft: true
tags: [ai, devops, backend]
---

Một team năm người, năm cách dùng AI. Người dùng Cursor, người dùng Claude Code, người dùng Copilot, người dán code vào chatbot. Mỗi người tự gõ lại trong prompt những quy ước của dự án: "dùng pgx chứ đừng dùng database/sql", "lỗi phải wrap bằng `fmt.Errorf`", "đừng sửa file migration cũ". Có người nhớ, có người quên. Kết quả là một codebase mà nhìn vào là biết đoạn nào do công cụ nào viết.

Vấn đề không nằm ở công cụ. Vấn đề là **AI đang được dùng như thói quen cá nhân, không phải một phần của quy trình team**. Bài này đi qua cách biến nó thành quy trình: mọi thứ nằm trong repo, được review như code, và được kiểm tra tự động trong CI.

Thông tin về tính năng của từng công cụ được dẫn từ tài liệu chính thức hoặc nguồn có ghi ở cuối bài. Các công cụ này thay đổi rất nhanh, nên hãy kiểm tra lại tài liệu trước khi áp dụng.

## Nguyên tắc: cấu hình AI là một phần của repo

Mọi thứ định hình cách AI làm việc với codebase (quy ước, lệnh, quyền, kiểm tra) nên:

- **Nằm trong repo**, không nằm trong cài đặt cá nhân của từng người.
- **Được review qua PR** như code, vì một dòng sai trong rule file sẽ được AI làm theo một cách rất tự tin, ở mọi lần.
- **Được kiểm tra bằng máy** ở những chỗ quan trọng, vì AI (và con người) không phải lúc nào cũng làm theo hướng dẫn.

Nghe hiển nhiên, nhưng phần lớn team mình thấy đều đang làm ngược lại: mỗi người một bộ prompt riêng trong đầu.

## Tầng 1: Rule file, một nguồn sự thật

Rule file là file văn bản mà agent đọc khi bắt đầu làm việc với repo, chứa những gì một người mới vào team cần biết. Mỗi công cụ có tên file riêng:

| Công cụ | File | Ghi chú |
|---|---|---|
| Chuẩn chung | `AGENTS.md` | Markdown thuần, không có schema bắt buộc. Được nhiều công cụ hỗ trợ; có thể đặt thêm file con trong thư mục con, file gần nhất được ưu tiên. |
| Claude Code | `CLAUDE.md` | Theo tài liệu của Claude Code, nếu repo đã có `AGENTS.md` thì Claude Code cũng đọc được. Có `CLAUDE.local.md` cho ghi chú cá nhân, thường đưa vào `.gitignore`. |
| GitHub Copilot | `.github/copilot-instructions.md` | Cho cả repo. Thêm các file `.github/instructions/*.instructions.md` với `applyTo` để áp dụng theo đường dẫn. Một số tính năng của Copilot cũng đọc `AGENTS.md`. |
| Cursor | `.cursor/rules/*.mdc` | Mỗi file có frontmatter `description`, `globs`, `alwaysApply`. File `.md` thường trong thư mục này bị bỏ qua; muốn dùng markdown thuần thì dùng `AGENTS.md`. |

### Chiến lược cho team dùng nhiều công cụ

Đừng viết cùng một quy ước ở bốn nơi, vì sớm muộn bốn bản sẽ lệch nhau. Cách mình đề xuất:

- **`AGENTS.md` ở gốc repo là nguồn sự thật duy nhất.**
- **File riêng của từng công cụ chỉ chứa phần đặc thù** của công cụ đó, hoặc chỉ dẫn ngắn: "Đọc và tuân theo AGENTS.md".
- **Quy ước riêng cho từng phần** của repo (ví dụ thư mục `migrations/`, thư mục `web/`) đặt trong `AGENTS.md` con ở thư mục đó, hoặc dùng cơ chế theo đường dẫn của từng công cụ.

### Viết gì trong rule file?

Một rule file tốt ngắn, cụ thể, và chỉ chứa những gì **không tự suy ra được từ code**. Ví dụ cho một Go service:

````markdown
# AGENTS.md

## Dự án
API đặt hàng viết bằng Go 1.24, PostgreSQL 16, Redis. Kiến trúc: handler -> service -> repository.
Chi tiết kiến trúc: docs/architecture.md

## Lệnh
- Build: `make build`
- Test nhanh: `go test -race ./...`
- Test với database: `make test-integration` (cần `docker compose up -d db`)
- Lint: `golangci-lint run`
- Một thay đổi chỉ coi là xong khi cả ba lệnh test nhanh, test integration và lint đều qua.

## Quy ước
- Truy cập database qua `pgx/v5`, không dùng `database/sql`.
- Lỗi wrap bằng `fmt.Errorf("...: %w", err)`, không nuốt lỗi.
- Mọi lời gọi ra ngoài phải có context và timeout.
- Không đặt lời gọi HTTP bên trong transaction.

## Không được làm
- Không sửa file migration đã merge; tạo migration mới.
- Không đọc, không in ra nội dung file `.env` hay bất kỳ secret nào.
- Không thêm dependency mới mà không ghi lý do trong mô tả PR.
- Không sửa assertion của test cũ để test pass; nếu test sai, giải thích trong PR.
````

Vài nguyên tắc khi viết:

- **Lệnh chạy được, copy dán là chạy.** Agent sẽ chạy đúng những lệnh này để kiểm tra công việc của nó.
- **Quy tắc cụ thể, kiểm tra được.** "Viết code sạch" vô dụng. "Không đặt lời gọi HTTP trong transaction" thì làm theo và kiểm tra được.
- **Trỏ tới tài liệu thay vì chép lại.** Rule file dài thì tốn context và dễ lỗi thời.
- **Giữ nó cập nhật.** Một quy tắc lỗi thời sẽ được làm theo tự tin y như quy tắc đúng.

Danh sách "Không được làm" ở trên có lý do: đó là những lỗi đặc trưng khi để AI viết code, mình đã phân tích trong bài [code review thời AI](/blog/code-review-thoi-ai/).

## Tầng 2: Lệnh và quy trình dùng chung

Những việc team làm lặp đi lặp lại (tạo migration, viết test cho một handler, review một PR theo checklist) nên được đóng gói thành lệnh dùng chung, thay vì mỗi người tự nghĩ prompt.

Ví dụ với Claude Code, lệnh tuỳ chỉnh là các file markdown trong thư mục `.claude/commands/` của repo; tài liệu mới hơn của Claude Code hướng tới "skills" cho nhu cầu tương tự. Một lệnh review dùng chung:

````markdown
<!-- .claude/commands/review.md -->
Review thay đổi trên nhánh hiện tại so với main. Kiểm tra theo thứ tự:
1. Có giải đúng vấn đề trong mô tả PR không.
2. Lỗi có bị nuốt im lặng không (catch rồi trả giá trị mặc định).
3. Test cũ có bị sửa assertion không; nếu có, lý do là gì.
4. Endpoint mới có kiểm tra phân quyền không.
5. Có query trong vòng lặp, có lời gọi ra ngoài thiếu timeout không.
Chỉ báo vấn đề có bằng chứng trong diff, kèm file và dòng.
````

Giá trị của lệnh dùng chung không nằm ở việc tiết kiệm vài dòng gõ, mà ở chỗ **cả team review theo cùng một tiêu chuẩn**, và tiêu chuẩn đó được cải tiến qua PR như mọi thứ khác.

## Tầng 3: Rào chắn trên máy dev

Rule file là lời dặn, không phải rào chắn. AI có thể không làm theo, và con người cũng vậy. Những thứ quan trọng cần được **chặn bằng cơ chế**, không chỉ bằng lời.

**Quyền của agent.** Các công cụ agent cho phép cấu hình agent được làm gì. Ví dụ Claude Code có `.claude/settings.json` commit vào repo để cả team dùng chung (còn `.claude/settings.local.json` là cài đặt cá nhân), và tài liệu của Claude Code có hướng dẫn chặn đọc các file như `.env` bằng quy tắc `permissions.deny`:

```json
{
  "permissions": {
    "deny": ["Read(./.env)", "Read(./.env.*)", "Read(./secrets/**)"]
  }
}
```

Cú pháp chính xác của quy tắc có thể thay đổi theo phiên bản, nên kiểm tra tài liệu settings của công cụ bạn dùng.

**Hook.** Một số công cụ cho phép chạy script ở các thời điểm trong phiên làm việc của agent, ví dụ chạy formatter sau mỗi lần sửa file, hoặc chặn một lệnh nguy hiểm trước khi chạy. Đây là cách biến "nhớ chạy gofmt" thành điều luôn xảy ra.

**Git hook độc lập với công cụ AI.** Lớp quan trọng nhất, vì nó áp dụng cho mọi người và mọi công cụ: formatter, linter và quét secret chạy trước khi commit. Một công cụ quét secret ở pre-commit bắt được khoá API trước khi nó vào lịch sử git, bất kể ai (hay cái gì) đã viết ra nó.

**Secret không nằm trong repo.** Đây là nền tảng của mọi thứ ở trên. Nếu repo không chứa secret, thì dù agent đọc toàn bộ repo cũng không có gì để lộ. Mình đã viết kỹ về chuyện này trong bài [ngân hàng dùng AI mà không lộ source code](/blog/ngan-hang-dung-ai-khong-lo-source-code/).

## Tầng 4: PR, nơi con người vẫn chịu trách nhiệm

Khi AI viết nhiều code hơn, PR là chỗ cuối cùng có người hiểu code trước khi nó lên production. Vài điều chỉnh nhỏ trong quy trình PR:

**PR template có mục kiểm chứng:**

```markdown
## Vì sao
## Thay đổi gì
## Đã kiểm chứng thế nào
- [ ] Test mới / test đã có cho hành vi thay đổi
- [ ] Đã chạy thử luồng chính bằng tay
## Chỗ cần review kỹ
## Có dùng AI không, cho phần nào
```

Mục "có dùng AI không" không phải để phán xét. Nó giúp reviewer biết nên nhìn kỹ những loại lỗi nào.

**Giới hạn kích thước PR.** AI viết được 2.000 dòng trong một lần, nhưng không ai review nổi 2.000 dòng. Quy định kích thước tối đa, và tách PR lớn.

**Người mở PR là tác giả của mọi dòng**, bất kể ai gõ ra. Đây là quy tắc quan trọng nhất, mình đã viết kỹ trong bài [code review thời AI](/blog/code-review-thoi-ai/).

## Tầng 5: CI/CD, kiểm tra như nhau cho mọi code

CI không quan tâm code do ai viết. Nó chỉ kiểm tra code có đạt chuẩn không. Đó chính là điều làm nó trở thành lớp bảo vệ đáng tin nhất khi dùng AI.

### Những kiểm tra bắt buộc

```yaml
name: ci
on: [pull_request]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-go@v5
        with: { go-version: "1.24" }
      - run: go vet ./...
      - run: go test -race ./...
      - run: go test -race -tags=integration ./...   # với database dựng trong CI
      # + lint, quét secret, kiểm tra dependency mới
```

Những thứ này đáng có từ trước khi có AI. Khi có AI thì chúng thành bắt buộc, vì lượng code tăng mà khả năng đọc của con người thì không. Đặc biệt:

- **Integration test với database thật**, vì code AI viết thường đúng với dữ liệu giả và sai với hệ thống thật. Xem bài [các loại test trong Go](/blog/cac-loai-test-trong-go/).
- **Quét secret và kiểm tra dependency mới**, vì AI có thể gợi ý package có tên nghe hợp lý nhưng không phải thứ bạn nghĩ.
- **`-race`** cho mọi lần chạy test.

### AI review tự động trong CI

Một bước bổ sung là để AI review mỗi PR ngay trong CI. Ví dụ với Claude Code, Anthropic có GitHub Action `anthropics/claude-code-action`: theo tài liệu, có thể chạy review khi PR được mở hoặc cập nhật, tuỳ chỉnh nội dung review bằng prompt, hoặc gọi `@claude` trong comment để yêu cầu nó làm việc. Một workflow review có dạng:

```yaml
name: ai-review
on:
  pull_request:
    types: [opened, synchronize]
permissions:
  contents: read
  pull-requests: write   # cần quyền ghi để đăng comment review
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: anthropics/claude-code-action@v1
        with:
          anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}
          prompt: |
            Review PR này theo .claude/commands/review.md.
            Chỉ báo vấn đề có bằng chứng trong diff.
```

Tên các tham số đầu vào có thể thay đổi giữa các phiên bản, nên hãy đối chiếu với README của action trước khi dùng. Workflow này mình chưa chạy thử.

Vài điều cần lưu ý khi đưa AI review vào CI:

- **AI review là lượt soát đầu tiên, không phải cổng duyệt.** Không để kết quả của nó tự chặn hay tự cho phép merge; người bấm approve vẫn là người.
- **Quyền.** Một hướng dẫn cộng đồng lưu ý workflow mặc định khi cài có thể chỉ cấp quyền đọc PR, khiến bot không đăng được comment. Ngược lại, đừng cấp nhiều quyền hơn mức cần.
- **PR từ fork và đầu vào không tin cậy.** Nội dung PR, comment, mô tả có thể chứa chỉ dẫn cài cắm nhằm điều khiển agent. Đọc kỹ khuyến nghị bảo mật của action cho trường hợp này, và cân nhắc không chạy agent có quyền ghi trên PR từ fork.
- **Chi phí.** Mỗi lần review tốn token, và chạy trên runner của GitHub Actions thì tốn cả phút chạy. Với repo nhiều PR, chi phí không nhỏ.
- **Nhiễu.** Nếu bot comment hai mươi góp ý mỗi PR, sau một tuần không ai đọc nữa. Viết prompt để nó chỉ báo những gì có bằng chứng, và điều chỉnh dần.

## Tầng 6: Đo lường

Đừng đo số token đã dùng hay phần trăm code do AI viết. Như mình đã viết trong bài [AI viết code mà không ai đọc nổi](/blog/ai-viet-code-dev-lam-gi/), đo như vậy chỉ khuyến khích dùng AI nhiều hơn, không khuyến khích làm đúng hơn.

Những thứ đáng đo:

- **Thời gian từ lúc bắt đầu tới lúc lên production** của một thay đổi.
- **Tỉ lệ revert và hotfix** sau khi merge.
- **Số sự cố production** và nguyên nhân có liên quan tới code thiếu kiểm chứng không.
- **Thời gian chờ review.** Nếu AI làm viết code nhanh hơn mà PR nằm chờ lâu hơn, điểm nghẽn đã chuyển sang review.

## Triển khai thế nào?

Đừng áp cho cả công ty trong một ngày. Một lộ trình nhỏ:

1. **Thí điểm hai tuần với một team.** Viết `AGENTS.md` đầu tiên, cấu hình quyền cơ bản, thêm quét secret vào pre-commit và CI.
2. **Mỗi lỗi của AI là một cải tiến.** Khi AI làm sai một điều, hỏi: nên thêm một dòng vào rule file, hay thêm một kiểm tra tự động? Kiểm tra tự động tốt hơn, vì nó không phụ thuộc vào việc AI có đọc hay không.
3. **Retro sau hai tuần.** Rule nào hữu ích, rule nào bị phớt lờ, kiểm tra nào bắt được lỗi, kiểm tra nào chỉ gây phiền.
4. **Mở rộng dần,** kèm một người phụ trách giữ cho rule file và lệnh dùng chung luôn cập nhật.

## Những sai lầm hay gặp

- **Rule file dài hàng nghìn dòng.** Tốn context, mâu thuẫn với chính nó, và chẳng ai bảo trì. Ngắn và cụ thể tốt hơn.
- **Tin rằng rule file là rào chắn.** Nó là lời dặn. Những gì quan trọng phải được chặn bằng quyền, hook và CI.
- **Mỗi công cụ một bộ quy ước riêng,** lệch nhau theo thời gian.
- **Để AI review thay cho người.** Nó soát lỗi giỏi, nhưng không chịu trách nhiệm.
- **Không cập nhật.** Quy ước của team thay đổi, rule file thì không. Agent tiếp tục làm theo quy ước cũ một cách rất tự tin.

## Nguồn

- AGENTS.md: [agents.md](https://agents.md/), [InfoQ: AGENTS.md](https://infoq.com/news/2025/08/agents-md/)
- Claude Code: [Thư mục .claude](https://code.claude.com/docs/en/claude-directory), [Settings](https://docs.claude.com/en/docs/claude-code/settings), [Configuration](https://code.claude.com/docs/en/configuration), [GitHub Actions](https://code.claude.com/docs/en/github-actions), [Claude Code GitHub Actions playbook (cộng đồng)](https://ao92265.github.io/claude-code-playbook/docs/github-actions/)
- GitHub Copilot: [Custom instructions](https://docs.github.com/en/copilot/concepts/prompting-and-context/custom-instructions), [Adding repository custom instructions](https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions)
- Cursor: [Rules](https://cursor.com/docs/context/rules)
