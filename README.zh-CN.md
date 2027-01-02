[English](README.md) | 简体中文 | [Tiếng Việt](README.vi.md)

> 本文是 [README.md](README.md) 的中文版，以英文版为准。功能细节只有英文版，见 [docs/features.md](docs/features.md)。

# pi-phone

pi-phone 把 [Pi](https://github.com/earendil-works/pi) 编程智能体装进一个 Android 应用，直接在手机上运行。应用自带 Linux 用户空间
（Node.js、bash、git、gh、ssh、ripgrep、fd、npm），在 [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable)
上运行 Pi，并在 WebView 中提供移动端网页界面。不需要 Termux、电脑或云端虚拟机。

> **状态：** 个人项目，在 Galaxy Z Fold 8（Android 17）上开发和测试。只能侧载安装（目标 Android SDK 为 28，见
> [DESIGN.md](DESIGN.md)）。还有不少粗糙之处。

<p align="center">
  <img src="docs/images/phone-sessions.png" width="250" alt="手机上的会话列表">
  <img src="docs/images/phone-session.png" width="250" alt="一个会话：Pi 运行了命令、写了文件，并用代码和表格作答">
  <img src="docs/images/phone-approval.png" width="250" alt="Pi 修改设置前先征求同意：一张带有“拒绝”和“允许”的批准卡片">
</p>
<p align="center">
  <img src="docs/images/desktop-session.png" width="760" alt="宽屏上：会话列表旁边是一条带 Mermaid 图和表格的回复">
</p>

<sub>截图由演示应用和脚本化模型生成（`scripts/readme-shots.ts`），不含真实的会话、账号或项目。</sub>

## 功能

每一行都链接到 [docs/features.md](docs/features.md)（英文）的对应小节，那里有细节和设置名。

### 会话
- 会话、子代理和工具调用在发生时就写入存储。运行中关掉或更新应用，工作会从停下的地方继续。
  [持久会话](docs/features.md#durable-sessions-and-notifications)
- 通知和悬浮气泡在任何应用里都能看到每个会话在做什么；等你处理的卡片固定在会话顶部。已在别的标签页回答、重新发起、
  超时或被停止的卡片不再接受第二次回答，标签页会说明原因。
  [通知](docs/features.md#durable-sessions-and-notifications)
- 会话列表有“优先级”“最近”视图和分组，空闲的会话会自动收起。[会话列表](docs/features.md#the-session-list)
- `/review` 让一个只读子代理审查改动或 GitHub 拉取请求；`/better` 对照项目里的真实代码改写提示词。
  [代码审查](docs/features.md#code-review)
- 会话可以用自己的系统提示词，或用“设置 › 系统提示词”里保存的提示词。[系统提示词](docs/features.md#system-prompts)

### 子代理、上下文和费用
- 子代理用你选的模型运行，会报告当前步骤和剩余分钟数，也可以在自己的 git worktree 里工作。
  [子代理](docs/features.md#subagents-compaction-and-the-prompt-cache)
- 子代理可以拆分为独立会话，保留全部历史（其菜单 › **拆分为独立会话**，或 Pi 的 `session_fork`）。
  [其他会话](docs/features.md#plan-mode-schedules-and-other-sessions)
- 按自定的上下文比例压缩；长时间等待前用 `compact_self` 压缩；1 小时提示缓存；工具长时间运行时让 5 分钟缓存保持有效。
  [压缩与缓存](docs/features.md#subagents-compaction-and-the-prompt-cache)
- Total Recall：压缩之后，Pi 会搜索并读取会话的原始消息（`transcript_search`、`transcript_read`），摘要以 `e#id`
  标注来源，点一下就打开那条消息。[压缩与缓存](docs/features.md#subagents-compaction-and-the-prompt-cache)
- 按人和按会话统计花费，可设上限。显示 Claude、Codex、Copilot、Google Antigravity 账号的套餐用量，以及 xAI 登录的每周用量。
  [花费与用量](docs/features.md#models-providers-and-spend)

### 模型和工具
- Claude Pro/Max（含 Opus 5.6 和 Sonnet 5.6）、Codex、Copilot、OpenRouter、API 密钥，每个提供方可加多个账号，也可以接自己的
  OpenAI 兼容服务器，包括它的决策模型和图片模型。
  碰到套餐限额时，运行会等到重置，或换到另一个账号。[提供方](docs/features.md#models-providers-and-spend)
- 风险自负：Google Antigravity（登录前不发送任何请求），以及通过自己的 Google 账号使用 Gemini（默认关闭，`webauth.providers`）。
  [Antigravity 与网页账号](docs/features.md#models-providers-and-spend)
- `bash`、`read`、`write`、`edit` 和 `codemode` 脚本（每个脚本最多 200 次工具调用、20 次批准请求）。
  [工具](docs/features.md#tools-codemode-and-pictures)
- MCP 服务器，本地运行或通过 HTTP 连接，支持 OAuth。[MCP 服务器](docs/features.md#mcp-servers)
- 自己的技能和斜杠命令存在库里，可固定到一个会话、一个看板或所有会话。[技能与命令](docs/features.md#skills-and-slash-commands)

### 计划和其他会话
- 计划模式、问答表单、定时消息（时间窗口、暂停；手机休眠期间到期的任务在唤醒后立即发出）和 GitHub Actions 监视；它们的结果和稍后的回答会进入 Pi
  正在运行的回合，或等到回合结束（菜单 › Pi 工作时收到的报告）；超过两项时，监视中的运行和排队的消息在输入框上方各折叠为一行。
  [计划模式与定时](docs/features.md#plan-mode-schedules-and-other-sessions)
- Pi 能读取、启动其他会话并给它们发消息（它启动的会话、或它交了任务的任务会话会自动把回答发回给它），还能通过词索引搜索所有旧会话。
  [其他会话](docs/features.md#plan-mode-schedules-and-other-sessions)
- 后台工作（在机器上安装工具、Stop、站点学习、生成视频、CI 监视）会留下记录和输出的末尾：被重启打断的会告诉 Pi 一次，
  说明停在哪里（`machine_tools status`、下一次 `site_learn` 或 `video_generate`）。“正在运行”实时显示运行中的任务及其最后几行，
  以及被重启打断的任务；Pi 用 `jobs` 列出它们。
- 网格（pi-phone 自带，打开前保持关闭）：你放上去的会话以大卡片摆在无限平面上，如 Kurowire：每张卡片里有实时对话和输入框，
  卡头有 Kuro 脸、角色、模型和状态；一个会话的子代理合成一个分组卡片（cell），每个一行；每个看板一个网格，其余共用一个；
  连线连接相关会话（从卡片边上的圆点拖出即可画线）并承载它们之间的消息，画法如 Kurowire：绕开卡片，同一边的连线并排，
  拐角圆润，缩小时更粗，只在主导一端有一个圆环；配色如 Kurowire：卡片的边框和状态标签按状态点亮
  （运行中与等待中青色、完成绿色、失败红色；移植自 Kurowire 的代码），主卡片底色著色，承载工作的连线发亮并显示任务名，之后绿色显示“已回答：…”；底部工具栏（选择、平移、+ 代理、笔记、连线、整理）；
  拖动、双指缩放、长按卡片移动、点击把卡片拉近（缩小时是紧凑卡片）。在手机上（同 Kurowire 0.18）：点击卡片即从卡片处展开占满整个屏幕，
  左右滑动按网格的顺序切到下一张或上一张（逐行从左到右，分组的成员在分组的位置，笔记最后），手机的返回键回到地图原来的位置，
  没发送的文字留在各自的卡片上。屏幕底部拇指处的“N 需要你”统计在问你的、失败的和你还没看的回答，点一下进入第一张，输入框上方的
  “下一个：… ›”带你依次看其余的；网格的每个框（添加会话、设置、分区、新会话）都从底部弹出，主按钮在底部、键盘上方，返回或下拉即关闭。
  在空白处长按可新建会话或
  笔记（文档中的一页）；"连接到…"画出一条连线，会话的消息沿它发送、回答只返回一次（蓝色发出，绿色已回答；可剪断、可撤回）；
  停止、归档和移出网格前会先说明会失去什么；卡片上有活动记录、计划和 Pi 的问题。可以让 Pi 整理网格：把会话连同相关会话放上去、
  排列卡片、整理、画线或剪线（你剪断的线它不会再画）；卡片滑到新位置，提示里有撤销。整理只按长期存在的连线（不算最近几分钟的消息和便签的连线），从主卡片和各看板的主会话开始，
  每个分区在自己的框内单独整理，各框并排。从卡片产生的会话（分叉、它启动的会话、它运行的任务、看板的任务会话）
  会自动加入该网格并放在卡片旁（右边三张、左边三张，以它为中心，再往外一列；从不在它正上方或正下方），可撤销（更多 › 新会话自动加入，可按网格关闭）；卡片上的“+N”列出不在网格上的相关会话，可放到它旁边；卡片下方为每张与它相连但不在视野里的卡片（在别的分区、已隐藏或很远）显示一个标签，前四个写出名字，其余合为“+N”（同 Kurowire 0.18）：点一下就飞过去（隐藏的会先显示，可撤销）；
  隐藏让卡片留在网格上但不显示它和它的连线（顶部“N 已隐藏”可重新显示；更多 › 显示隐藏的卡片会淡显它们）。主会话更醒目（更大、有描边和“主”标记；它是看板的主会话、连到它的卡片最多的会话，或你用“设为主卡片”选的那张），已完成的会话淡化（更多 › 淡化已完成的卡片），远看时每张卡片显示短编号（PP-712、#993），更多 › 隐藏已完成的会话或选择多张可一次隐藏或移除多张，可撤销。上百张卡片依然流畅（同 Kurowire 0.18）：远看时卡片只是头像、状态和名称，最远时只是一种颜色（需要你和失败的最醒目）；近看时离中间最近的 3 张（手机上 1 张）显示对话；远看不读取任何会话。分区：一组卡片，其中的会话在项目的一个 git worktree（分支 sector/<名称>）或项目文件夹里工作；在其中新建的会话在那里工作，把卡片拖进分区的框就移入该分区（正在工作的会先询问），关闭分区时分支保留。新的 worktree 会带上项目的 .env*（以及你列出的被 git 忽略的文件），也可以带上未提交的更改。分区列在一个列表里（同 Kurowire 0.18；桌面上是左侧一栏，手机上是一排标签）：谁在做什么、在等谁、什么需要你、待审查、受阻、最近：、按任务清单完成了多少 %，以及分支状态（↑ 待合并、↓ 落后、✎ 未提交、已合并）。合并…先显示会带来什么（提交、行数、文件、冲突），有未提交的更改或冲突时拒绝并列出文件名，可合并为一个提交，然后关闭分区并归档其会话。小组：一个目标的若干会话合成一张卡片，每个会话一行，有带领者和“告诉所有人”；小组里的会话不新建会话。更多 › 护栏…：会话能否新建会话或子代理、最多会话数、能否合并、每小时消息数（超过即拒绝）、能否推送（只在提示里说），并有一张表说明哪些是强制的。“N 个运行中”打开冻结（不开始新的运行；消息和计划等待；可撤销）和紧急停止，它逐项说出要停止的东西。[网格](docs/features.md#the-grid)
- 项目看板（一个扩展）：每个项目有一个主会话，任务在各自的 git worktree 里运行。[项目](docs/features.md#projects)

### Pi 的浏览器
- Pi 有自己的浏览器，你可以实时观看，也可以接管。Pi 把页面读成带编号的控件，包括 frame 和 shadow root 里的；
  付款、发送、预订或删除之前都会先问你。[Pi 的浏览器](docs/features.md#pis-browser)
- `browser_run` 一步步完成一个目标，每一步由会话的模型或 Jev 决定。[浏览器运行](docs/features.md#browser-runs)
- 登录信息在卡片上由你自己填写，Pi 看不到密码。[登录](docs/features.md#sign-ins-and-passwords)
- 可选的网络记录器列出页面发出的请求（默认关闭）。[网络记录器](docs/features.md#the-network-recorder)
- 在其他机器上：无头 Chrome、带窗口的 Chrome、Chrome 配置文件的副本，或通过 Chrome 中继使用你自己的 Chrome（支持多个配置文件）。
  隐身默认开启，可以按会话设置。[机器上的浏览器](docs/features.md#pis-browser-on-a-machine)
- 站点工具，默认关闭（`sites.enabled`）：通用功能，app 不自带任何站点；Pi 在你自己添加的站点上学一次操作，
  之后无需模型即可再次调用。[站点工具](docs/features.md#site-tools)

### 网页、文档和设计
- `web_search`（37 个提供方）、`fetch_content`、基于 xAI 登录的 `x_search`，以及读取 PDF 和 Office 文件的 `file_to_markdown`。
  [网页访问](docs/features.md#web-access-x-search-and-documents)
- 用 OfficeCLI 处理 `.docx`、`.xlsx`、`.pptx`。数学公式、Mermaid、HTML 产物（也可内联在聊天中）、交互式回答，以及 152 套设计系统。
  [回复与设计](docs/features.md#replies-artifacts-and-design)
- `screenshot` 按 390、1280、1920 px 截图并做布局检查，另有 `redline`、`image_compare`，以及在回合结束前检查界面的钩子。
  [截图与界面检查](docs/features.md#screenshots-and-ui-checks)

### 图片、视频和音频
- `image_generate` 可用 ChatGPT、OpenRouter、Antigravity、xAI 或 Muse（默认关闭）；另有 `video_generate`、`video_ask`、
  `audio_transcribe`、`audio_speak`，以及基于 ffmpeg 的 `media` 工具。[图片、视频与音频](docs/features.md#images-video-and-audio)

### 密钥、知识库和扩展
- 密钥按名字使用，输出中自动遮盖；粘贴到消息里的密钥会立即隐藏。[密钥](docs/features.md#secrets-extensions-the-wiki-and-documents)
- Pi 会查阅和写入的 PARA 知识库、按文件夹整理的文档，以及可以让 Pi 代写的投放式扩展；其中一些随 pi-phone 自带，
  在你于 Settings › Extensions 中打开前保持关闭。
  [知识库、文档、扩展](docs/features.md#secrets-extensions-the-wiki-and-documents)

### 机器和操作
- 通过 SSH 在其他机器上运行会话（Linux、macOS、Termux、Windows），从应用里安装工具，并接着那台机器上的 Pi 或 Claude Code 会话继续。
  [其他机器](docs/features.md#other-machines)
- 在你卡片批准的控制会话中，Pi 能操作这部手机上的应用，以及 Linux、Windows 和 macOS 机器上的桌面应用（在 Windows 和 macOS 上于后台进行，按元素的编号或标签）。
  [手机应用](docs/features.md#this-phones-apps)、[桌面应用](docs/features.md#your-machines-apps)

### 人员和应用
- 通过 Tailscale 让电脑和受邀的人访问，谁还打开着会话（包括你的其他设备），管理已登录的设备，和 Pi 语音通话，侧键助手，以及语音输入。
  [人员、设备与语音](docs/features.md#people-devices-and-voice)
- 终端、可撤销的“更改”、备份、存储清理，界面有英文、简体中文和越南语，从 GitHub 发布版更新。[应用](docs/features.md#the-app)
- 可在 Docker 中运行的服务器版和团队版。[服务器版与团队版](docs/features.md#server-and-team-edition)

## 安装

1. 从[最新发布版](https://github.com/picassio/pi-phone/releases/latest)下载 `pi-phone.apk`。
2. 在 arm64 的 Android 手机上打开它，并允许安装（侧载）。
3. 首次启动会解压运行环境（约一分钟），然后自动登录。
4. 登录一个模型提供方：⋯（会话菜单）› 提供方。

之后的更新通过应用本身完成；卸载会删除其中的会话和登录信息。要在 Linux 服务器上为个人或团队运行，见
[deploy/README.md](deploy/README.md)。

### 记忆与搜索所需的密钥

登录一个模型就能开始使用。再加两个密钥，知识库就有完整搜索，Pi 也能搜索网页：

| 密钥 | 填在哪里 | 开启什么 | 没有它时 |
|---|---|---|---|
| **OpenRouter** | ⋯ › 应用 › 提供方 › OpenRouter：登录，或填入在 [openrouter.ai/keys](https://openrouter.ai/keys) 获取的 API 密钥 | 知识库和文档的语义搜索（`wiki.embeddingModel`）、Jev 对知识库结果排序（`wiki.rerankModel`）、`browser_run` 使用 Jev，以及 OpenRouter 的图片、视频和 `video_ask` 模型 | 知识库只按关键词搜索，按它自己的顺序 |
| **DeepSeek API** | 在 [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys) 获取密钥，填在 ⋯ › 应用 › 提供方 › DeepSeek，再选 ⋯ › 应用 › 网络访问 › DeepSeek | 通过 DeepSeek 的 Search API 使用 `web_search`（约每 1,000 次搜索 0.75 美元）；同一个密钥也能用 DeepSeek 的模型 | `web_search` 需要其他提供方；DuckDuckGo 和 SearXNG 不需要密钥 |

为空闲会话写知识库记录的模型（`wiki.captureModel`）可以是你已登录的任何模型。
语义搜索和 Jev 排序每次花费不到一美分，计入花费。

## 第一步

1. 欢迎页会问应用语言、模型登录和手机权限，每一步都可以跳过。
2. **入门引导**（菜单 › 入门引导）是一个会话，Pi 只讲你选的主题。
3. 在会话列表点 **+ 新建**，选手机或机器上的文件夹来开始会话。消息框下的模型菜单用来选模型和思考强度。
4. 批准或拒绝 Pi 放进对话的卡片：有风险的命令、设置、登录、问题。
5. 改设置时，在会话菜单（⋯ › 应用）里打开，或直接告诉 Pi（“浏览器运行用 Jev”），再在卡片上允许。

更多见 [Every day](docs/features.md#every-day) 和 [Settings, and asking Pi instead](docs/features.md#settings-and-asking-pi-instead)（英文）。

## 架构与构建

```
android/   Android 外壳（Java）：WebView、运行 node 的前台服务、运行环境安装器、更新器
src/server pi-pocket 的服务器（已精简），加上 pi-phone 自己的部分（机器、位置、SSH 密钥、密钥、网页访问、
           文档、问答、知识库、截图、CI 监视、GitHub 登录、Claude Code 计费补丁）
web/       pi-pocket 的网页应用（Preact + htm，无构建步骤）
scripts/   Termux rootfs 与运行环境打包、OfficeCLI、版本、发布说明、网页导入检查、i18n 和文档链接检查、
           README 截图（readme-shots.ts：在电脑上运行，用 Chrome 截取演示应用）
test/      node:test
```

[DESIGN.md](DESIGN.md) 说明设计和各项决定；[HANDOVER.md](HANDOVER.md) 记录当前状态和下一步；[AGENTS.md](AGENTS.md)
是参与开发的规则（给人和智能体）。

```bash
npm install --ignore-scripts
npm run check   # tsc、网页导入检查、i18n 检查、文档链接检查
npm test        # node:test；界面测试需要 Chromium
node src/server/main.ts --port 8788 --data /tmp/pi-data --cwd /tmp   # 不带 Android 外壳单独运行服务器
```

APK 只由 GitHub Actions 构建（[.github/workflows/build-apk.yml](.github/workflows/build-apk.yml)）。

## 致谢

pi-phone 大部分是别人的成果，只是为手机把它们组合在了一起。感谢以下每一位。

### 基于

- **[Pi Pocket](https://github.com/TannerMidd/pi-pocket)**，作者 Tanner Middleton（MIT）。服务器和整个网页界面都始于 pi-pocket 0.14（提交 `e5456a8`），并为单用户手机应用做了精简。它的设计、持久化优先的架构，以及你看到的大部分界面都来自 pi-pocket。许可证：[LICENSE-pi-pocket](LICENSE-pi-pocket)。
- **[pi-termux-mobile](https://github.com/badlogic/pi-termux-mobile)**，作者 Mario Zechner（badlogic）。它提出了这个想法，并做出了第一个可用版本：嵌入 Termux 构建的二进制文件并运行 Pi 的 Android 应用。Android 外壳（WebView、前台服务、运行环境安装器）、`scripts/package-rootfs.ts` 背后的 Termux 包解析器以及 APK 工作流都从它开始（提交 `a36765b`）。该仓库没有许可证文件；这里在注明出处的前提下使用其代码，仍需向作者确认授权。
- **[Pi](https://github.com/earendil-works/pi)**，作者 Earendil（MIT）：`pi-durable`（持久化运行框架、工具、codemode、图片读取）、`pi-ai`（模型和提供方）、`pi-coding-agent`（登录、设置、会话、技能）、`pi-codemode`（QuickJS 沙箱）、`pi-env`（基于 SSH 的远程执行）和 `chord`。pi-phone 是围绕它们构建的应用。应用图标是 Pi 的标志（[pi.dev/logo.svg](https://pi.dev/logo.svg)），归 Pi 项目所有；pi-phone 是非官方应用，与 Earendil 或 Pi 项目没有关联，也未获得其背书。
- **[pi-para](https://github.com/picassio/pi-para)** 和 **[qmd-engine](https://github.com/picassio/qmd-1)**（MIT）：PARA 知识库及其工具、上下文和搜索。
- **[pi-cc-patch](https://github.com/picassio/pi-cc-patch)**（MIT）：Claude Code 计费转换，连同测试一起移植到 `src/server/cc-patch.ts`。
- **[pi-mono](https://github.com/badlogic/pi-mono)** v0.70.6（MIT）：其 Cloud Code Assist 提供方（`google-gemini-cli.ts`）和 Antigravity OAuth 客户端，是 `src/server/antigravity.ts` 的基础。
- **[pi-codex-imagegen](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/main/packages/pi-codex-imagegen)**，作者 Igor Warzocha（MIT，Copyright (c) 2026 Igor Warzocha）：`image_generate` 的 ChatGPT（Codex）路线、其图片端点、请求和请求头，移植到 `src/server/image-gen.ts`；见 `third_party/pi-codex-imagegen/`。
- **[sim-use](https://github.com/lycorp-jp/sim-use)**，作者 LY Corporation（Apache-2.0，Copyright 2026 LY Corporation）：手机控制的屏幕大纲（`src/server/phone-outline.ts`，来自它的 `AndroidOutlineRenderer` 和分类器）与无障碍服务（`PiAccessibility.java`、`PhoneControl.java`，来自它的设备桥的树、手势、输入和截屏处理），经移植并修改；见 `third_party/sim-use/`（其许可证和 NOTICE）。
- **[jev-ultrafast](https://github.com/browser-use/jev-ultrafast)**，作者 Browser Use（MIT，Copyright (c) 2026 Browser Use）：Pi 的浏览器用它的 `snapshot.js` 读取页面（改编为 `src/server/browser/snapshot.js`），并采用它的操作前检查（元素与观察时一致、在视野内、未被遮挡）。另有部分思路来自 [jev-ra](https://github.com/brnyxx/jev-ra)（MIT）和 [browser-use](https://github.com/browser-use/browser-use)（MIT）；浏览器面板的设计参考了 [Kuvo Code](https://github.com/serhatandic/kuvo-code)（只借鉴思路，未使用代码）。
- **[pi-roam-computer-use](https://github.com/badlogic/pi-roam-computer-use)**，作者 Mario Zechner（badlogic）（MIT，Copyright (c) 2026 Mario Zechner）：computer use 驱动程序的协议，以及按它的 `protocol.ts`、`driver-process.ts`、`drivers.ts` 写的驱动客户端（`src/server/computer/`）；见 `third_party/pi-roam-computer-use/`。
- **[Kurowire](https://github.com/pasevin/kurowire)**，作者 Aleksandr Pasevin（MIT，Copyright (c) 2026 Aleksandr Pasevin）：网格的 Kuro 脸（路径、情绪和动作）、相机几何、手势、收起与远观卡片和悬浮控件，以及连线和它们的寻路（v0.18），从 React 移植到 `src/extensions-bundled/grid/` 中的网格扩展；见 `third_party/kurowire/`。

### 贡献

- **[@yichan002](https://github.com/yichan002)**（[#3](https://github.com/picassio/pi-phone/pull/3)）：把 pi-phone 作为手机数字助理、打开时消息框即在聆听的想法和第一版实现。助手面板由此而来。

### 内置与使用

- **[Termux](https://termux.dev)**：应用用户空间中的每个二进制文件都来自 [termux-packages](https://github.com/termux/termux-packages) 的构建（Node.js、bash、coreutils、git、gh、OpenSSH、ripgrep、fd、npm 及其依赖库），从 Termux 仓库下载，并对照其 SHA-256 索引校验；[termux-exec](https://github.com/termux/termux-exec) 让它们的脚本得以运行。各软件包保留各自的许可证；构建产出的 `termux-packages.json` 列出了确切的软件包及版本。
- **[xterm.js](https://github.com/xtermjs/xterm.js)**（MIT）：终端。
- **[Preact](https://preactjs.com)**（MIT）、**[htm](https://github.com/developit/htm)**（Apache-2.0）、**[marked](https://github.com/markedjs/marked)**（MIT）、**[DOMPurify](https://github.com/cure53/DOMPurify)**（MPL-2.0 或 Apache-2.0）、**[node-qrcode](https://github.com/soldair/node-qrcode)**（MIT）：网页应用。
- **[OfficeCLI](https://github.com/iOfficeAI/OfficeCLI)**，作者 iOfficeAI（Apache-2.0）：Office 文件处理，在我们的分叉 [picassio/OfficeCLI](https://github.com/picassio/OfficeCLI) 中为 Android（NativeAOT）构建，其技能位于 `third_party/officecli/`。
- **[effective-html](https://github.com/plannotator/effective-html)**，作者 plannotator（MIT）：位于 `third_party/effective-html/` 的 HTML 设计技能。
- **[OpenDesign](https://github.com/nexu-io/open-design)**，作者 nexu-io（Apache-2.0）：其设计系统、五个演示模板（作者 Zara Zhang，MIT）和 GSAP 技能（作者 GreenSock，MIT），连同各自的许可证位于 `third_party/open-design/`。
- **[motion-video-kit](https://github.com/echris6/motion-video-kit)**，作者 echris6（MIT）：位于 `third_party/motion-video-kit/` 的 `business-motion-film` 技能。
- **[unslop](https://github.com/heydamir/unslop)**，作者 Damir Sokolovsky（[@heydamir](https://x.com/heydamir)，CC BY 4.0）：位于 `third_party/heydamir-unslop/` 的 `unslop` 技能，pi-phone 加了一条注释。
- **[Impeccable](https://github.com/pbakaus/impeccable)**，作者 Paul Bakaus（Apache 2.0）：其检测器中的九条规则，在截图的布局检查里重新实现；其 craft floor 中的三条，改写后放入 unslop 的注释；许可证和清单位于 `third_party/impeccable/`。
- **[jakubkrehel/skills](https://github.com/jakubkrehel/skills)**，作者 Jakub Krehel（MIT）：auton-ui 验证过的 better-ui 和 better-typography 检查（同心圆角、等宽数字、静态 CSS 迹象），与 unslop 的色条和渐变迹象一起在截图的布局检查里重新实现；许可证和清单位于 `third_party/jakubkrehel-skills/`。
- **[huashu-design](https://github.com/alchaincyf/huashu-design)**，作者 alchaincyf（MIT）：三方向流程、借鉴方法、色彩与字体、素材和 92 种风格目录，改写为 `design-artifact` 的参考文档，附七张总览图；许可证和清单位于 `third_party/huashu-design/`。
- **[pi-review](https://github.com/earendil-works/pi-review)**，作者 Earendil（MIT）：它的审查准则，原样保存在 `third_party/pi-review/`，`/review` 的子代理按它审查。
- **[pi-better](https://github.com/nicobailon/pi-better)**，作者 Nico Bailon（MIT）：移植为 `/better`，其 `helper.md` 和 `brief.md` 原样保存在 `third_party/pi-better/`。helper.md 基于 [Felix Rieseberg](https://felixrieseberg.com/how-to-be-more-ambitious-a-tutorial-for-humans-with-models/#depth) 的 “How to be more ambitious: A tutorial for humans with models” 中的 “Depth” 提示。
- **[pstack](https://github.com/cursor/plugins/tree/main/pstack)**，作者 Lauren Tan（[@poteto](https://github.com/poteto)，MIT）：位于 `third_party/pstack-statechart/` 的 `statechart` 技能，以 Kevin T. Ngo 的 **[statechart-art](https://github.com/kevintngo/statechart-art)**（MIT）中的四个奶茶店模型为示例；以及位于 `third_party/pstack/` 的十三个技能，即 pstack 命令。
- **[TLA+ tools](https://github.com/tlaplus/tlaplus)**（MIT）：TLC，以及 **[Eclipse Temurin](https://adoptium.net)**（GPLv2 附 Classpath Exception）：它的 Java，从各自的发布版安装到机器上，并内置于服务器版镜像中。
- **[ripgrep](https://github.com/BurntSushi/ripgrep)**（MIT 或 Unlicense）和 **[fd](https://github.com/sharkdp/fd)**（MIT 或 Apache-2.0）：从它们各自的发布版安装到机器上。
- **[FFmpeg](https://ffmpeg.org)**（这些构建为 GPL）：安装到机器上，由各机器自行从 [BtbN 的 FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds)（Linux、Windows；GPLv3）和 [Martin Riedl 的构建](https://ffmpeg.martin-riedl.de)（macOS；GPL，以 `--enable-nonfree` 构建，因此仅供该机器自用）下载。pi-phone 不携带也不再分发它们。
- **[HyperFrames](https://github.com/heygen-com/hyperframes)**，作者 HeyGen（Apache-2.0）：把 HTML 渲染成视频，按 `third_party/hyperframes/` 中固定的 lockfile 从 npm 安装到机器上，由来自 nodejs.org 的 **[Node.js](https://nodejs.org)**（MIT）运行。
- **[libheif-js](https://github.com/catdad-experiments/libheif-js)**，作者 Kiril Vatev（LGPL-3.0；libheif 作者 Dirk Farin 和 struktur AG，LGPL-3.0）：以 WebAssembly 把 HEIC 和 HEIF 照片解码为 JPEG。它不是 MIT：它作为独立的 npm 包随附（`node_modules/libheif-js`，许可证在旁），从那里加载且未经修改，因此可以换成它的其他构建；源代码见链接。一同使用的还有 **[heic-convert](https://github.com/catdad-experiments/heic-convert)** 和 heic-decode（Kiril Vatev，ISC）、**[jpeg-js](https://github.com/jpeg-js/jpeg-js)**（BSD-3-Clause）和 **[pngjs](https://github.com/pngjs/pngjs)**（MIT）。
- **[open-computer-use](https://github.com/iFurySt/open-computer-use)**，作者 Leo（iFurySt）（MIT，Copyright (c) 2026 Leo）：机器上的电脑操作（ocu），在我们的分叉 [picassio/open-computer-use](https://github.com/picassio/open-computer-use) 中构建（标出并拒绝密码框），作为机器工具安装；其许可证和声明见 `third_party/open-computer-use/`。
- **agent-board** 和 **ACS（agent-crew）**，作者 Picassio（MIT）：项目功能的任务类型、状态和任务协议，以及看板的设计。
- **[pi-web-access](https://github.com/nicobailon/pi-web-access)**，作者 Nico Bailon（MIT）：`web_search` 和 `fetch_content`，以及从它移植到 `src/server/web/providers/` 的 37 个搜索提供方。
- **[markit](https://github.com/shift-labs-ai/markit)**，作者 Shift Labs（MIT）：把文档转为 Markdown，通过我们的分叉 [picassio/markit](https://github.com/picassio/markit)（npm 包 `markit-engine`）使用，该分叉增加了 Android 构建。
- **[Readability](https://github.com/mozilla/readability)**（Apache-2.0）、**[linkedom](https://github.com/WebReflection/linkedom)**（ISC）和 **[Turndown](https://github.com/mixmark-io/turndown)**（MIT）：把网页转为 Markdown。
- **[pi-interview](https://github.com/nicobailon/pi-interview-tool)**，作者 Nico Bailon（MIT）：`interview` 工具的问题格式、校验以及回传给 Pi 的答案，移植到了 `src/server/interviews.ts`；表单界面是 pi-phone 自己的。
- **[KaTeX](https://katex.org)**（MIT）：回复和知识库页面中的数学公式。
- **[Open Intelligent UI](https://github.com/thesysdev/open-intelligent-ui)**，作者 Thesys（MIT）：交互式回答的组件库，位于 `third_party/open-intelligent-ui/`，基于 **[OpenUI](https://github.com/thesysdev/openui)**（`@openuidev/react-lang`，MIT）、**[React](https://react.dev)**（MIT）、**[MapLibre GL JS](https://maplibre.org)**（BSD-3-Clause）、**[Lucide](https://lucide.dev)**（ISC）和 **[Zod](https://zod.dev)**（MIT）。地图使用 [OpenFreeMap](https://openfreemap.org) 提供的 [OpenStreetMap](https://www.openstreetmap.org/copyright) 数据瓦片和公共 [OSRM](https://project-osrm.org) 服务器；照片来自维基百科和维基共享资源，遵循各自的许可。
- **[pele](https://github.com/obsidianmd/pele)**，作者 kepano（MIT）：回复和知识库页面中的 Mermaid 图表。
- **[Photon](https://github.com/silvia-odwyer/photon)**（Apache-2.0）：基于 WebAssembly 的图片缩放。
- **[quickjs-wasi](https://github.com/vercel-labs/quickjs-wasi)**（MIT）：codemode 沙箱。
- **[jiti](https://github.com/unjs/jiti)**、**[undici](https://github.com/nodejs/undici)**、**[ws](https://github.com/websockets/ws)**（MIT）。
- 字体：**[JetBrains Mono](https://github.com/JetBrains/JetBrainsMono)** 和 **[Geist](https://vercel.com/font)**（SIL Open Font License 1.1；见 `web/fonts/`）。

### 借鉴

- **[pi-subagent](https://github.com/badlogic/pi-subagent)**，作者 Mario Zechner：最初的设计中指定以它的子代理体验为蓝本（这里的子代理实现来自 pi-pocket）。
- **[pi-browser](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/main/packages/pi-browser)**，作者 Igor Warzocha（howaboua，MIT）：`browser_attach` 的标签页归属（Pi 的标签页在后台打开，它们打开的窗口按 Chrome 的 opener 归 Pi，所有者的标签页不动）、使用浏览器自己的连接，以及找到在 `chrome://inspect/#remote-debugging` 打开了远程调试的浏览器（仅借鉴设计，未复制代码）。
- **[pstack](https://github.com/cursor/plugins/tree/main/pstack)**（interrogate），作者 Lauren Tan：看板规则“一项发现只有在一次运行证明它之后才算数”（仅借鉴措辞）。
- **[T3 Code](https://github.com/pingdotgg/t3code)**，作者 Ping（MIT）：内联产物借鉴其可视化回复（`html_render`）：回复上方跟随主题的页面、shadcn/ui 的变量名、主题先放在页面地址中再通过消息更新、框架高度适配页面报告的高度、链接交给应用打开、发布时嵌入本地图片、512 KB 上限、缩放与全屏。为 pi-phone 重写（artifact 工具的 `inline`，应用自己的配色）。

## 许可证

pi-phone 自身的代码采用 [MIT](LICENSE) 许可证。上述各部分保留各自的许可证：本仓库中 pi-pocket 的代码仍遵循其 MIT 许可证
（[LICENSE-pi-pocket](LICENSE-pi-pocket)），内置的 Termux 软件包遵循各自的许可证。用作图标的 Pi 标志归 Pi 项目所有，不受 pi-phone 许可证约束。
