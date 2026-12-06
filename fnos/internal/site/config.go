package site

import (
	"os"
	"strings"
)

// Config 是一个平台的站点配置。
type Config struct {
	Platform     Platform `json:"platform"`
	Name         string   `json:"name"`
	HomeURL      string   `json:"homeUrl"`
	WorkbenchURL string   `json:"workbenchUrl"`
	UserDataDir  string   `json:"userDataDir"`
	// Headless：NAS 上没有桌面，必须无头运行
	Headless bool `json:"headless"`
	// ChromePath：Chrome/Chromium 可执行文件路径；空则由 chromedp 自动查找
	ChromePath string `json:"chromePath"`
	// RemoteURL：远程调试地址，例如 http://chrome:9222 ；设置后不再本地启动浏览器
	RemoteURL string `json:"remoteUrl"`
	TypingSpeed float64 `json:"typingSpeed"`
}

// DefaultConfig 返回平台默认配置（面向 NAS：默认无头）。
func DefaultConfig(p Platform, dataRoot string) Config {
	c := Config{Platform: p, UserDataDir: dataRoot + "/browser/" + string(p), TypingSpeed: 1.8, Headless: true}
	switch p {
	case Qimao:
		c.Name = "七猫中文网"
		c.HomeURL = "https://www.qimao.com"
		c.WorkbenchURL = "https://author.qimao.com"
	default:
		c.Platform = Fanqie
		c.Name = "番茄小说"
		c.HomeURL = "https://fanqienovel.com"
		c.WorkbenchURL = "https://fanqienovel.com/main/writer/"
	}
	// 允许用环境变量覆盖（NAS 上 Chrome 往往装在自定义位置或独立容器里）
	if v := os.Getenv("MOYIN_CHROME_PATH"); v != "" {
		c.ChromePath = v
	}
	if v := os.Getenv("MOYIN_CHROME_REMOTE_URL"); v != "" {
		c.RemoteURL = strings.TrimSpace(v)
	}
	if v := os.Getenv("MOYIN_CHROME_HEADLESS"); v == "0" {
		c.Headless = false
	}
	return c
}

// WorkbenchURLOf 返回平台工作台地址。
func WorkbenchURLOf(p Platform) string {
	if p == Qimao {
		return "https://author.qimao.com"
	}
	return "https://fanqienovel.com/main/writer/"
}
