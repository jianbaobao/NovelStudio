# 墨引 · AI 小说工坊（飞牛 fnOS 版）

纯 Go 写的 **飞牛 NAS 应用**：浏览器里用，不需要桌面环境。
只对接真实平台 —— **番茄小说 / 七猫中文网**，无沙盒、无仿真站点。

![创作台](docs/web-studio.png)

## 两种装法

### 一、装成飞牛应用（推荐，会出现在桌面/应用中心）

1. 打开飞牛 **应用中心 → 手动安装**，选择 `dist/Moyin.fpk`
2. 安装完成后桌面上会出现「墨引 · AI 小说工坊」图标
3. 点开即用，走飞牛统一网关（`/app/Moyin`），不用记端口

数据目录由系统分配在 `TRIM_PKGVAR/data`，卸载应用不会删你的稿子。

> fpk 目前是**未签名**包，仅供本地安装调试。要上架应用中心需先用
> `fnpack cert import` 导入开发者证书，再 `fnpack build` 签名打包。

### 二、Docker 部署（不装系统级应用）

```bash
cd fnos
docker compose up -d
```

然后浏览器打开 `http://<飞牛IP>:18080`。

compose 里起了两个容器：

| 容器 | 作用 |
| --- | --- |
| `moyin` | 主服务（AI 写作 + 上传编排） |
| `chrome` | 无头 Chrome，供自动上传使用 |

应用通过 `MOYIN_CHROME_REMOTE_URL=http://chrome:9222` 连到 Chrome 容器，
所以**主容器里不用装浏览器**，升级 Chrome 也不影响业务逻辑。

## 为什么飞牛版不是桌面窗口

飞牛是 NAS 系统，绝大多数设备没有接显示器的桌面会话。
正确的形态是**后台服务 + 网页界面**，用统一网关接入系统，任何设备（手机 / 平板 / 电脑）
打开飞牛就能用 —— 这也是本目录这一版的做法。

之前基于 Fyne 的桌面窗口版仍然保留在 `cmd/novelstudio`，适合在 Windows/macOS 本机使用。

## 功能

- **AI 生成设定与大纲**：书名、题材、主角、金手指、世界观、12 章大纲
- **逐章写作**：自动续写，实时日志推送（SSE）
- **文笔体检**：七猫模式下自动检查口水词、连续感叹号、碎句流、超长段落
- **上传到平台**：真实浏览器操作番茄/七猫作者后台，保留登录态
- **失败补传**：失败章节自动补传、单章重试、单章看门狗超时
- **夜间隔离**：番茄审核 7:00–24:00，夜间发布自动拦截（可关）
- **素材库**：粘贴文本入库，分片 + BM25 检索，作为写法参照

## 首次使用

1. 进「设置」填 AI 服务商的接口地址、模型、API Key（支持 OpenAI / Anthropic 协议）
2. 点「测试连接」确认可用
3. 回「创作台」→ 新建作品 → 填方向 → 生成设定与大纲 → 写章节
4. 上传前先在浏览器里登录一次番茄/七猫作者号，登录态会持久化在数据目录

## 目录结构

```
cmd/fnosapp          飞牛 Web 服务入口
cmd/novelstudio      桌面窗口版入口（Fyne，本机用）
internal/ai          AI 客户端与提示词（含平台文风细则）
internal/corpus      素材库（分片 + BM25）
internal/data        运行时装配
internal/publish     发布编排（补传 / 超时 / 停止）
internal/site        浏览器驱动与番茄/七猫流程
internal/store       设置与作品存储
internal/text        文笔质检与清洗
internal/web         HTTP 服务 + 内嵌前端
fnos-pkg/            飞牛应用的打包源（manifest / cmd / config / ui）
docs/                界面截图
```

## 构建

```bash
# 本机跑（任意 Linux）
go build -o moyin-fnos ./cmd/fnosapp
PORT=18080 MOYIN_HOME=./data ./moyin-fnos

# 打飞牛应用包
go build -o fnos-pkg/app/bin/moyin-fnos-amd64 ./cmd/fnosapp
go build -o fnos-pkg/app/bin/moyin-fnos-arm64 ./cmd/fnosapp   # 需 aarch64 交叉工具链
cd fnos-pkg && fnpack build --nosign
```

## 测试

```bash
go test ./internal/...
```

覆盖：文笔清洗与体检、设置持久化、作品与章节顺序、BM25 检索、分片、
平台配置、夜间保护只对番茄生效、标题清洗。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `MOYIN_HOME` / `TRIM_PKGVAR` | 数据目录 |
| `PORT` | TCP 端口（Docker/本地） |
| `SOCKET_PATH` | Unix socket（飞牛统一网关） |
| `GATEWAY_PREFIX` | 网关路径前缀，默认 `/app/Moyin` |
| `MOYIN_CHROME_REMOTE_URL` | 远程 Chrome 调试地址，如 `http://chrome:9222` |
| `MOYIN_CHROME_PATH` | 本地 Chrome 可执行文件路径 |
| `MOYIN_CHROME_HEADLESS` | 设为 `0` 则开有头浏览器 |

## 产物

| 文件 | 说明 |
| --- | --- |
| `dist/Moyin.fpk` | 飞牛应用包（含 amd64 + arm64） |
| `dist/moyin-fnos-amd64` | 独立 Linux x86_64 二进制 |
| `dist/moyin-fnos-arm64` | 独立 Linux arm64 二进制 |
