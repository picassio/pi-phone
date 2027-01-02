[English](README.md) | [简体中文](README.zh-CN.md) | Tiếng Việt

> Bản tiếng Việt của [README.md](README.md). Bản tiếng Anh là bản gốc; phần chi tiết tính năng chỉ có bằng tiếng Anh, trong
> [docs/features.md](docs/features.md). Cách dùng từ theo [web/i18n/vi.glossary.md](web/i18n/vi.glossary.md).

# pi-phone

pi-phone chạy coding agent [Pi](https://github.com/earendil-works/pi) trên điện thoại Android, gói trong một ứng dụng.
Ứng dụng mang theo userland Linux riêng (Node.js, bash, git, gh, ssh, ripgrep, fd, npm), chạy Pi trên
[Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable) và hiển thị giao diện web cho di động trong
WebView. Không cần Termux, laptop hay máy ảo trên cloud.

> **Tình trạng:** dự án cá nhân, phát triển và thử trên Galaxy Z Fold 8 (Android 17). Chỉ cài thủ công (sideload; nhắm
> Android SDK 28, xem [DESIGN.md](DESIGN.md)). Vẫn còn chỗ chưa hoàn thiện.

<p align="center">
  <img src="docs/images/phone-sessions.png" width="250" alt="Danh sách phiên trên điện thoại">
  <img src="docs/images/phone-session.png" width="250" alt="Một phiên: Pi đã chạy lệnh, ghi một tệp, và trả lời bằng mã và một bảng">
  <img src="docs/images/phone-approval.png" width="250" alt="Pi hỏi trước khi đổi một cài đặt: thẻ phê duyệt với Từ chối và Cho phép">
</p>
<p align="center">
  <img src="docs/images/desktop-session.png" width="760" alt="Trên màn hình rộng: danh sách phiên bên cạnh câu trả lời có sơ đồ Mermaid và một bảng">
</p>

<sub>Ảnh chụp từ ứng dụng demo với mô hình chạy theo kịch bản (`scripts/readme-shots.ts`): không có phiên, tài khoản hay
dự án thật.</sub>

## Tính năng

Mỗi dòng dẫn tới mục tương ứng trong [docs/features.md](docs/features.md) (tiếng Anh), nơi có chi tiết và tên cài đặt.

### Phiên
- Phiên, subagent và lệnh gọi công cụ được ghi lại ngay khi chạy. Tắt hoặc cập nhật ứng dụng giữa chừng, công việc
  vẫn tiếp tục từ chỗ dừng. [Phiên bền vững](docs/features.md#durable-sessions-and-notifications)
- Thông báo và bong bóng nổi cho thấy từng phiên đang làm gì, từ bất kỳ ứng dụng nào; thẻ đang chờ duyệt được ghim ở
  đầu phiên. Thẻ đã được trả lời ở tab khác, được hỏi lại, hết giờ hay bị dừng thì không nhận câu trả lời thứ hai: tab
  nói rõ vì sao ("Tuan đã trả lời rồi", "Tuan đã dừng phiên"). [Thông báo](docs/features.md#durable-sessions-and-notifications)
- Danh sách phiên có chế độ Ưu tiên, Gần đây, nhóm thư mục, và tự xếp gọn các phiên nhàn rỗi.
  [Danh sách phiên](docs/features.md#the-session-list)
- `/review` giao cho một subagent chỉ đọc review thay đổi hoặc một pull request GitHub; `/better` viết lại prompt dựa
  trên mã thật trong dự án. [Review mã](docs/features.md#code-review)
- Mỗi phiên có thể chạy prompt hệ thống riêng, hoặc một prompt đã lưu trong Cài đặt › Prompt hệ thống.
  [Prompt hệ thống](docs/features.md#system-prompts)

### Subagent, ngữ cảnh và chi phí
- Subagent chạy trên mô hình được chọn, báo bước đang làm và số phút còn lại, và có thể làm trong git worktree riêng.
  [Subagent](docs/features.md#subagents-compaction-and-the-prompt-cache)
- Một subagent có thể tách thành phiên riêng, giữ toàn bộ lịch sử (menu của nó › **Tách thành phiên riêng**, hoặc
  `session_fork` của Pi). [Các phiên khác](docs/features.md#plan-mode-schedules-and-other-sessions)
- Nén ngữ cảnh ở mức phần trăm tự đặt; `compact_self` trước khi chờ lâu; prompt cache 1 giờ; giữ cache 5 phút còn
  ấm trong lúc công cụ chạy lâu. [Nén và cache](docs/features.md#subagents-compaction-and-the-prompt-cache)
- Total Recall: sau khi nén, Pi tìm và đọc lại tin nhắn gốc của phiên (`transcript_search`, `transcript_read`), và bản
  tóm tắt dẫn nguồn bằng `e#id`, bấm vào là mở tin nhắn đó. [Nén và cache](docs/features.md#subagents-compaction-and-the-prompt-cache)
- Chi tiêu theo người và theo phiên, có hạn mức. Mức dùng gói của tài khoản Claude, Codex, Copilot, Google Antigravity,
  và mức dùng tuần của đăng nhập xAI. [Chi tiêu và mức dùng](docs/features.md#models-providers-and-spend)

### Mô hình và công cụ
- Claude Pro/Max (có Opus 5.6 và Sonnet 5.6), Codex, Copilot, OpenRouter, khóa API, nhiều tài khoản cho mỗi nhà cung
  cấp, và máy chủ tương thích OpenAI tự dựng, cả mô hình ra quyết định và mô hình tạo ảnh của nó. Lượt chạy chạm hạn mức gói thì chờ tới lúc reset hoặc chuyển sang tài khoản khác.
  [Nhà cung cấp](docs/features.md#models-providers-and-spend)
- Tự chịu rủi ro: Google Antigravity (không gửi gì cho tới khi đăng nhập), và Gemini qua tài khoản Google riêng (tắt
  mặc định, `webauth.providers`). [Antigravity và tài khoản web](docs/features.md#models-providers-and-spend)
- `bash`, `read`, `write`, `edit` và script `codemode` (mỗi script tối đa 200 lệnh gọi công cụ và 20 lần xin duyệt).
  [Công cụ](docs/features.md#tools-codemode-and-pictures)
- Máy chủ MCP, chạy cục bộ hoặc qua HTTP có OAuth. [Máy chủ MCP](docs/features.md#mcp-servers)
- Skill và lệnh slash riêng, lưu trong thư viện, ghim vào một phiên, một bảng hoặc mọi phiên.
  [Skill và lệnh](docs/features.md#skills-and-slash-commands)

### Lập kế hoạch và các phiên khác
- Chế độ Kế hoạch, biểu mẫu hỏi đáp, lịch hẹn (khung giờ, tạm dừng; việc đến hạn lúc máy ngủ được gửi khi máy thức) và
  theo dõi GitHub Actions; kết quả của chúng và câu trả lời đến sau vào ngay lượt Pi đang chạy, hoặc chờ đến khi lượt
  xong (Menu › Báo cáo khi Pi đang làm); quá hai mục, các lượt chạy đang theo dõi và tin nhắn đang chờ gộp lại mỗi loại
  một dòng trên ô nhập tin. [Kế hoạch và lịch hẹn](docs/features.md#plan-mode-schedules-and-other-sessions)
- Pi đọc, mở và nhắn tin cho các phiên khác (phiên nó mở, hoặc phiên chạy task nó giao, tự trả lời lại cho nó), và tìm
  trong mọi phiên cũ qua chỉ mục từ.
  [Các phiên khác](docs/features.md#plan-mode-schedules-and-other-sessions)
- Việc chạy nền giữ một bản ghi kèm phần cuối output (cài tool lên máy, Stop, lượt học site, làm video, theo dõi CI):
  việc nào bị một lần khởi động lại cắt ngang thì Pi được báo một lần, kèm chỗ nó dừng (`machine_tools status`,
  `site_learn` hoặc `video_generate` kế tiếp). Đang chạy hiện các việc đang chạy, trực tiếp với các dòng cuối, và các việc
  bị khởi động lại cắt ngang; Pi liệt kê chúng bằng `jobs`.
- Lưới (đi kèm pi-phone, tắt cho tới khi bạn bật): các phiên bạn đặt lên thành thẻ lớn trên một mặt phẳng vô hạn, như của
  Kurowire: mỗi thẻ có cuộc trò chuyện đang diễn ra và ô nhắn tin ngay trong thẻ, đầu thẻ có mặt Kuro, vai trò, model và
  trạng thái; các subagent của một phiên gom thành một ô (cell) nhiều dòng; mỗi bảng một lưới và một lưới cho phần còn lại;
  đường nối các phiên liên quan (kéo từ chấm trên cạnh thẻ để vẽ) và tin nhắn chạy dọc theo, vẽ như Kurowire: đi vòng quanh
  thẻ, các đường cùng cạnh chạy song song, góc bo tròn, dày hơn khi thu nhỏ, một vòng tròn ở đầu người dẫn; màu như Kurowire:
  viền và nhãn trạng thái của thẻ sáng theo trạng thái (đang chạy và đang chờ xanh cyan, xong xanh lá, lỗi đỏ; port từ code của Kurowire), thẻ
  chính có nền pha màu, đường đang mang việc sáng lên kèm tên việc trên đường, rồi "Đã trả lời: …" màu xanh lá; thanh công cụ (chọn, kéo, +
  Agent, ghi chú, nối, xếp gọn); kéo, chụm để thu phóng, giữ thẻ để dời, chạm để đưa thẻ lại gần (thu nhỏ thì là thẻ gọn). Trên điện thoại, như Kurowire 0.18: chạm là thẻ mở ra cả màn hình (phóng ra từ chính thẻ đó), vuốt sang thẻ kế bên theo thứ tự của lưới (từng hàng từ trái sang, thành viên của một cell ở chỗ của cell, ghi chú sau cùng), nút back của điện thoại đưa về bản đồ đúng chỗ cũ, chữ gõ dở vẫn nằm lại với từng thẻ; "N cho bạn" ở chân màn hình, chỗ ngón cái, đếm ai đang hỏi bạn, ai lỗi và câu trả lời chưa xem, bấm là vào thẻ đầu tiên, rồi "Tiếp: … ›" trên ô gõ dẫn đi vòng qua những thẻ còn lại; mọi hộp của lưới (thêm phiên, cài đặt, sector, phiên mới) trồi lên từ dưới, nút chính ở chân, phía trên bàn phím, back hay kéo xuống là đóng. Giữ ngón trên chỗ trống để mở phiên mới hay tạo
  ghi chú (một trang trong Tài liệu); "Nối với…" vẽ đường để tin của một phiên đi theo và câu trả lời quay về đúng một lần
  (xanh dương khi đi, xanh lá khi đã trả lời; cắt đường, rút tin); Dừng, Lưu trữ và Gỡ khỏi lưới đều nói trước cái gì
  sẽ mất; có Activity, lịch và câu hỏi của Pi ngay trên thẻ. Nhờ Pi sắp lưới: đặt một phiên lên cùng các phiên liên quan,
  xếp hàng thẻ, xếp gọn, vẽ hay cắt đường nối (không bao giờ vẽ lại đường bạn đã cắt); thẻ trượt tới chỗ mới, thông báo
  có Hoàn tác. Xếp gọn chỉ theo các đường nối bền (không tính tin nhắn mấy phút gần đây hay đường của ghi chú), bắt đầu từ
  thẻ chính và phiên chính của các bảng; mỗi sector xếp riêng trong khung của nó, các khung nằm cạnh nhau. Phiên sinh ra từ một thẻ (nhánh rẽ, phiên nó bắt đầu, task nó chạy, phiên công việc của bảng) tự vào lưới đó cạnh thẻ
  (ba thẻ bên phải, ba bên trái, canh giữa theo thẻ đó, rồi một cột xa hơn; không bao giờ ngay trên hay dưới), có Hoàn tác (Thêm › Phiên mới tự vào để tắt theo từng lưới); "+N" trên thẻ liệt kê các phiên liên quan chưa ở
  trên lưới để đặt cạnh nó; dưới mỗi thẻ có một chip cho từng thẻ nối với nó mà khuất tầm mắt (ở sector khác, đang ẩn,
  hay ở xa), bốn cái có tên rồi "+N" cho phần còn lại, như Kurowire 0.18: bấm vào là bay tới đó (thẻ đang ẩn thì hiện
  lại, có Hoàn tác); Ẩn giữ thẻ trên lưới nhưng không hiện nó và các đường nối ("N đang ẩn" ở trên, có Hiện;
  Thêm › Hiện thẻ ẩn để thấy chúng mờ đi). Phiên chính nổi bật (to hơn, có viền và nhãn "Chính"; là phiên chính của
  bảng, phiên có nhiều thẻ nối về nhất, hoặc thẻ bạn chọn Đặt làm thẻ chính), phiên đã xong mờ đi (Thêm › Làm mờ thẻ
  đã xong), nhìn từ xa mỗi thẻ ghi mã ngắn (PP-712, #993), và Thêm › Ẩn các phiên đã xong hoặc Chọn nhiều thẻ để ẩn hay
  gỡ nhiều thẻ cùng lúc, có Hoàn tác. Hàng trăm thẻ vẫn mượt như Kurowire 0.18: ở xa mỗi thẻ là mặt, trạng thái và
  tên, xa nhất chỉ là một màu (cần bạn và lỗi thì sáng); ở gần, 3 thẻ gần giữa nhất (điện thoại 1) hiện hội thoại;
  nhìn từ xa không đọc phiên nào. Sector: một khung thẻ mà các phiên trong đó làm việc trong một git worktree
  của dự án (nhánh sector/<tên>) hoặc ngay thư mục dự án; phiên mới tạo trong đó làm việc ở đó, thả một thẻ vào khung
  sector là nó chuyển vào (đang làm thì hỏi trước), đóng sector thì nhánh vẫn giữ. Worktree mới có sẵn .env* của dự án
  (và các tệp git bỏ qua mà bạn liệt kê), muốn thì mang theo cả thay đổi chưa commit. Các sector nằm trong một danh
  sách như Kurowire 0.18 (cột bên trái trên máy tính, hàng chip trên điện thoại): ai đang làm gì, chờ ai, cái gì cần
  bạn, Sẵn sàng review, Bị chặn, Gần nhất:, xong bao nhiêu % theo checklist của task, và nhánh ra sao (↑ cần merge, ↓
  kém, ✎ chưa commit, Đã merge). Merge… cho xem trước (commit, dòng, tệp, xung đột theo tên), từ chối khi còn thay đổi
  chưa commit hay xung đột và kể tên tệp, merge (gộp một commit nếu muốn), đóng sector và lưu trữ các phiên. Cell: các phiên cùng một mục tiêu thành một thẻ, mỗi phiên một hàng, có người dẫn và Nhắn mọi người; trong
  cell không ai tạo phiên. Thêm › Rào chắn…: có được tạo phiên hay subagent, tối đa bao nhiêu phiên, có được merge,
  bao nhiêu tin mỗi giờ (bị từ chối khi vượt), có được push (chỉ là lời dặn), kèm bảng cái nào bắt buộc. "N đang chạy"
  mở Đóng băng (không lượt chạy mới nào bắt đầu; tin và lịch chờ; có Hoàn tác) và Công tắc dừng, kể tên từng thứ nó
  dừng. [Lưới](docs/features.md#the-grid)
- Bảng dự án (một tiện ích), mỗi dự án có một phiên chính, các tác vụ chạy trong git worktree riêng.
  [Dự án](docs/features.md#projects)

### Trình duyệt của Pi
- Trình duyệt riêng của Pi, xem trực tiếp và tiếp quản được. Pi đọc trang dưới dạng các điều khiển đánh số, kể cả trong
  frame và shadow root, và hỏi trước mọi thao tác thanh toán, gửi, đặt chỗ hay xóa.
  [Trình duyệt của Pi](docs/features.md#pis-browser)
- `browser_run` thực hiện một mục tiêu từng bước, mỗi bước do mô hình của phiên hoặc Jev quyết định.
  [Browser run](docs/features.md#browser-runs)
- Đăng nhập qua thẻ do người dùng tự điền; Pi không thấy mật khẩu. [Đăng nhập](docs/features.md#sign-ins-and-passwords)
- Bộ ghi network (tắt mặc định) liệt kê các request trang đã gửi. [Bộ ghi network](docs/features.md#the-network-recorder)
- Trên máy khác: Chrome headless, Chrome có cửa sổ, bản sao profile Chrome, hoặc chính Chrome đang dùng qua Chrome relay
  (nhiều profile). Ẩn danh bật mặc định và chỉnh được cho từng phiên.
  [Trình duyệt trên máy khác](docs/features.md#pis-browser-on-a-machine)
- Site tool, tắt mặc định (`sites.enabled`): tính năng chung, app không kèm sẵn site nào; Pi học một thao tác một lần
  trên site bạn tự thêm, rồi gọi lại không cần mô hình. [Site tool](docs/features.md#site-tools)

### Web, tài liệu và thiết kế
- `web_search` qua 37 nhà cung cấp, `fetch_content`, `x_search` trên đăng nhập xAI, và `file_to_markdown` cho PDF và
  tệp Office. [Truy cập web](docs/features.md#web-access-x-search-and-documents)
- OfficeCLI cho `.docx`, `.xlsx`, `.pptx`. Công thức toán, Mermaid, artifact HTML (hiện ngay trong khung chat), câu trả
  lời tương tác, và 152 hệ thống thiết kế. [Câu trả lời và thiết kế](docs/features.md#replies-artifacts-and-design)
- `screenshot` ở 390, 1280 và 1920 px kèm kiểm tra bố cục, `redline`, `image_compare`, và hook kiểm tra giao diện trước
  khi kết thúc lượt. [Ảnh chụp và kiểm tra giao diện](docs/features.md#screenshots-and-ui-checks)

### Hình ảnh, video và âm thanh
- `image_generate` qua ChatGPT, OpenRouter, Antigravity, xAI hoặc Muse (tắt mặc định); `video_generate`, `video_ask`,
  `audio_transcribe`, `audio_speak`, và công cụ `media` chạy ffmpeg. [Hình ảnh, video, âm thanh](docs/features.md#images-video-and-audio)

### Bí mật, wiki và tiện ích
- Bí mật dùng theo tên và được che trong kết quả; khóa dán vào tin nhắn được che ngay.
  [Bí mật](docs/features.md#secrets-extensions-the-wiki-and-documents)
- Wiki PARA mà Pi tra cứu và ghi vào, tài liệu theo thư mục, và tiện ích drop-in do Pi viết theo yêu cầu; vài cái đi kèm
  pi-phone, tắt cho tới khi bạn bật trong Settings › Extensions.
  [Wiki, tài liệu, tiện ích](docs/features.md#secrets-extensions-the-wiki-and-documents)

### Máy khác và điều khiển
- Phiên chạy trên máy khác qua SSH (Linux, macOS, Termux, Windows), cài công cụ từ ứng dụng, và tiếp tục phiên Pi hay
  Claude Code có sẵn trên máy đó. [Máy khác](docs/features.md#other-machines)
- Pi thao tác ứng dụng trên điện thoại này, và ứng dụng desktop trên máy Linux, Windows, macOS (chạy nền trên Windows và
  macOS, theo số hoặc nhãn của phần tử), trong phiên điều khiển được duyệt
  trên thẻ. [Ứng dụng điện thoại](docs/features.md#this-phones-apps), [ứng dụng desktop](docs/features.md#your-machines-apps)

### Người dùng và ứng dụng
- Laptop và người được mời truy cập qua Tailscale, ai khác đang mở phiên (cả thiết bị khác của bạn),
  quản lý thiết bị đăng nhập, gọi thoại với Pi, trợ lý ở phím cạnh, và nhập giọng nói. [Người dùng, thiết bị, giọng nói](docs/features.md#people-devices-and-voice)
- Terminal, Thay đổi kèm hoàn tác, sao lưu, dọn dung lượng, giao diện tiếng Anh, 简体中文 và tiếng Việt, cập nhật từ
  bản phát hành trên GitHub. [Ứng dụng](docs/features.md#the-app)
- Bản server và bản cho nhóm chạy trong Docker. [Bản server và bản nhóm](docs/features.md#server-and-team-edition)

## Cài đặt

1. Tải `pi-phone.apk` từ [bản phát hành mới nhất](https://github.com/picassio/pi-phone/releases/latest).
2. Mở tệp trên điện thoại Android arm64 và cho phép cài (sideload).
3. Lần khởi động đầu giải nén runtime (khoảng một phút), rồi tự đăng nhập.
4. Đăng nhập một nhà cung cấp mô hình: ⋯ (menu phiên) › Nhà cung cấp.

Các bản cập nhật sau đó đến qua ứng dụng; gỡ ứng dụng sẽ xóa phiên và thông tin đăng nhập. Để chạy trên máy chủ Linux,
cho một người hoặc cho nhóm, xem [deploy/README.md](deploy/README.md).

### Khóa cho bộ nhớ và tìm kiếm

Chỉ cần đăng nhập một mô hình là dùng được. Thêm hai khóa nữa thì wiki tìm được đầy đủ và Pi tìm được trên web:

| Khóa | Nhập ở đâu | Bật được gì | Nếu không có |
|---|---|---|---|
| **OpenRouter** | ⋯ › Ứng dụng › Nhà cung cấp › OpenRouter: đăng nhập, hoặc dán API key lấy ở [openrouter.ai/keys](https://openrouter.ai/keys) | Tìm theo nghĩa trong wiki và tài liệu (`wiki.embeddingModel`), Jev xếp hạng kết quả wiki (`wiki.rerankModel`), Jev cho `browser_run`, và các mô hình của OpenRouter cho ảnh, video, `video_ask` | Wiki chỉ tìm theo từ khóa, theo thứ tự của chính nó |
| **DeepSeek API** | Khóa lấy ở [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys), nhập ở ⋯ › Ứng dụng › Nhà cung cấp › DeepSeek, rồi chọn ⋯ › Ứng dụng › Truy cập web › DeepSeek | `web_search` qua Search API của DeepSeek (khoảng 0,75 USD cho 1.000 lượt tìm); cùng khóa đó cũng dùng được các mô hình DeepSeek | `web_search` cần nhà cung cấp khác; DuckDuckGo và SearXNG không cần khóa |

Mô hình viết bản ghi wiki từ các phiên đang rảnh (`wiki.captureModel`) có thể là bất kỳ mô hình nào bạn đã đăng nhập.
Mỗi lần tìm theo nghĩa hoặc xếp hạng bằng Jev tốn chưa tới một xu, được tính trong Chi tiêu.

## Bước đầu

1. Màn hình chào hỏi ngôn ngữ ứng dụng, đăng nhập mô hình và quyền của điện thoại. Bước nào cũng bỏ qua được.
2. **Bắt đầu** (Menu › Bắt đầu) là một phiên trong đó Pi chỉ hướng dẫn những chủ đề đã chọn.
3. **+ Mới** trong danh sách phiên mở phiên mới trong một thư mục trên điện thoại hoặc trên máy khác. Menu mô hình dưới ô
   nhập chọn mô hình và mức suy nghĩ.
4. Duyệt hoặc từ chối các thẻ Pi đưa vào hội thoại: lệnh rủi ro, cài đặt, đăng nhập, câu hỏi.
5. Muốn đổi cài đặt: mở trong menu phiên (⋯ › Ứng dụng), hoặc nhờ Pi ("dùng Jev cho browser run") rồi cho phép trên thẻ.

Xem thêm [Every day](docs/features.md#every-day) và
[Settings, and asking Pi instead](docs/features.md#settings-and-asking-pi-instead) (tiếng Anh).

## Cấu trúc mã

```
android/   Vỏ Android (Java): WebView, dịch vụ tiền cảnh chạy node, trình cài runtime, trình cập nhật
src/server Máy chủ của pi-pocket, đã lược bớt, cộng các phần của pi-phone (máy, vị trí, khóa SSH, bí mật, truy cập web,
           tài liệu, interview, wiki, ảnh chụp, theo dõi CI, đăng nhập GitHub, bản vá tính phí Claude Code)
web/       Ứng dụng web của pi-pocket (Preact + htm, không có bước build)
scripts/   Đóng gói rootfs Termux và runtime, OfficeCLI, phiên bản, ghi chú phát hành, kiểm tra import web, i18n và
           link tài liệu, ảnh của README (readme-shots.ts: ứng dụng demo chụp trong Chrome, chạy trên máy tính)
test/      node:test
```

[DESIGN.md](DESIGN.md) giải thích thiết kế và các quyết định; [HANDOVER.md](HANDOVER.md) ghi trạng thái hiện tại và các
bước tiếp theo; [AGENTS.md](AGENTS.md) là quy tắc khi làm việc trên mã (cho người và agent).

```bash
npm install --ignore-scripts
npm run check   # tsc, kiểm tra import web, i18n, link tài liệu
npm test        # node:test; test giao diện cần Chromium
node src/server/main.ts --port 8788 --data /tmp/pi-data --cwd /tmp   # chạy máy chủ, không cần vỏ Android
```

APK chỉ được build bằng GitHub Actions ([.github/workflows/build-apk.yml](.github/workflows/build-apk.yml)).

## Ghi công

pi-phone phần lớn là công sức của người khác, được ghép lại cho điện thoại. Cảm ơn tất cả mọi người dưới đây.

### Xây dựng từ

- **[Pi Pocket](https://github.com/TannerMidd/pi-pocket)** của Tanner Middleton (MIT). Máy chủ và toàn bộ giao diện web bắt đầu từ pi-pocket 0.14 (commit `e5456a8`) và được lược bớt cho một ứng dụng điện thoại một người dùng. Thiết kế, kiến trúc đặt tính bền vững lên đầu, và phần lớn giao diện đang thấy là của pi-pocket. Giấy phép: [LICENSE-pi-pocket](LICENSE-pi-pocket).
- **[pi-termux-mobile](https://github.com/badlogic/pi-termux-mobile)** của Mario Zechner (badlogic). Ý tưởng và phiên bản chạy được đầu tiên của một ứng dụng Android nhúng các bản dựng Termux và chạy Pi: vỏ Android (WebView, dịch vụ tiền cảnh, trình cài runtime), trình phân giải gói Termux đằng sau `scripts/package-rootfs.ts`, và quy trình dựng APK đều bắt đầu từ đó (commit `a36765b`). Kho này không có tệp giấy phép; mã của kho được dùng ở đây kèm ghi công, và cần xác nhận quyền dùng với tác giả.
- **[Pi](https://github.com/earendil-works/pi)** của Earendil (MIT): `pi-durable` (harness bền vững, công cụ, codemode, đọc hình ảnh), `pi-ai` (mô hình và nhà cung cấp), `pi-coding-agent` (đăng nhập, cài đặt, phiên, skill), `pi-codemode` (sandbox QuickJS), `pi-env` (thực thi từ xa qua SSH), và `chord`. pi-phone là một ứng dụng bao quanh các gói này. Biểu tượng ứng dụng là logo của Pi ([pi.dev/logo.svg](https://pi.dev/logo.svg)), thuộc về dự án Pi; pi-phone là ứng dụng không chính thức, không liên kết với hay được Earendil hoặc dự án Pi bảo trợ.
- **[pi-para](https://github.com/picassio/pi-para)** và **[qmd-engine](https://github.com/picassio/qmd-1)** (MIT): wiki PARA, công cụ và ngữ cảnh của wiki, cùng tìm kiếm.
- **[pi-cc-patch](https://github.com/picassio/pi-cc-patch)** (MIT): phép biến đổi tính phí Claude Code, chuyển sang `src/server/cc-patch.ts` cùng các test.
- **[pi-mono](https://github.com/badlogic/pi-mono)** v0.70.6 (MIT): provider Cloud Code Assist (`google-gemini-cli.ts`) và OAuth client Antigravity, nền của `src/server/antigravity.ts`.
- **[pi-codex-imagegen](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/main/packages/pi-codex-imagegen)** của Igor Warzocha (MIT, Copyright (c) 2026 Igor Warzocha): đường ChatGPT (Codex) của `image_generate`, endpoint hình ảnh, request và header, chuyển sang `src/server/image-gen.ts`; xem `third_party/pi-codex-imagegen/`.
- **[sim-use](https://github.com/lycorp-jp/sim-use)** của LY Corporation (Apache-2.0, Copyright 2026 LY Corporation): bản phác màn hình của điều khiển điện thoại (`src/server/phone-outline.ts`, từ `AndroidOutlineRenderer` và các bộ phân loại) và dịch vụ trợ năng (`PiAccessibility.java`, `PhoneControl.java`, từ các trình xử lý cây, cử chỉ, nhập liệu và chụp của device bridge), chuyển và chỉnh sửa; xem `third_party/sim-use/` (giấy phép và NOTICE).
- **[jev-ultrafast](https://github.com/browser-use/jev-ultrafast)** của Browser Use (MIT, Copyright (c) 2026 Browser Use): trình duyệt của Pi đọc trang bằng `snapshot.js` (đã chỉnh trong `src/server/browser/snapshot.js`), và thao tác với các kiểm tra lúc hành động (phần tử đúng như đã quan sát, trong tầm nhìn, không bị che). Ý tưởng cũng từ [jev-ra](https://github.com/brnyxx/jev-ra) (MIT) và [browser-use](https://github.com/browser-use/browser-use) (MIT); thiết kế khung trình duyệt từ [Kuvo Code](https://github.com/serhatandic/kuvo-code) (chỉ ý tưởng, không dùng mã).
- **[pi-roam-computer-use](https://github.com/badlogic/pi-roam-computer-use)** của Mario Zechner (badlogic) (MIT, Copyright (c) 2026 Mario Zechner): giao thức của các driver computer use, và driver client viết theo `protocol.ts`, `driver-process.ts`, `drivers.ts` của nó (`src/server/computer/`); xem `third_party/pi-roam-computer-use/`.
- **[Kurowire](https://github.com/pasevin/kurowire)** của Aleksandr Pasevin (MIT, Copyright (c) 2026 Aleksandr Pasevin): mặt Kuro của Lưới (đường vẽ, các tâm trạng và chuyển động), hình học camera, cử chỉ, thẻ thu gọn và nhìn từ xa, các nút phủ, đường nối và cách tìm đường của chúng (v0.18), chuyển từ React sang drop-in Lưới trong `src/extensions-bundled/grid/`; xem `third_party/kurowire/`.

### Đóng góp

- **[@yichan002](https://github.com/yichan002)** ([#3](https://github.com/picassio/pi-phone/pull/3)): ý tưởng và phiên bản đầu tiên của pi-phone làm trợ lý kỹ thuật số của điện thoại, mở ra với ô nhập đang nghe. Bảng trợ lý phát triển từ đó.

### Đi kèm và được dùng

- **[Termux](https://termux.dev)**: mọi tệp chạy trong userland của ứng dụng đều là bản dựng [termux-packages](https://github.com/termux/termux-packages) (Node.js, bash, coreutils, git, gh, OpenSSH, ripgrep, fd, npm, và các thư viện đi kèm), tải từ kho Termux và đối chiếu với chỉ mục SHA-256 của kho; [termux-exec](https://github.com/termux/termux-exec) giúp các script chạy được. Mỗi gói giữ giấy phép riêng; `termux-packages.json` của bản dựng liệt kê chính xác các gói và phiên bản.
- **[xterm.js](https://github.com/xtermjs/xterm.js)** (MIT): terminal.
- **[Preact](https://preactjs.com)** (MIT), **[htm](https://github.com/developit/htm)** (Apache-2.0), **[marked](https://github.com/markedjs/marked)** (MIT), **[DOMPurify](https://github.com/cure53/DOMPurify)** (MPL-2.0 hoặc Apache-2.0), **[node-qrcode](https://github.com/soldair/node-qrcode)** (MIT): ứng dụng web.
- **[OfficeCLI](https://github.com/iOfficeAI/OfficeCLI)** của iOfficeAI (Apache-2.0): tệp Office, dựng cho Android (NativeAOT) trong bản fork [picassio/OfficeCLI](https://github.com/picassio/OfficeCLI), với các skill trong `third_party/officecli/`.
- **[effective-html](https://github.com/plannotator/effective-html)** của plannotator (MIT): các skill thiết kế HTML trong `third_party/effective-html/`.
- **[OpenDesign](https://github.com/nexu-io/open-design)** của nexu-io (Apache-2.0): các hệ thống thiết kế và năm mẫu trình chiếu (của Zara Zhang, MIT) cùng các skill GSAP (của GreenSock, MIT), trong `third_party/open-design/` kèm giấy phép.
- **[motion-video-kit](https://github.com/echris6/motion-video-kit)** của echris6 (MIT): skill `business-motion-film` trong `third_party/motion-video-kit/`.
- **[unslop](https://github.com/heydamir/unslop)** của Damir Sokolovsky ([@heydamir](https://x.com/heydamir), CC BY 4.0): skill `unslop` trong `third_party/heydamir-unslop/`, với một ghi chú pi-phone thêm vào.
- **[Impeccable](https://github.com/pbakaus/impeccable)** của Paul Bakaus (Apache 2.0): chín luật trong bộ dò, viết lại trong phép kiểm tra bố cục của ảnh chụp, và ba dòng trong mức sàn tay nghề (craft floor), chuyển thể vào ghi chú của unslop; giấy phép và danh sách trong `third_party/impeccable/`.
- **[jakubkrehel/skills](https://github.com/jakubkrehel/skills)** của Jakub Krehel (MIT): các phép kiểm của better-ui và better-typography (bo góc đồng tâm, chữ số đều, dấu hiệu CSS tĩnh) mà auton-ui đã kiểm chứng, viết lại trong phép kiểm tra bố cục của ảnh chụp cùng các dấu hiệu sọc và gradient của unslop; giấy phép và danh sách trong `third_party/jakubkrehel-skills/`.
- **[huashu-design](https://github.com/alchaincyf/huashu-design)** của alchaincyf (MIT): quy trình ba hướng, cách mượn, màu và chữ, chất liệu và danh mục 92 phong cách, viết lại thành tài liệu tham khảo của `design-artifact`, kèm bảy tấm ảnh tổng quan; giấy phép và danh sách trong `third_party/huashu-design/`.
- **[pi-review](https://github.com/earendil-works/pi-review)** của Earendil (MIT): bộ tiêu chí review, giữ nguyên, trong `third_party/pi-review/`, mà subagent của `/review` làm theo.
- **[pi-better](https://github.com/nicobailon/pi-better)** của Nico Bailon (MIT): `/better`, được port, với `helper.md` và `brief.md` giữ nguyên trong `third_party/pi-better/`. helper.md dựa trên prompt "Depth" trong bài "How to be more ambitious: A tutorial for humans with models" của [Felix Rieseberg](https://felixrieseberg.com/how-to-be-more-ambitious-a-tutorial-for-humans-with-models/#depth).
- **[pstack](https://github.com/cursor/plugins/tree/main/pstack)** của Lauren Tan ([@poteto](https://github.com/poteto), MIT): skill `statechart` trong `third_party/pstack-statechart/`, với bốn mô hình tiệm trà sữa của **[statechart-art](https://github.com/kevintngo/statechart-art)** của Kevin T. Ngo (MIT) làm ví dụ, và mười ba skill làm lệnh pstack trong `third_party/pstack/`.
- **[TLA+ tools](https://github.com/tlaplus/tlaplus)** (MIT): TLC, và **[Eclipse Temurin](https://adoptium.net)** (GPLv2 kèm Classpath Exception): bản Java, cài lên các máy từ bản phát hành chính thức và có sẵn trong image của bản server.
- **[ripgrep](https://github.com/BurntSushi/ripgrep)** (MIT hoặc Unlicense) và **[fd](https://github.com/sharkdp/fd)** (MIT hoặc Apache-2.0): cài lên các máy từ bản phát hành chính thức.
- **[FFmpeg](https://ffmpeg.org)** (các bản dựng này theo GPL): cài lên các máy, mỗi máy tự tải về từ [FFmpeg-Builds của BtbN](https://github.com/BtbN/FFmpeg-Builds) (Linux, Windows; GPLv3) và [bản dựng của Martin Riedl](https://ffmpeg.martin-riedl.de) (macOS; GPL, dựng với `--enable-nonfree`, nên chỉ để máy đó tự dùng). pi-phone không mang theo hay phân phối lại các bản này.
- **[HyperFrames](https://github.com/heygen-com/hyperframes)** của HeyGen (Apache-2.0): dựng HTML thành video, cài lên các máy từ npm theo lockfile đã ghim trong `third_party/hyperframes/`, chạy bằng **[Node.js](https://nodejs.org)** (MIT) từ nodejs.org.
- **[libheif-js](https://github.com/catdad-experiments/libheif-js)** của Kiril Vatev (LGPL-3.0; libheif của Dirk Farin và struktur AG, LGPL-3.0): giải mã ảnh HEIC và HEIF thành JPEG, bằng WebAssembly. Gói này không theo MIT: đi kèm như một gói npm riêng (`node_modules/libheif-js`, giấy phép nằm bên cạnh), được nạp từ đó và không bị sửa, nên có thể thay bằng một bản dựng khác; mã nguồn ở đường dẫn trên. Cùng với **[heic-convert](https://github.com/catdad-experiments/heic-convert)** và heic-decode của Kiril Vatev (ISC), **[jpeg-js](https://github.com/jpeg-js/jpeg-js)** (BSD-3-Clause) và **[pngjs](https://github.com/pngjs/pngjs)** (MIT).
- **[open-computer-use](https://github.com/iFurySt/open-computer-use)** của Leo (iFurySt) (MIT, Copyright (c) 2026 Leo): computer use trên các máy (ocu), dựng trong bản fork [picassio/open-computer-use](https://github.com/picassio/open-computer-use) (ô mật khẩu được đánh dấu và từ chối) và cài dưới dạng công cụ trên máy; giấy phép và các thông báo trong `third_party/open-computer-use/`.
- **agent-board** và **ACS (agent-crew)** của Picassio (MIT): các loại tác vụ, trạng thái và giao thức tác vụ của Dự án, cùng thiết kế bảng.
- **[pi-web-access](https://github.com/nicobailon/pi-web-access)** của Nico Bailon (MIT): `web_search` và `fetch_content`, cùng 37 nhà cung cấp tìm kiếm chuyển từ đó sang `src/server/web/providers/`.
- **[markit](https://github.com/shift-labs-ai/markit)** của Shift Labs (MIT): chuyển tài liệu sang Markdown, qua bản fork [picassio/markit](https://github.com/picassio/markit) (npm `markit-engine`), thêm bản dựng cho Android.
- **[Readability](https://github.com/mozilla/readability)** (Apache-2.0), **[linkedom](https://github.com/WebReflection/linkedom)** (ISC) và **[Turndown](https://github.com/mixmark-io/turndown)** (MIT): chuyển trang web sang Markdown.
- **[pi-interview](https://github.com/nicobailon/pi-interview-tool)** của Nico Bailon (MIT): định dạng câu hỏi của công cụ `interview`, các kiểm tra và câu trả lời gửi cho Pi, chuyển sang `src/server/interviews.ts`; biểu mẫu là của riêng pi-phone.
- **[KaTeX](https://katex.org)** (MIT): công thức toán trong câu trả lời và trang wiki.
- **[Open Intelligent UI](https://github.com/thesysdev/open-intelligent-ui)** của Thesys (MIT): thư viện thành phần cho câu trả lời tương tác, trong `third_party/open-intelligent-ui/`, dựa trên **[OpenUI](https://github.com/thesysdev/openui)** (`@openuidev/react-lang`, MIT), **[React](https://react.dev)** (MIT), **[MapLibre GL JS](https://maplibre.org)** (BSD-3-Clause), **[Lucide](https://lucide.dev)** (ISC) và **[Zod](https://zod.dev)** (MIT). Bản đồ dùng tile của [OpenFreeMap](https://openfreemap.org) với dữ liệu [OpenStreetMap](https://www.openstreetmap.org/copyright) và máy chủ [OSRM](https://project-osrm.org) công khai; ảnh lấy từ Wikipedia và Wikimedia Commons, theo giấy phép riêng.
- **[pele](https://github.com/obsidianmd/pele)** của kepano (MIT): sơ đồ và biểu đồ Mermaid trong câu trả lời và trang wiki.
- **[Photon](https://github.com/silvia-odwyer/photon)** (Apache-2.0): đổi cỡ hình ảnh, bằng WebAssembly.
- **[quickjs-wasi](https://github.com/vercel-labs/quickjs-wasi)** (MIT): sandbox của codemode.
- **[jiti](https://github.com/unjs/jiti)**, **[undici](https://github.com/nodejs/undici)**, **[ws](https://github.com/websockets/ws)** (MIT).
- Phông chữ: **[JetBrains Mono](https://github.com/JetBrains/JetBrainsMono)** và **[Geist](https://vercel.com/font)** (SIL Open Font License 1.1; xem `web/fonts/`).

### Học hỏi từ

- **[pi-subagent](https://github.com/badlogic/pi-subagent)** của Mario Zechner: được nhắc trong thiết kế ban đầu là cách dùng subagent cần làm theo (subagent ở đây là của pi-pocket).
- **[pi-browser](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/main/packages/pi-browser)** của Igor Warzocha (howaboua, MIT): cách `browser_attach` giữ quyền sở hữu thẻ (thẻ của Pi mở ngầm, cửa sổ do các thẻ đó mở thuộc về Pi theo opener của Chrome, thẻ của chủ máy được để yên), việc dùng kết nối riêng của trình duyệt, và việc tìm trình duyệt đã bật remote debugging ở `chrome://inspect/#remote-debugging` (chỉ thiết kế, không chép mã).
- **[pstack](https://github.com/cursor/plugins/tree/main/pstack)** (interrogate) của Lauren Tan: quy tắc của bảng rằng một phát hiện chỉ được tính khi một lần chạy chứng minh (chỉ lấy cách diễn đạt).
- **[T3 Code](https://github.com/pingdotgg/t3code)** của Ping (MIT): artifact inline học theo visual reply (`html_render`): trang theo theme phía trên câu trả lời, tên biến của shadcn/ui, theme trong địa chỉ trang rồi qua message, khung vừa chiều cao trang báo lên, link giao cho app, ảnh local nhúng khi xuất bản, giới hạn 512 KB, zoom và toàn màn hình. Viết lại cho pi-phone (`inline` của tool artifact, token của chính app).

## Giấy phép

Mã riêng của pi-phone theo giấy phép [MIT](LICENSE). Các phần kể trên giữ giấy phép riêng: mã của pi-pocket ở đây vẫn
theo giấy phép MIT ([LICENSE-pi-pocket](LICENSE-pi-pocket)), các gói Termux đi kèm theo giấy phép của từng gói. Logo
của Pi, dùng làm biểu tượng, thuộc về dự án Pi và không nằm trong phạm vi giấy phép của pi-phone.
