package site

import (
	"errors"
	"strings"
	"time"
)

// Platform 标识目标平台。
type Platform string

const (
	Fanqie Platform = "fanqie"
	Qimao  Platform = "qimao"
)

// Config 是一个平台的站点配置。
type Config struct {
	Platform     Platform `json:"platform"`
	Name         string   `json:"name"`
	HomeURL      string   `json:"homeUrl"`
	WorkbenchURL string   `json:"workbenchUrl"`
	UserDataDir  string   `json:"userDataDir"`
	Headless     bool     `json:"headless"`
	TypingSpeed  float64  `json:"typingSpeed"`
}

// DefaultConfig 返回平台默认配置。
func DefaultConfig(p Platform, dataRoot string) Config {
	switch p {
	case Qimao:
		return Config{
			Platform:     Qimao,
			Name:         "七猫中文网",
			HomeURL:      "https://www.qimao.com",
			WorkbenchURL: "https://author.qimao.com",
			UserDataDir:  dataRoot + "/browser/qimao",
			TypingSpeed:  1.8,
		}
	default:
		return Config{
			Platform:     Fanqie,
			Name:         "番茄小说",
			HomeURL:      "https://fanqienovel.com",
			WorkbenchURL: "https://fanqienovel.com/main/writer/",
			UserDataDir:  dataRoot + "/browser/fanqie",
			TypingSpeed:  1.8,
		}
	}
}

// PublishOptions 是一次发布的参数。
type PublishOptions struct {
	Title      string
	Body       string
	Serial     int
	ForceNight bool
	TypingSpeed float64
	SaveTimeout time.Duration
	Timeout     time.Duration
}

// PublishResult 是发布结果。
type PublishResult struct {
	OK      bool   `json:"ok"`
	Skipped bool   `json:"skipped"`
	Mode    string `json:"mode"`
	Reason  string `json:"reason"`
}

// ErrNightWindow 表示当前处于平台审核不工作时间。
var ErrNightWindow = errors.New("夜间审核窗口")

// IsNight 判断是否处于番茄审核空档（0:00-7:00）。
func IsNight(t time.Time) bool { return t.Hour() < 7 }

// NightReason 生成夜间拦截说明。
func NightReason(t time.Time) string {
	return "现在是 " + itoa(t.Hour()) + " 点，番茄审核工作时间为 7:00-24:00；" +
		"此时发布会卡在「审核中」且无法删除，已自动跳过"
}

// ShouldSkipForNight 只有真实番茄需要夜间保护。
func ShouldSkipForNight(p Platform, force bool, t time.Time) (bool, string) {
	if p != Fanqie || force {
		return false, ""
	}
	if IsNight(t) {
		return true, NightReason(t)
	}
	return false, ""
}

// CleanTitle 清洗章节标题（去掉平台不允许的字符，限长 30）。
func CleanTitle(raw string) string {
	bad := []string{"\\", "/", ":", "*", "?", "\"", "<", ">", "|", "\n", "\r", "\t"}
	t := strings.TrimSpace(raw)
	for _, b := range bad {
		t = strings.ReplaceAll(t, b, "")
	}
	r := []rune(t)
	if len(r) > 30 {
		r = r[:30]
	}
	return strings.TrimSpace(string(r))
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}
