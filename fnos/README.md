# 墨引 · AI 小说工坊（Go 原生版 / 飞牛 fnOS）

纯 Go + Fyne 写的桌面程序，原生窗口，不依赖 Electron / 浏览器内核做界面。
仅对接真实平台：**番茄小说 / 七猫中文网**（不含任何沙盒或仿真站点）。

## 直接运行（Linux / 飞牛 fnOS）
```bash
chmod +x novelstudio-linux-amd64   # 或 novelstudio-linux-arm64
./novelstudio-linux-amd64
```

首次启动会在 `~/.config/NovelStudio` 建立数据目录（可用环境变量 `NOVELSTUDIO_HOME` 指定）。

## 飞牛 fnOS 上跑图形界面
飞牛是 Debian 系，需要有图形会话。若通过 SSH 启动请加虚拟显示：
```bash
sudo apt install -y xvfb x11vnc
Xvfb :99 -screen 0 1400x900x24 &
DISPLAY=:99 ./novelstudio-linux-amd64
```
然后在飞牛桌面里用 VNC / 远程桌面查看 :99。

程序需要的运行库（Debian/Ubuntu 系）：
```bash
sudo apt install -y libgl1 libx11-6 libxrandr2 libxxf86vm1 libxi6 libxcursor1 libxinerama1
```

## 功能
- AI 生成作品设定与大纲（支持 OpenAI / Anthropic 协议，可切多服务商）
- 逐章写作，实时日志；七猫模式自动做文笔体检
- 上传到番茄 / 七猫：真实浏览器（chromedp）操作，保留登录态
- 失败章节自动补传、单章重试、单章超时保护、夜间审核窗口保护
- 训练素材库（本地 BM25 检索）作为写法参照

## 目录结构
```
cmd/novelstudio      程序入口
internal/ai          AI 客户端与提示词（含平台文风细则）
internal/corpus      训练素材库（分片 + BM25）
internal/data        运行时装配
internal/publish     发布编排（补传 / 超时 / 停止）
internal/site        浏览器驱动与番茄/七猫流程
internal/store       设置与作品存储
internal/text        文笔质检与清洗
internal/ui          Fyne 原生窗口
```

## 构建
```bash
# Linux（需要 libgl1-mesa-dev xorg-dev）
CGO_ENABLED=1 GOOS=linux GOARCH=amd64 go build -o novelstudio-linux-amd64 ./cmd/novelstudio
```

## 界面

![创作台](docs/tab1-studio.png)

![设置](docs/tab4-settings.png)

## 测试
```bash
go test ./internal/...
```
覆盖：文笔清洗与体检、设置持久化、作品与章节顺序、BM25 检索、分片、平台配置与夜间保护。

## 已构建产物（dist/）
| 文件 | 平台 | 大小 |
| --- | --- | --- |
| novelstudio-linux-amd64 | Linux/飞牛 x86_64 | 27.6 MB |
| novelstudio-linux-arm64 | Linux/飞牛 arm64 | 25.8 MB |
| novelstudio-windows-amd64.exe | Windows x64 | 27.7 MB |
| moyin-fnos-2.1.0-linux.tar.gz | 两个 Linux 架构 + 启动脚本 | 23.7 MB |
