# 墨引 · AI 小说工坊（NovelStudio）

> 左侧是 AI 写作工作台，右侧是真正的浏览器：稿子写完后，程序会像人一样一个字一个字地敲进作者后台。

墨引是一个跑在 Windows 本机的 Electron 桌面应用。它把「AI 生成设定/大纲/正文」「训练素材库（风格参考）」「内置浏览器 + 真人打字仿真」「自动切章并上架」串成一条流水线，直接对接真实平台：番茄小说 / 七猫中文网平台。

## 下载安装包

不想装 Node 环境的话，直接下现成的 Windows 包：

| 版本 | 文件 | 说明 |
| --- | --- | --- |
| **v2.0.4（最新）** | [Moyin-NovelStudio-Setup-2.0.4-x64.exe](https://github.com/jianbaobao/NovelStudio/releases/download/v2.0.4/Moyin-NovelStudio-Setup-2.0.4-x64.exe) | 安装版（79 MB）：选目录、建快捷方式、可卸载 —— **推荐** |
|  | [Moyin-NovelStudio-Portable-2.0.4-x64.zip](https://github.com/jianbaobao/NovelStudio/releases/download/v2.0.4/Moyin-NovelStudio-Portable-2.0.4-x64.zip) | ZIP 便携版（108 MB）：解压到任意目录，运行 `墨引.exe`，**不写临时目录** |
|  | [Moyin-NovelStudio-Portable-2.0.4.exe](https://github.com/jianbaobao/NovelStudio/releases/download/v2.0.4/Moyin-NovelStudio-Portable-2.0.4.exe) | 单文件便携版（78 MB）：首次启动自解压到 `%TEMP%`，磁盘紧张时容易出错 |
| v2.0.3 | [Releases / v2.0.3](https://github.com/jianbaobao/NovelStudio/releases/tag/v2.0.3) | 旧版，保留可回滚 |

> **v2.0.4 改了什么：后台只进一次，后面的章节不再重走导航**
> 以前每传一章都要重新来一遍「检查登录 → 打开作品列表 → 找《书名》 → 点章节管理 → 读链接跳转」。现在：
> - 第一次进到「章节管理」就把这个地址记住（`rememberBookNav`）
> - 一章发完主动回到章节管理页，下一章直接点「新建章节」
> - 万一被弹回别处，只做**一次跳转**回到章节管理，不再走作品列表
> - 顺带修：停在**已有章节**的编辑页时不再硬写（防止新章节内容覆盖上一章）；「清理草稿」现在会自己带上书名进作品页（以前没进过作品就报「没能进入作品章节页」）
>
> 真机实测（番茄，2 章连发，发布试跑）：第 1 章走完整导航，第 2 章日志只剩 `「新建章节」是链接，直接跳到 …`，「直接回到章节管理页（不再重走作品列表）」。

> **v2.0.3 改了什么：正文改成直接复制粘贴，不再逐字打字**
> 「创作台 → 正文写入方式」默认 **复制粘贴 · 秒填**：清空正文并回读确认为空后，把整章写进系统剪贴板，再发一次真实的 Ctrl+V（CDP 带 `commands:['paste']`）贴进编辑器；失败自动退回 Electron 粘贴命令 → 一次性 `insertText` → 分块写入。
> 一章 3000 字从「逐字敲两分多钟」变成**一秒贴完**，也不会再出现逐字打字中途焦点丢失、正文错位的问题。
> 想回到拟人打字：把「正文写入方式」改成「逐字打字 · 拟人」，旁边的打字速度选择才会生效。
>
> 真机实测（番茄，发布试跑只填不发）：`整段粘贴正文（1588 字）→ 粘贴结果：1588 字（目标 1588 字），结尾一致`。
>
> **v2.0.2 修了什么（都是真机实测出来的）**

> **v2.0.2 修了什么（都是真机实测出来的）**
> 1. **正文错位**：编辑器里残留旧正文时，「全选 + 退格」清不干净，导致打字从中间插入、整章乱序（实测第 1 章只落下 568/2853 字且开头错位）。现在清空后会**回读确认真的为空**，清不掉就改用整段写入，写完再校验结尾是否一致。
> 2. **审核拒答混进正文**：服务商中途吐一句 `Inappropriate input/output rejected for security reasons` 时，原来会被当成正文存进章节。现在一出现就掐断并报「模型拒答」，同时 `sanitizeContent` 兜底剔除。
> 3. **「重传失败」报 `deps is not defined`**（v2.0.1 已修）：「失败章节」按钮恢复正常。

> 单文件便携版会把约 190 MB 运行时解压到临时目录。**如果 C 盘或 `%TEMP%` 所在盘剩余空间不足，内层 `墨引.exe` 会被写坏，双击报「应用程序无法正常启动 (0xc000007b)」。** 遇到这个错误就改用上面的 **ZIP 便携版**（解压即用，不占临时空间），或者用安装版。

装过一次之后就不必再手动下载了：**应用内置 OTA 升级** —— 点右下角版本号即可检查更新、看更新说明、下载并静默安装。

全部版本见 [Releases](https://github.com/jianbaobao/NovelStudio/releases)。应用未做代码签名，Windows 可能提示「未知发布者」，选择「仍要运行」即可。

---

## 定位

- **给谁用**：个人网文作者、单人工作室。用于加速「构思 → 成稿 → 上传发布」这条重复劳动链，而不是批量刷量。
- **怎么用**：全本地运行，双击 `启动.cmd` 即开即用；没有云服务、不需要注册账号。
- **写什么**：默认支持玄幻仙侠 / 都市异能 / 科幻末世 / 悬疑灵异 / 历史军事 / 游戏竞技 / 言情甜宠 / 古言宅斗 八大题材的设定与正文生成，可按方向自由定制。
- **双引擎**：填了 API Key 走在线大模型；没填则自动切换到内置离线写作引擎（可用、连贯，但文笔朴素，适合先把流程跑通）。
- **安全边界**：本版不含沙盒站点，发布目标只有番茄小说 / 七猫中文网两个真实平台，需要你自己登录账号并承担合规责任（见「风险与合规提示」）。
- **试跑建议**：不确定效果时，用「只写不发布」或「发布试跑」先看内容，确认无误再上架。

---

## 界面预览

![主界面](docs/screens/ui-1440x900.png)

| 首次启动引导（选服务商 → 定方向 → 试跑一章） | AI 服务商（多端点切换 + 测试连接） |
| --- | --- |
| ![引导](docs/screens/ui-onboard.png) | ![AI 服务商](docs/screens/ui-ai.png) |

![内置 OTA 升级](docs/screens/ui-update.png)

![训练数据库](docs/screens/db-1180x780.png)

> 训练库窗口里可以一键挂载外部知识库目录（只读索引），左侧会列出挂载点、文件数与分类分布。

## 功能清单

### 1. AI 创作工作区

- **方向 → 设定 → 大纲**：在「创作台」写一句方向（或点现成题材胶囊），一键生成书名、题材、标签、简介、主角四要素、金手指、基调、世界观与 12 章分卷大纲；生成结果都可在「设定」页手工改。
- **逐章写作**：按大纲一章一章往下写，带前情摘要与连续性约束，写完自动回写章节标题、正文、摘要与字数。
- **创作参数**：本次生成章节数（1–200）、单章目标字数（1500 / 2200 / 2600 / 3200 / 4000）、发布平台、是否引用训练库风格样本、是否写完自动上架。
- **实时进度**：任务队列串行执行，界面实时显示阶段（生成设定 / AI 写作 / 真人打字 / 发布）、百分比与 AI 流式输出预览，可随时「停止」。
- **章节管理**：章节列表 + 标题/正文编辑器 + 「发布此章」（只补发这一章，不重复回填作品信息，适合修稿后重发）。
- **自动保存**：停止输入约 1.2 秒自动落盘；切换章节前先保存当前章；保存后左侧章节目录的标题与字数同步刷新，状态胶囊显示「未保存… / 已保存」。
- **双引擎切换**：设置页可填 Base URL（OpenAI 兼容的 `/v1` 接口）、模型名、API Key、温度、最大输出 tokens；引擎模式可选「自动 / 强制 API / 强制离线」。默认 `https://api.deepseek.com/v1` + `deepseek-chat`。

### 2. 训练数据库（自动索引 + AI 归类）

- **导入即分析**：支持 `.txt .md .markdown .json .csv`，编码不限（UTF-8 / UTF-16 / GB18030 自动识别），导入瞬间完成分段、自动归类、标签抽取、风格画像与摘要，无需等待。
- **自动分段**：按空行切段后聚合成约 520 字（可配）的检索片段，长篇素材也能精确定位。
- **自动归类**：八大题材的关键词密度打分（阈值默认 0.22），分不出来就归到「综合素材」；同时识别系统流 / 重生流 / 穿越流 / 无敌流 / 打脸流 / 升级流 / 种田经营 / 双强对抗八类桥段标签。
- **风格画像**：字数、句数、段数、平均句长、平均段长、对话占比、感叹号率、问号率、用字丰富度，一眼看出素材的「手感」。
- **AI 深度归类**：把归类、摘要、标签、可复用技法交给大模型再判一次（无 Key 时用离线规则引擎），可单篇分析或一键全量分析。
- **编码自动识别**：导入时自动嗅探 UTF-8（带/不带 BOM）、UTF-16LE/BE、GB18030/GBK（Windows 上网文 txt 常见编码），并转成统一文本；数据库列表与详情会显示「UTF-8 / GB18030 / UTF-16LE」等编码标签，不用手工转码。
- **内容去重**：按「换行归一 + 去首尾空白 + sha256」生成内容指纹；同一篇文稿即使换个编码再导入，也会被判为重复——重复项不入库、不重复分段、不动索引，界面提示「重复已跳过」。
- **BM25 索引**：导入后自动建索引，写作时按题材抽取 4 段最贴近的风格样本喂给模型；数据库是独立窗口，支持全文搜索、重建索引、查看分段、删除素材。
- **AI 操作员（Agent）**：创建作品时先走规则流程（选择器 → 文案 → OCR），失败后由模型根据页面结构自己决定点哪里、填什么、选哪个下拉，最多 14 步。
- **风控验证识别**：番茄/七猫的滑块验证（secsdk、TTGCaptcha）会被自动识别，程序暂停等你手动通过后再继续；配合拟人化鼠标移动，降低被判脚本的概率。
- **OCR 视觉兜底**：DOM 选择器全部失效时，自动截图 + 系统 OCR（离线）识别屏幕文字，按坐标真实点击与输入；新建作品、填表、点「下一步」都能走这条路。
- **自动新建作品**：首次上架前会在平台后台自动点「新建作品」，把书名、简介、主角、标签填好并创建，再发第一章；建过之后不会重复建。
- **可中断的任务**：点「停止」会立刻 abort 当前请求（HTTP 流 + 打字循环同时中断），不再是"点了没反应"；4 秒内没停下按钮会变成「强制结束」，卡死时也有兜底。
- **实时 token 统计**：写作时面板实时显示「输出 tokens / tok/s / 缓存命中% / 输入 tokens」，每章结束时把真实用量写进章节记录；服务商返回 usage 时用真实值（DeepSeek 的 `prompt_cache_hit_tokens`、Anthropic 的 `cache_read_input_tokens`），否则按字符估算并标注。
- **发布前体检**：章节页「发布前体检」一键扫描——红线词/风险词分级、手机号微信号网址、标点异常、复制粘贴的重复段落、字数与标题长度，点问题可直接跳到正文位置。
- **外部知识库挂载（只读）**：可以把任意文件夹（例如自建的网文知识库、资料库）挂载进来，程序**只读索引、不复制、不改动**原文件；支持 `.md .txt .json .csv .yml`，自动按目录名归类（写作技法/风格档案/结构模型/人物塑造/设定体系/爽点追读/合规平台/外部情报/提炼卡/语料/脚本工具），检索时自动折叠 `raw/xxx.json` 与同名 `.md` 的重复项，写作时把命中的技法片段一起喂给模型。

### 3. 内置浏览器

- 右侧是**真正的 Chromium 面板**（`WebContentsView`），不是 iframe：能登录、能扫码、能拖拽、能开 DevTools。
- **多标签**：番茄 / 七猫 / 任意网址各自独立标签，站点之间会话互不干扰。
- **登录态持久化**：每个站点用独立的 `persist:<站点>` 分区，登录一次，下次启动仍是登录状态。
- **真实平台直连**：内置浏览器分别用独立会话打开番茄作家助手、七猫作家助手，扫码或密码登录一次即可长期复用。
- **可调试**：面板加载失败、按钮点不到时，直接开 DevTools 看页面结构；更省事的是在设置页「平台与选择器」点「录制」直接点选元素绑定（见功能 6）。

### 4. 真人打字仿真

- 正文不是一次性 `fill` 进去，而是通过 CDP 逐字派发真实输入事件（会触发 `beforeinput` / `input`），页面上的字数统计、自动保存、输入监听都会正常响应。
- 可调节奏：基础击键间隔（默认 46ms）、抖动（34ms）、标点停顿（210ms）、段落停顿（620ms）、长停顿（每 90 字一次，900ms）、错字率（1.2%，打完立刻回删）、首次聚焦延迟、打完等待。
- **速度倍率**：设置里可整体倍速，赶时间用 2–3 倍，追求自然用 1 倍或更慢。
- 实时进度：每 20 字回传一次 `typed/total`，界面显示「第 N 章 42%」，任务卡片同步百分比与预计剩余时间。

### 5. 自动切章 + 自定义章节数 + 自动上架

- **自定义章节数**：创作台「本次生成章节数」就是总的产出章数，据此循环「写作 → 上架」直到写满为止。
- **发布节奏**：创作台新增「发布节奏」下拉——「边写边发（每章写完立即上架）」或「先写完再发（更省浏览器操作）」，对应任务的 `batchSize`，选择会记到 `settings.json` 的 `writing.batchMode`。
- **自动切章**：每章发布完，自动在后台寻找「新建章节 / 新增章节 / 写新章节 / 下一章 / 继续写作」入口进入下一章编辑器，找不到就报错停下并截图留证。
- **自动上架**：逐章「填标题 → 逐字写正文 → 点发布 → 等待确认」，发布成功用三种信号判定（出现「发布成功/已提交/审核中」等文案、URL 跳转、正文被清空），任一命中即视为成功。
- **失败处理**：默认失败重试 2 次，重试之间重新打开编辑页；仍失败则按设置「遇错停止」或「跳过继续」，失败现场截图存到数据目录 `shots/`，同时在「实时进度」卡片下方生成「截图 · 第N章」按钮，点开即可查看。
- **发布前字数校验**：打字结束、点发布之前会读一次页面正文长度，与本地字数比对；低于 95% 时在任务日志给出「可能漏字」警告（不阻断发布），并把页面字数写入章节的 `verifyWords` 字段。
- **作品信息回填**：首次发布时自动填书名 / 简介 / 主角 / 标签并提交（可在设置里关掉）。

### 6. 选择器录制器（可视化绑定，重点）

- **设置页「平台与选择器」卡片**：站点页签（番茄 / 七猫）+ 站点名称 / `baseUrl` / `loginPath` / `workbenchPath`，以及 10 个字段：书名、简介、主角、标签、提交作品、章节名、正文编辑区、新建章节、保存草稿、发布按钮。
- **点「录制」即可绑定**：字段右侧点「录制」→ 右侧内置浏览器进入选元素模式（鼠标移动高亮、单击确定、Esc 取消）→ 自动生成唯一 CSS 选择器（优先 `id`，其次 `tag.class`，再 `nth-of-type` 兜底）→ 立刻做一次定位测试，命中绿色、未命中红色。
- **「测试」按钮**：用当前选择器在页面上定位并高亮闪一下，可随时验证是不是点到了对的元素。
- **留空仍走启发式**：没录制的字段仍用原来的关键词/形状启发式定位；录制后优先使用配置的选择器。
- **已知限制**：不能跨 iframe 录制；元素在 shadow DOM 里抓不到；页面结构大改后需要重录。
- **实现位置**：录制逻辑在 `app/browser/picker.js`，训练库编码/去重在 `app/util/textfile.js`；`tests/picker.cjs` 是独立端到端自测，覆盖选择器录制 + 章节自动保存 + 导出全书。

---

## 快速开始

### 环境要求

| 项目 | 要求 |
| --- | --- |
| 系统 | Windows 10 / 11（64 位，已实测）；macOS 11+ / Linux（脚本已就绪，详见「跨系统支持」一节） |
| Node.js | 18 或更高（**仅首次安装依赖需要**；已装好 `node_modules` 后启动不需要） |
| 磁盘 | 约 400 MB（Electron 运行时约 300 MB） |
| 网络 | 首次安装依赖需要联网（默认走 npmmirror 镜像） |

> **放在网络共享盘运行时**：`启动.cmd` 会自动把程序镜像到本机缓存（`%LOCALAPPDATA%\NovelStudio`）再启动——Chromium 在网络盘上直接跑容易出现 GPU 进程启动失败/卡顿。数据仍保存在 `%APPDATA%\novelstudio`，不会因为缓存更新而丢失。想彻底省事，建议把整个 `NovelStudio` 文件夹复制到本地磁盘（如 `D:\NovelStudio`）再运行。

### 三步跑起来

1. **双击 `启动.cmd`**。首次运行会自动检测并安装 Electron 运行时（设置了 `ELECTRON_MIRROR=https://registry.npmmirror.com/-/binary/electron/`），装完自动开窗。安装失败会给出中文提示；也可以先单独双击 `安装依赖.cmd`。
   - 第一次打开会弹出**三步引导**：选 AI 服务商（可当场测试连接，也可以先用离线引擎）→ 填作品名与方向 → 一键先写一章看效果。点「跳过引导」随时可退出，之后不再出现。
2. **新建作品**：标题栏「未选择作品」→ 新建 → 在「创作台」填一句方向 → 「生成设定与大纲」。
3. **先看效果再上架**：平台选「番茄小说」或「七猫中文网」→ 先点「只写不发布」看内容，或勾「发布试跑」→ 确认满意后再点「自动创作 + 上架」。

### 换成真实平台

打开右侧浏览器 → 「番茄作家助手」或「七猫作家助手」→ **手动登录**（扫码/密码/验证码都在这步完成）→ 到设置「平台与选择器」核对 `baseUrl` / `loginPath` / `workbenchPath`，并用「录制」把 10 个字段的元素点一遍 → 先用「只写不发布」验证文风，再用 1 章试发。详细步骤见下一节。

### 开发者方式启动

```bat
cd /d D:\NovelStudio
npm install
npm start
```

跑一遍单元自测（可选）：

```bat
npm run test:unit
```

跑独立端到端自测（可选，会开窗自动走一遍：选择器录制 + 章节自动保存 + 导出全书）：

```bat
node_modules\electron\dist\electron.exe . --e2e-picker
```

> **硬件加速**：默认关闭（内置浏览器是纯软件合成，足够流畅；能避免部分显卡驱动 / 远程桌面 / 网络盘下 GPU 进程拉起失败导致闪退）。确有需要时设环境变量 `NS_ENABLE_GPU=1` 再启动。
> **多实例 / 测试**：设了 `NS_DATA_DIR` 时，Chromium 的缓存与登录态也会跟着隔离到该目录下的 `_chromium/`，避免多开时的缓存锁冲突。

想隔离数据（不污染日常数据目录）：

```bat
set NS_DATA_DIR=D:\ns-test-data
npm start
```

重新生成应用图标（纯 Node，无第三方依赖，可重复执行）：

```bat
node tools\make-icon.cjs
```

生成物是 `app/renderer/icon.png`（512×512 RGBA），文件头必须是 `89 50 4E 47 0D 0A 1A 0A`；校验命令：

```bat
node -e "const b=require('fs').readFileSync('app/renderer/icon.png');console.log(b.slice(0,8).toString('hex'))"
```

---

## 跨系统支持（Windows / macOS / Linux）

业务代码不区分平台：数据目录走 Electron 的 `app.getPath('userData')`，浏览器自动化走 Chromium 自带调试通道，界面是纯 HTML/CSS/JS。跨系统的差异只有两件事——怎么启动、怎么打包，分别由仓库根目录的启动脚本和 `package.json` 的 `build` 字段处理。

**实测范围**：只有 Windows 的启动与打包在真机验证过；macOS 与 Linux 的启动脚本、打包配置、CI 已就绪，但**尚未在真机跑过完整流程**（启动 → 写作 → 浏览器自动化 → 安装产物），请按本节排查。

### 支持矩阵

| 系统 | 版本要求 | 状态 | 启动方式 |
| --- | --- | --- | --- |
| Windows | 10 / 11（64 位） | 已实测 | 双击 `启动.cmd`；成品为 NSIS 安装版 + 便携版 |
| macOS | 11 及以上（Intel / Apple Silicon） | 源码运行 + dmg 打包脚本已就绪，未实测 | 双击 `启动.command`，或终端 `bash start.sh` |
| Linux | x64，glibc 2.28+（Ubuntu 20.04+ / Debian 10+ / Fedora 30+ 一类） | AppImage 打包脚本已就绪，未实测 | 终端 `bash start.sh`；AppImage 运行需 libfuse2 |

### 各系统启动方式

| 系统 | 日常使用 | 开发者 |
| --- | --- | --- |
| Windows | 双击 `启动.cmd` | `npm start` |
| macOS | 双击 `启动.command`（首次可能要右键 → 打开），或终端 `bash start.sh` | `npm start` |
| Linux | 终端 `bash start.sh`（文件管理器里双击 `启动.command` 需允许「运行」） | `npm start` |

`start.sh` 与 `启动.cmd` 做的是同一件事：

1. `cd` 到脚本所在目录，不依赖当前工作目录；
2. 没有 `node_modules/electron` 时，设置 `ELECTRON_MIRROR=https://registry.npmmirror.com/-/binary/electron/` 执行 `npm install`；默认源失败会自动换 `npm_config_registry=https://registry.npmmirror.com/` 重试一次，仍失败打印中英文双语排查提示；
3. 按系统定位运行时：macOS 是 `node_modules/electron/dist/Electron.app/Contents/MacOS/Electron`，Linux 是 `node_modules/electron/dist/electron`；
4. 用 `exec` 启动，stdout / stderr 直接留在终端，`Ctrl+C` 即退出应用。

**权限**：从 Windows 共享盘、压缩包或 U 盘拷到 macOS / Linux 后可执行位会丢，补一次即可：

```bash
cd /path/to/NovelStudio
chmod +x start.sh 启动.command
```

`启动.command` 对 `start.sh` 做了兜底（没有执行权限时用 `bash` 执行），所以只补 `启动.command` 也能双击用；直接 `bash start.sh` 同样不依赖权限位。

### 各系统打包命令

| 系统 | 命令 | 产物（`release/`） |
| --- | --- | --- |
| Windows | `npm run dist` | NSIS 安装版 `.exe` + 便携版 `.exe` |
| macOS | `npm run dist:mac` | `.dmg` + `-mac.zip` |
| Linux | `npm run dist:linux` | `.AppImage` |

- 两条命令分别对应 `electron-builder --mac dmg zip` 与 `electron-builder --linux AppImage`，配置写在同一份 `package.json` 的 `build.mac` / `build.linux` 里，产物名由其中的 `artifactName` 决定；
- Electron 不支持交叉打包：dmg 只能在 macOS 上打，AppImage 只能在 Linux 上打（Windows 包也只在 Windows 上打过）；
- 三平台产物都没有代码签名：Windows 提示「未知发布者」，macOS 提示「无法验证开发者」，Linux 无需签名；
- 国内网络先设 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`，否则 NSIS / winCodeSign 下载会卡住；
- 仓库自带两个 GitHub Actions：`.github/workflows/ci.yml` 在三系统跑单元测试，`.github/workflows/release.yml` 在打 `v*` tag 或手动触发时三系统各出一份产物并作为 artifact 上传。

### 数据目录（随系统自动切换）

数据目录由 `app/main/main.js` 的 `dataDir()` 用 `app.getPath('userData')` 推导，再拼一层 `novelstudio`；`userData` 的目录名取自 `productName`（墨引），所以实际路径形如 `%APPDATA%\墨引\novelstudio`：

| 系统 | 根目录 | 实际数据目录 |
| --- | --- | --- |
| Windows | `%APPDATA%` | `%APPDATA%\墨引\novelstudio` |
| macOS | `~/Library/Application Support` | `~/Library/Application Support/墨引/novelstudio` |
| Linux | `~/.config`（设了 `XDG_CONFIG_HOME` 时以该变量为准） | `~/.config/墨引/novelstudio` |

- 旧文档里把 Windows 路径简写成 `%APPDATA%\novelstudio`，实际多一层产品名目录，以应用内「设置 → 数据目录」显示的实际路径为准；
- 换系统不会自动迁移数据，迁移时把整个数据目录拷过去即可（界面「设置 → 数据目录」能一键打开当前路径）；
- 环境变量 `NS_DATA_DIR` 优先级最高，可指到任意目录做试验；设了它以后 Chromium 的缓存与登录态也会挪到该目录下的 `_chromium/`。

### Linux 注意事项

- **中文字体**：没装 CJK 字体的发行版会把界面中文显示成方块。Debian / Ubuntu 执行 `sudo apt install fonts-noto-cjk fonts-noto-cjk-extra`；Fedora 执行 `sudo dnf install google-noto-sans-cjk-fonts`；Arch 执行 `sudo pacman -S noto-fonts-cjk`。
- **AppImage 运行依赖 libfuse2**（Ubuntu 22.04 起默认不装）：`sudo apt install libfuse2`。装不了或发行版已移除 libfuse2 时，可以解开再运行：`./墨引-1.0.0.AppImage --appimage-extract` 后执行 `./squashfs-root/AppRun`。
- **沙盒权限**：部分发行版（较新的 Ubuntu、限制 user namespace 的内核）启动时会报 SUID sandbox 配置错误，可临时加参数 `bash start.sh --no-sandbox`。
- **Wayland**：默认走 XWayland；窗口异常或输入法候选框错位时显式指定 `bash start.sh --ozone-platform=x11`。
- **glibc 版本**：低于 2.28 的老发行版（CentOS 7 一类）跑不起来，需要升级系统或改用容器。

### macOS 注意事项

- **首次运行未签名应用**：双击 dmg 里的 `墨引.app` 会提示无法验证开发者。到「系统设置 → 隐私与安全性」点「仍要打开」，或右键应用图标选「打开」；也可以直接去掉隔离标记：`xattr -dr com.apple.quarantine /Applications/墨引.app`。
- **源码运行同样要补权限**：见上文 `chmod +x start.sh 启动.command`；双击 `.command` 被系统拦下时，右键 → 打开。
- **Apple Silicon**：默认打当前机器架构的包；要通用包在打包命令后加 `--universal`（体积约翻倍），或分别打 `--x64` / `--arm64`。
- **没有 Apple Developer 证书**：无法公证，不能双击直装；分发时把上面「右键 → 打开」和 `xattr` 两条写进说明。

## 打包成 exe（已提供成品）

执行 `npm run dist` 会在 `release/` 下生成两个可执行文件（该目录已加入 `.gitignore`，不进仓库）：

| 文件 | 大小 | 说明 |
| --- | --- | --- |
| `墨引-AI小说工坊-<版本>-x64.exe` | 约 78 MB | 安装版（NSIS）：可选安装目录，自动建桌面/开始菜单快捷方式，卸载默认保留数据 |
| `墨引-便携版-<版本>.exe` | 约 78 MB | 免安装单文件：双击即用，可放 U 盘 |

两个版本运行后数据都在 `%APPDATA%\novelstudio`，升级、重装、换版本都不会丢稿子。

> 放在网络共享盘时：**先把 exe 复制到本地磁盘再双击**。便携版启动时要把约 190 MB 运行时解压到临时目录，直接从网络盘运行会明显变慢甚至卡住；安装版装到本机后没有这个问题。

自己重新打包：

```bat
cd /d D:\NovelStudio
npm install
npm run dist          :: 同时出「安装版 + 便携版」
npm run pack          :: 只出免安装目录 release\win-unpacked
```

要点：

- 应用图标是 `build/icon.ico`（多尺寸 16–256，由 `app/renderer/icon.png` 转换而来）；
- 打包配置在 `package.json` 的 `build` 字段（appId、文件白名单、NSIS 选项、产物命名）；
- 首次打包会从镜像下载 NSIS 与 winCodeSign；国内网络建议先设
  `set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`；
- 产物在 `release/`；没有代码签名证书，Windows 首次运行可能提示"未知发布者"，点「更多信息 → 仍要运行」即可。

## 性能与架构

- **基准脚本**：`node tools/bench.cjs [知识库目录]`，纯 Node、不启动 Electron，输出分词 / 建索引 / 检索 / 知识库扫描的耗时（每项 3 次取中位数）。
- **实测**（1,857 个文件的知识库）：扫描 **75 秒 → 约 20 秒**，检索 **40 ms → 1 ms**，启动时不再解析 4 MB 索引。
- **怎么做到的**：并发读取 + 只读文件头（64 KB）、索引懒加载、扁平倒排表、每文件主题词 80→48、分词器去掉两次全串正则。
- **重建索引不再卡死**：训练库索引改成异步构建（6 并发读分片 + 每篇让出事件循环 + 进度回报），400 篇素材构建 352 ms 期间事件循环心跳 34/35 次；旧的同步实现同样耗时但心跳为 0（界面假死）。
- **分层**：领域层（`app/store`、`app/ai`、`app/browser`、`app/sites`、`app/publish`、`app/jobs`、`app/quality`、`app/update`）不依赖 Electron，`main.js` 只做装配与 IPC，所以单元测试能在纯 Node 里跑。

细节与后续优化项见 [docs/架构与性能.md](docs/架构与性能.md)。

## 目录结构

```
NovelStudio/
├─ 启动.cmd                  # Windows 双击启动：pushd 兼容 UNC、自动装依赖、chcp 65001
├─ 安装依赖.cmd              # Windows 单独安装 Electron 运行时（含镜像与失败指引）
├─ start.sh                  # macOS / Linux 启动脚本（自动装依赖 + 定位运行时）
├─ 启动.command              # macOS 双击入口，内部转调 start.sh
├─ package.json              # 产品名 / 入口 app/main/main.js / electron 33.4.11 / 打包配置
├─ README.md                 # 本文件
├─ LICENSE                   # MIT
├─ .gitignore / .gitattributes
├─ .github/workflows/
│  ├─ ci.yml                 # 三系统矩阵跑单元测试
│  └─ release.yml            # 打 tag 时出 Windows / macOS / Linux 安装包
├─ build/
│  ├─ icon.ico               # Windows 图标（16–256 多尺寸）
│  └─ icon.png               # macOS / Linux 图标源（512×512）
├─ docs/
│  └─ 使用手册.md            # 详细手册：settings.json 字段表、任务类型、分类规则、排障
├─ tools/
│  └─ make-icon.cjs          # 纯 Node 手写 PNG 编码，生成 512×512 图标
├─ samples/                  # 示例素材（玄幻 / 都市各一篇，可直接导入训练库试分类）
├─ tests/                    # 自测：unit.test.cjs（单元）、harness.cjs（--e2e）、picker.cjs（--e2e-picker：录制/自动保存/导出全书）
└─ app/
   ├─ main/main.js           # 主进程：窗口、IPC（'project:create' 这类通道）、任务编排
   ├─ preload/preload.js     # 暴露 window.api = { invoke, on, getPath }
   ├─ renderer/
   │  ├─ index.html / app.js / styles.css / icons.js   # 主工作区六个视图
   │  ├─ db.html / db.js / db.css                      # 训练数据库独立窗口
   │  └─ icon.png                                      # 应用图标（由 tools/make-icon.cjs 生成）
   ├─ store/
   │  ├─ settings.js         # settings.json 读写、默认值、深合并
   │  ├─ projects.js         # 作品/章节存储（projects/*.json）
   │  └─ training.js         # 训练库：分段、题材分类、风格画像、BM25 检索
   ├─ ai/
   │  ├─ llm.js              # OpenAI 兼容客户端 + 离线引擎路由
   │  ├─ writer.js           # 设定/大纲、逐章写作、连续性上下文
   │  ├─ prompts.js          # 提示词模板
   │  └─ offline.js          # 离线写作与分析引擎
   ├─ browser/
   │  ├─ manager.js          # WebContentsView 多标签 + 分站点持久化
   │  ├─ cdp.js              # debugger 通道封装（eval / click / insertText）
   │  ├─ typing.js           # 真人打字节奏表与逐字输入
   │  ├─ picker.js           # 选择器录制器（页面内点选生成唯一 CSS 选择器）
   │  └─ pagectl.js          # 页面元素启发式定位（用户录制的选择器优先）
   ├─ sites/driver.js        # 站点驱动：打开工作台/填信息/写正文/发布/截图
   ├─ mock/mockhost.js       # 自动化测试夹具：仿真番茄结构的本地站点（正式运行不启动）
   ├─ publish/publisher.js   # 发布编排：填信息、逐章打字、确认、重试
   ├─ jobs/runner.js         # 任务队列：plan / write / publish / autopilot
   └─ util/                  # core.js（id、原子写、分词、字数）/ textfile.js（编码嗅探 + 内容哈希）/ logger.js
```

**运行期数据目录**（不在仓库里）：

- 默认在 `%APPDATA%\<产品名>\novelstudio`（以「设置 → 数据目录」显示的实际路径为准，可一键打开）；
- 可用环境变量 `NS_DATA_DIR` 指到任意目录（推荐做试验时使用）；
- 内含：`settings.json`、`projects/`（作品与章节）、`training/`（`docs.json` + `chunks/*.json`）、`logs/`、`shots/`（失败现场截图）、`probe/`（真机自检报告）。

---

## 番茄 / 七猫接入方法

> 核心原则：**登录靠人，操作靠程序**。程序不碰账号密码、不碰验证码；你先在右侧浏览器里手动登录好，再让它接管写作与发布。

### 第 1 步：手动登录作者后台

1. 启动应用，点右上角「浏览器」按钮展开右侧面板；
2. 点「番茄作家助手」（`https://fanqienovel.com/main/writer/`）或「七猫作家助手」（`https://www.qimao.com/author/`）；
3. 在面板里正常登录（扫码或账号密码 + 验证码都行）。**这一步必须人工完成**；
4. 登录态保存在独立分区（`persist:fanqie` / `persist:qimao`），下次启动无需重复登录；
5. 登录后手动点进「我的作品 / 新建章节」，确认页面能正常打开，并记住这个页面的实际地址。

### 第 2 步：配置 `settings.json`

打开「设置 → 数据目录」，用记事本 / VS Code 编辑其中的 `settings.json`。文件里已有其他字段，**只改 `sites` 这一段即可**（没写的字段会沿用默认值）：

```json
{
  "sites": {
    "fanqie": {
      "enabled": true,
      "name": "番茄小说",
      "baseUrl": "https://fanqienovel.com",
      "loginPath": "/main/writer/",
      "workbenchPath": "/main/writer/",
      "selectors": {
        "bookName": "",
        "synopsis": "",
        "protagonist": "",
        "tags": "",
        "chapterTitle": "",
        "content": "",
        "saveBtn": "",
        "publishBtn": "",
        "newChapterBtn": "",
        "submitBook": ""
      }
    },
    "qimao": {
      "enabled": true,
      "name": "七猫中文网",
      "baseUrl": "https://www.qimao.com",
      "loginPath": "/author/",
      "workbenchPath": "/author/",
      "selectors": {}
    }
  }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `enabled` | 是 | 是否启用该站点 |
| `name` | 否 | 标签页与日志里显示的名字 |
| `baseUrl` | 是 | 站点根地址，**不要带结尾斜杠** |
| `loginPath` | 是 | 登录页路径；打开标签页时会拼成 `baseUrl + loginPath` |
| `workbenchPath` | 是 | 作者工作台路径；每次任务开始时打开它，用来判断「有没有登录」以及从哪进入新章节 |
| `selectors` | 否 | 各字段的 CSS 选择器，留空表示交给启发式定位（见第 3、4 步） |

> 提示：默认模板里没有 `submitBook`，需要程序帮你提交作品信息时再加一行。平台改版后优先改这里的路径与选择器，不必改代码。

### 第 3 步：用选择器录制器绑定（推荐）

设置页「平台与选择器」里每个字段都有「录制」和「测试」两个按钮，最省事：

**方式 A · 录制（推荐）**

1. 设置页 →「平台与选择器」，先切到对应站点页签（番茄 / 七猫），核对 `baseUrl` / `loginPath` / `workbenchPath`；
2. 在右侧浏览器里打开到目标页面（例如新建章节页）；
3. 在要绑定的字段（如「正文编辑区」）右侧点「录制」，右侧浏览器进入选元素模式（鼠标移动会高亮，单击确定，Esc 取消）；
4. 点中目标元素后，程序自动生成唯一 CSS 选择器并立刻做一次定位测试——**命中绿色、未命中红色**；
5. 全部字段录完点「保存平台配置」，重启应用生效。之后任务会优先用你录制的选择器。

**方式 B · 手工填写 CSS**

1. 在右侧浏览器里打开目标页面，按 `F12` 或点「打开 DevTools」；
2. 用元素选择器点中目标输入框 / 按钮，右键 → `Copy` → `Copy selector`；
3. 粘贴进设置页对应字段（或 `settings.json` 的 `selectors`），例如：

```json
"content": "#editor .ProseMirror",
"publishBtn": "button.publish-btn",
"newChapterBtn": "a.chapter-new"
```

字段一览：

| selectors 键 | 对应页面元素 |
| --- | --- |
| `bookName` | 作品信息里的「书名」输入框 |
| `synopsis` | 「简介 / 内容简介」输入框 |
| `protagonist` | 「主角 / 人物」输入框 |
| `tags` | 「标签 / 分类 / 题材」输入框 |
| `submitBook` | 作品信息页的「创建作品 / 保存 / 下一步」按钮 |
| `chapterTitle` | 章节名输入框 |
| `content` | 正文编辑器（textarea、contenteditable、ProseMirror、Quill 都可以）；`chapterContent` 是兼容旧配置的别名 |
| `newChapterBtn` | 「新建章节 / 新增章节 / 下一章」入口 |
| `saveBtn` | 「保存草稿」按钮 |
| `publishBtn` | 「发布 / 提交审核 / 上架」按钮 |

> 说明：正文编辑区的规范键名是 `content`（界面「录制」写入的也是它）；`chapterContent` 仅为兼容旧配置的别名，二者填一个即可。全部字段留空也能跑（走启发式），但录过的字段优先。

### 第 4 步：选择器留空时的启发式定位

任何一个 `selectors` 字段留空，程序都会在页面里按「可见 + 关键词 + 形状」自己找。判定规则（节选）：

| 目标 | 候选 DOM | 命中关键词 | 额外加分 |
| --- | --- | --- | --- |
| 正文 | `textarea`、`[contenteditable]`、`.ProseMirror`、`.ql-editor`、`[role=textbox]` | 正文、内容、章节内容、小说内容 | 面积越大越优先；textarea / contenteditable 额外加分 |
| 章节标题 | `input[type=text]`、无 type 的 input、textarea | 章节名、章节标题、章名、标题、章节 | — |
| 书名 | 文本 input | 书名、作品名、作品名称、小说名 | — |
| 简介 | textarea / 文本 input / contenteditable | 简介、介绍、描述、文案、内容简介 | — |
| 主角 | 文本 input | 主角、主人公、人物、角色 | — |
| 标签 | 文本 input | 标签、分类、题材 | — |
| 发布按钮 | `button/a/[role=button]/.btn/span/div`（文本 ≤ 12 字） | 发布、发布章节、提交审核、上架、确认发布 | button/a 加分，disabled 大幅减分 |
| 保存草稿 | 同上 | 保存草稿、保存、暂存 | — |
| 新建章节 | 同上 | 新建章节、新增章节、写新章节、添加章节、下一章、继续写作 | — |
| 提交作品 | 同上 | 创建作品、保存、下一步、确定、提交 | — |

启发式能用，但平台改版后容易误判。**优先级：用「录制」绑定（见第 3 步）> 手填 CSS > 靠启发式**。

### 第 5 步：串起自动上架

1. 创作台平台选「番茄小说」或「七猫中文网」；
2. 「本次生成章节数」= 你想发的总章数；
3. 勾选「写完自动上架」→ 点「自动创作 + 上架」；
4. 任务会：打开工作台（必要时等你登录）→ 填作品信息（首次）→ 逐章写作 → 逐字敲进编辑器 → 点发布 → 自动切到下一章；
5. 卡住时看左侧「实时进度」的阶段文案与日志；失败现场截图在数据目录 `shots/`，也可点「实时进度」下方的「截图 · 第N章」按钮直接查看。

> 第一次接真实平台，建议先用 1 章、速度倍率 1.5–2、单章 1500–2200 字做小样，确认标题、正文、分段、发布结果都对，再放大规模。

### 第 6 步：安全的「三次推进法」（强烈建议照做）

真实平台不能拿来试错，按下面三步走，每步都能停下来检查：

| 步骤 | 怎么开 | 会做什么 | 你要看什么 |
| --- | --- | --- | --- |
| ① 环境自检 | 设置 → 环境自检 → 运行自检 | 查数据目录 / AI 配置 / 训练库 / 浏览器 / OCR / 磁盘 / 封面 | 9 项基本都该是绿勾；没填 Key 时会提示走离线引擎 |
| ② 发布试跑 | 创作台勾「发布试跑（只填不发）」 | 进作品 → 新建章节 → 填章节名 → 逐字写正文 → 停在这里不点发布 | 日志「章节名：xxx」不能是空的；「正文写入：xxxx 字（目标 xxxx 字）」两个数要接近 |
| ③ 正式发布 | 关掉试跑开关，其余不变 | 完整走完：填 → 发布 → 切下一章 | 日志依次出现：已点击「下一步/发布」→ 发布设置：选择「立即发布」→ 第N章已发布 |

每一步失败都会在数据目录 `shots/` 留下两个文件：

- `fail-chN-aM.png` —— 失败瞬间的截图
- `fail-chN-aM.json` —— 失败瞬间的页面结构（字段 / 按钮 / 可见文本 / URL）

把这两个（尤其 json）发出来，就能精确定位是哪个控件不对，不用再靠猜。

**防重复**：新建作品前会先查平台是否已有同名作品（有就复用），发章前也会查该章是否已存在（有就跳过）。
所以重复点「自动创作」不会建出第二本同样的书，也不会把同一章发两遍。


---

## 风险与合规提示

**请在使用前完整阅读。使用本工具产生的任何后果由使用者自行承担。**

1. **自动化可能违反平台协议**。番茄、七猫等平台的作者协议/用户协议通常禁止使用脚本或自动化工具操作后台。被判定违规可能导致：限流、章节被驳回、作品下架、冻结稿费甚至封号。是否使用、在什么范围内使用，请自行判断并承担风险。
2. **只用在自己的账号和自己的作品上**。不要代运营他人账号，不要批量注册、批量投稿、多账号刷量——这类行为风险更高，也可能触犯法律法规。
3. **控制频率，别当机器**。默认打字节奏下，2600 字一章约 20 分钟。建议每天不超过 3–5 章，不要 7×24 挂机；同一账号不要同时开多个任务/多个窗口。
4. **遇到验证码、安全校验、异常提示就停手**。程序不具备也不提供任何绕过验证码、风控、反爬的能力。看到验证码请人工完成或直接终止任务。
5. **内容合规自负**。AI 生成内容可能事实错误、价值观偏差或与他人作品雷同；发布前请人工通读与修改，并遵守平台的 AI 内容标注规则与《网络信息内容生态治理规定》等法规要求。
6. **草稿与备份**。程序只在本地保存稿件；发布前请确保平台侧已保存成功，重要章节建议在本地留底（`projects/*.json`）。
7. **密钥安全**。API Key 以明文保存在本地 `settings.json`，不要把数据目录或截图分享给他人；公用电脑用完请清空 Key。
8. **本项目不承诺可用性**。平台改版、DOM 变化、登录态过期都可能导致失败；作者不提供任何形式的账号恢复或收益担保。

---

## 常见问题

**Q1：双击 `启动.cmd` 闪一下就没了？**
先看是不是安装在网络盘（UNC 路径）上：`启动.cmd` 用 `pushd` 处理了 UNC，但如果共享掉线或权限不足仍会失败。把整个 `NovelStudio` 文件夹复制到本地磁盘（如 `D:\NovelStudio`）再试最稳。

**Q2：提示「未检测到 Node.js」？**
只在你还没装 Electron 运行时的时候才会要求 Node.js。装一个 Node 18+（安装时勾选 Add to PATH），关掉窗口重新双击即可；装好依赖后即使卸载 Node 也能启动。

**Q3：安装依赖失败 / 卡在下载 Electron？**
默认已使用 npmmirror 镜像并会自动重试一次。仍失败时：检查公司网络是否拦截 `registry.npmmirror.com`；有代理就先 `set HTTPS_PROXY=http://127.0.0.1:7890`；或下载 Electron 压缩包手动放进 `node_modules/electron/dist/`。

**Q4：窗口白屏 / 提示无法启动 Electron？**
确认 `node_modules\electron\dist\electron.exe` 存在且不是 0 字节（安装中断会留下空壳）。删掉 `node_modules` 重新运行 `安装依赖.cmd`。

**Q5：命令行窗口中文乱码？**
两个 `.cmd` 都已执行 `chcp 65001` 并按 UTF-8 保存。如果仍乱码，是终端字体问题：换成「新宋体」或 Windows Terminal 再试。

**Q6：任务一直停在「等待登录」？**
程序打开工作台后发现还有密码框，就会等你手动登录（最长 10 分钟）。请在右侧浏览器里完成登录；若页面其实已登录但仍被判为登录页，多半是 `workbenchPath` 填错，改成登录后的真实地址。

**Q7：提示「未找到按钮：publishBtn」？**
说明发布按钮既没匹配到选择器，也没匹配到关键词。到设置页「平台与选择器」给「发布按钮」点一次「录制」点中真实按钮（或手填 CSS 选择器）再保存；若按钮是「提交审核」等文案，启发式本来能认，认不出通常是按钮在 iframe 或需要先滚动/展开面板。

**Q8：章节发到了错误的书里？**
`workbenchPath` 指向了「最近编辑的书」而不是目标书。把 `workbenchPath` 改成该书的新建章节页地址，或先在浏览器里手动进入正确的书，再启动任务。

**Q9：写出来的文风很平、像模板？**
那是离线引擎在做兜底。填上 API Key（设置 → AI 引擎）并把引擎模式设为「自动」即可切换到在线模型；同时往训练库导入同类题材素材，勾选「引用训练库风格样本」效果更明显。

**Q10：导入素材后搜不到内容？**
导入会自动建索引，但如果你在另一个窗口删过素材或改过分段大小（`db.chunkSize`），需要回「素材」页点「重建索引」。搜索把中文按相邻两字切分（二元组），所以查询词建议 4 字以上，命中率更高。

**Q11：数据存在哪？怎么备份/迁移？**
「设置 → 数据目录」里能看到并可一键打开。整个目录拷走即是完整备份（含设置、作品、素材、日志、截图）。想换位置就设 `NS_DATA_DIR` 后再启动。

**Q12：为什么没有沙盒试跑了？**

这一版只对接真实平台（番茄 / 七猫），不再内置沙盒站点，避免「在沙盒里成功、到平台失败」。想先看效果而不上架，用创作台的「只写不发布」，或勾选「发布试跑」。

**Q13：杀毒软件报警？**
Electron 应用常被误报。把 `node_modules/electron/dist` 加入信任目录即可；程序不会联网上传你的稿件（除你自己配置的 AI 接口）。

**Q14：能不能不改 `settings.json`，只在界面里配？**
大部分都能：AI、打字节奏、发布重试在设置页；站点名称 / `baseUrl` / `loginPath` / `workbenchPath` 与 10 个选择器都能在「平台与选择器」卡片里改（录制或手填，保存后重启生效）。只有少数高级字段（如 `db.chunkSize`、`sites.mock.port`）仍需手改 `settings.json`。

**Q15：录制的选择器失效 / 抓不到元素怎么办？**
先点该字段的「测试」看是否还命中（绿色=命中、红色=未命中）。常见原因与处理：①平台改版导致 DOM 结构变了——重新「录制」一次；②目标在 iframe 里——录制器不能跨 iframe，需改成手填，或先进入对应 frame；③元素在 shadow DOM 里——抓不到，只能手填选择器或用键盘操作；④页面还没加载完就录——等页面加载完再录。改完记得点「保存平台配置」并重启。

**Q16：GBK 的 txt 导入乱码怎么办？**
直接导入即可，程序会自动识别 UTF-8（带/不带 BOM）、UTF-16LE/BE、GB18030/GBK 并转成统一文本，导入后在数据库列表与详情能看到「GB18030」等编码标签。若仍乱码，通常是文件本身是少见的私有编码或已损坏：用记事本 / VS Code 另存为 UTF-8 再导入。

**Q17：导入同一篇素材两次，为什么第二次没进库？**
这是内容去重：程序按「换行归一 + 去首尾空白 + sha256」判重，同一篇换编码再导入也会被识别为重复，重复项不入库、不重复分段，界面提示「重复已跳过」。如需重新导入，先在数据库里「移出素材库」再导入。

---

## 相关文档

- 详细手册（settings.json 字段表 / 任务类型 / 训练库导入与分类规则 / 故障排查）：[`docs/使用手册.md`](docs/使用手册.md)
- 图标生成脚本（纯 Node 手写 PNG）：[`tools/make-icon.cjs`](tools/make-icon.cjs)

---

**版本**：1.0.0　**许可**：仅供个人学习与自用；请遵守所在平台协议与当地法律法规。
