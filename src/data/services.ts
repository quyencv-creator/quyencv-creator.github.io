// TODO: điền BOOKING_URL bằng link Google Calendar Appointment hoặc Cal.com (để trống thì nút Đặt lịch bị ẩn),
// ví dụ https://calendar.app.google/xxxx hoặc https://cal.com/<username>/<event>
export const BOOKING_URL = {
  'system-design': '',
  integration: '',
  mentoring: '',
} as const;

export interface Service {
  slug: keyof typeof BOOKING_URL;
  title: string;
  summary: string;
  audience: string[];
  scope: string[];
  outOfScope: string[];
  price: string;
  duration: string;
  format: string;
  /** Kết quả người dùng nhận được sau buổi, hiện trên trang chủ và trang dịch vụ. */
  outcome: string;
  /** Biểu tượng: tên lớp .lp-icon (mentor, wrench, spark, db, pulse). */
  icon: string;
  faq: { q: string; a: string }[];
}

/** Giá hiển thị: "Contact" nghĩa là báo giá riêng. */
export const priceLabel = (price: string) => (price.trim().toLowerCase() === 'contact' ? 'Liên hệ báo giá' : price);

export const services: Service[] = [
  {
    slug: 'system-design',
    title: 'Tư vấn và review thiết kế hệ thống',
    summary: 'Review kiến trúc backend trước khi xây hoặc khi hệ thống bắt đầu chậm, lỗi, khó mở rộng. Chỉ ra rủi ro và đề xuất hướng sửa theo thứ tự ưu tiên.',
    audience: [
      'Startup hoặc team nhỏ chuẩn bị xây sản phẩm mới, muốn chốt kiến trúc trước khi viết code.',
      'Team có hệ thống Go hoặc Rails đang chậm dần, hay lỗi khi traffic tăng, deploy là lo.',
      'Công ty chuẩn bị cho đợt tăng tải lớn (flash sale, ra mắt) và muốn biết chỗ nào sẽ nghẽn.',
    ],
    scope: [
      'Review kiến trúc tổng thể: tách service hay giữ monolith, ranh giới module, luồng dữ liệu.',
      'Database: schema, index, locking, migration không downtime, khi nào cần read replica hay cache.',
      'Hàng đợi và background job: thiết kế queue, retry, idempotency, outbox.',
      'Độ tin cậy khi lên production: graceful shutdown, health check, timeout, scale API và worker.',
      'Quy trình deploy và vận hành: CI/CD, rollback, observability, alert.',
    ],
    outOfScope: [
      'Viết toàn bộ hệ thống thay cho team (có thể bàn riêng nếu cần).',
      'Cam kết về hiệu năng khi chưa đo trên hệ thống thật.',
    ],
    price: 'Contact',
    duration: 'Buổi 90 phút hoặc gói review 1–2 tuần',
    outcome: 'Tài liệu ghi rõ các rủi ro của hệ thống, mức độ ưu tiên và hướng sửa cụ thể cho từng điểm.',
    icon: 'db',
    format: 'Đọc tài liệu và code trước, sau đó họp online để trao đổi. Gói review có báo cáo bằng văn bản.',
    faq: [
      {
        q: 'Cần chuẩn bị gì trước khi review?',
        a: 'Sơ đồ kiến trúc nếu có, mô tả luồng nghiệp vụ chính, số liệu tải hiện tại, và vấn đề đang gặp. Nếu được, cho quyền đọc repo hoặc các phần code liên quan.',
      },
      {
        q: 'Có ký thỏa thuận bảo mật (NDA) không?',
        a: 'Có. Mình sẵn sàng ký NDA trước khi xem code hoặc tài liệu nội bộ.',
      },
      {
        q: 'Review xong có hỗ trợ triển khai không?',
        a: 'Có thể. Sau khi review, hai bên thống nhất phần nào team tự làm, phần nào cần hỗ trợ thêm.',
      },
      {
        q: 'Thanh toán như thế nào?',
        a: '', // TODO: điền nội dung (để trống thì câu hỏi bị ẩn)
      },
    ],
  },
  {
    slug: 'integration',
    title: 'Tích hợp hệ thống và tích hợp LLM',
    summary: 'Kết nối hệ thống của bạn với bên thứ ba (thanh toán, vận chuyển, ERP, CRM) hoặc đưa LLM vào sản phẩm một cách an toàn, đo được và vận hành được.',
    audience: [
      'Team cần tích hợp cổng thanh toán, hãng vận chuyển, ERP hay hệ thống của đối tác mà không muốn mất dữ liệu hay trùng giao dịch.',
      'Doanh nghiệp muốn thêm chatbot nội bộ, tìm kiếm bằng AI, trích xuất dữ liệu từ tài liệu.',
      'Team đã có bản thử nghiệm LLM nhưng chưa dám đưa lên production.',
    ],
    scope: [
      'Thiết kế tích hợp với API bên ngoài: webhook, retry, idempotency, đối soát, xử lý khi bên kia lỗi.',
      'Đồng bộ dữ liệu giữa các hệ thống: outbox, hàng đợi, xử lý trùng và sai thứ tự.',
      'Tích hợp LLM: RAG trên tài liệu nội bộ, structured output, MCP server cho hệ thống nội bộ.',
      'Eval, tracing, kiểm soát chi phí và rủi ro cho tính năng LLM và AI agent.',
      'Viết service tích hợp bằng Go, hoặc review phần tích hợp team đang làm.',
    ],
    outOfScope: [
      'Huấn luyện model từ đầu.',
      'Tích hợp lách điều khoản sử dụng của bên thứ ba (scrape trái phép, vượt giới hạn API).',
    ],
    price: 'Contact',
    duration: 'Theo dự án',
    outcome: 'Tích hợp chạy ổn trên production, có retry, đối soát, giám sát và tài liệu để team tự duy trì.',
    icon: 'spark',
    format: 'Trao đổi phạm vi trước, báo giá theo dự án. Làm việc qua repo của bạn, họp online theo mốc.',
    faq: [
      {
        q: 'Dữ liệu của công ty có bị gửi ra ngoài khi tích hợp LLM không?',
        a: 'Phụ thuộc vào lựa chọn của bạn: dùng API của nhà cung cấp có cam kết không dùng dữ liệu để huấn luyện, hoặc chạy model trong hạ tầng riêng. Mình sẽ trình bày đánh đổi của từng lựa chọn trước khi làm.',
      },
      {
        q: 'Hệ thống của tôi không viết bằng Go thì sao?',
        a: 'Vẫn được. Service tích hợp có thể viết bằng Go và giao tiếp qua API hoặc hàng đợi, hoặc mình làm việc trực tiếp trên codebase Ruby on Rails.',
      },
      {
        q: 'Thanh toán như thế nào?',
        a: '', // TODO: điền nội dung (để trống thì câu hỏi bị ẩn)
      },
    ],
  },
  {
    slug: 'mentoring',
    title: 'Mentor online 1-1 cho junior dev',
    summary: 'Buổi 1-1 định hướng, review code và gỡ rối kỹ thuật cho developer mới đi làm hoặc đang chuẩn bị đi làm.',
    audience: [
      'Sinh viên năm cuối, fresher đang tìm công việc developer đầu tiên.',
      'Junior dev 0–2 năm kinh nghiệm muốn tiến bộ nhanh hơn.',
      'Người chuyển ngành sang lập trình backend.',
    ],
    scope: [
      'Lộ trình học backend, Go, database, system design cơ bản.',
      'Review code, cấu trúc project, Pull Request theo chuẩn thực tế.',
      'Gỡ rối bug cụ thể bạn đang gặp trong project.',
      'Review CV, GitHub, chuẩn bị và phỏng vấn thử (mock interview).',
      'Kỹ năng làm việc: viết task, ước lượng, giao tiếp trong team, đọc code người khác.',
    ],
    outOfScope: [
      'Làm hộ bài tập, đồ án hoặc bài test tuyển dụng.',
      'Cam kết có việc làm sau khi mentor.',
    ],
    price: 'Contact',
    duration: '60 phút',
    outcome: 'Biết rõ mình cần học gì tiếp, code được review như ở team thật, tự tin hơn khi phỏng vấn.',
    icon: 'mentor',
    format: 'Google Meet, chia sẻ màn hình. Sau buổi có ghi chú tóm tắt và bài tập gợi ý.',
    faq: [
      {
        q: 'Tôi cần chuẩn bị gì trước buổi?',
        a: 'Gửi trước mục tiêu của buổi, link repo hoặc CV (nếu cần review) khi đặt lịch, để buổi tập trung vào đúng vấn đề.',
      },
      {
        q: 'Buổi mentor dùng ngôn ngữ, công nghệ nào?',
        a: 'Thế mạnh là backend với Go, PostgreSQL, Redis, Docker, AWS. Câu hỏi về định hướng, CV và kỹ năng làm việc thì không phụ thuộc ngôn ngữ.',
      },
      {
        q: 'Một buổi có đủ không?',
        a: 'Một buổi phù hợp để giải quyết một vấn đề cụ thể. Nếu muốn theo một lộ trình, gói nhiều buổi sẽ hiệu quả hơn.',
      },
      {
        q: 'Có hỗ trợ giữa các buổi không?',
        a: '', // TODO: điền nội dung (để trống thì câu hỏi bị ẩn)
      },
      {
        q: 'Muốn đổi hoặc huỷ lịch thì sao?',
        a: 'Bạn có thể đổi lịch qua link trong email xác nhận.',
      },
    ],
  },
];
