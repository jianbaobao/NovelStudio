package site

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/rand"
	"os"
	"strings"
	"time"

	"github.com/chromedp/chromedp"
)

// Driver 用 Chrome DevTools 协议操作真实浏览器。
type Driver struct {
	cfg    Config
	cancel context.CancelFunc
	ctx    context.Context
	onLog  func(string)
}

// New 启动持久化浏览器（保留登录态）。
func New(parent context.Context, cfg Config, onLog func(string)) (*Driver, error) {
	if cfg.UserDataDir != "" {
		_ = os.MkdirAll(cfg.UserDataDir, 0o755)
	}

	var ctx context.Context
	var cancel context.CancelFunc

	if u := strings.TrimSpace(cfg.RemoteURL); u != "" {
		// 连到外部 Chrome 容器：NAS 上推荐这么用，省内存也好升级
		ctx, cancel = chromedp.NewRemoteAllocator(parent, u)
	} else {
		opts := append(chromedp.DefaultExecAllocatorOptions[:],
			chromedp.UserDataDir(cfg.UserDataDir),
			chromedp.Flag("headless", cfg.Headless),
			chromedp.Flag("no-first-run", true),
			chromedp.Flag("no-default-browser-check", true),
			chromedp.Flag("disable-dev-shm-usage", true),
			chromedp.Flag("disable-blink-features", "AutomationControlled"),
			chromedp.NoSandbox,
			chromedp.WindowSize(1440, 900),
			chromedp.UserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "+
				"(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
		)
		if p := strings.TrimSpace(cfg.ChromePath); p != "" {
			opts = append(opts, chromedp.ExecPath(p))
		}
		var cancelAlloc context.CancelFunc
		alloc, cancelAlloc := chromedp.NewExecAllocator(parent, opts...)
		ctx, cancel = chromedp.NewContext(alloc)
		base := cancel
		cancel = func() { base(); cancelAlloc() }
	}

	d := &Driver{cfg: cfg, ctx: ctx, onLog: onLog, cancel: cancel}
	if err := chromedp.Run(ctx, chromedp.ActionFunc(func(context.Context) error { return nil })); err != nil {
		d.Close()
		return nil, fmt.Errorf("启动浏览器失败：%w（NAS 上请确认已装 Chrome/Chromium，或设置 MOYIN_CHROME_REMOTE_URL 指向 Chrome 容器）", err)
	}
	return d, nil
}
// Close 关闭浏览器。
func (d *Driver) Close() {
	if d.cancel != nil {
		d.cancel()
		d.cancel = nil
	}
}

func (d *Driver) log(format string, args ...any) {
	if d.onLog != nil {
		d.onLog(fmt.Sprintf(format, args...))
	}
}

func jsString(v string) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// eval 执行一段 JS 并解出结果。
func (d *Driver) eval(script string, out any) error {
	return chromedp.Run(d.ctx, chromedp.Evaluate(script, out))
}

// Go 导航到指定地址（对 ERR_ABORTED 做重试）。
func (d *Driver) Go(url string) error {
	var err error
	for attempt := 1; attempt <= 3; attempt++ {
		err = chromedp.Run(d.ctx,
			chromedp.Navigate(url),
			chromedp.WaitReady("body", chromedp.ByQuery),
		)
		if err == nil {
			return nil
		}
		if !strings.Contains(err.Error(), "ERR_ABORTED") {
			return err
		}
		d.log("页面跳转被中断，重试 %d/3", attempt)
		time.Sleep(time.Duration(attempt) * time.Second)
	}
	return err
}

// PageText 返回页面纯文本。
func (d *Driver) PageText() (string, error) {
	var t string
	err := d.eval(`document.body ? document.body.innerText : ""`, &t)
	return t, err
}

// CurrentURL 返回当前地址。
func (d *Driver) CurrentURL() (string, error) {
	var u string
	err := d.eval("location.href", &u)
	return u, err
}

// Screenshot 保存截图。
func (d *Driver) Screenshot(path string) error {
	var buf []byte
	if err := chromedp.Run(d.ctx, chromedp.CaptureScreenshot(&buf)); err != nil {
		return err
	}
	return os.WriteFile(path, buf, 0o644)
}

// HasEditor 判断是否在章节编辑页。
func (d *Driver) HasEditor() bool {
	var ok bool
	_ = d.eval(`(function(){
		var t = document.body ? document.body.innerText : "";
		var hasBody = !!document.querySelector('.ProseMirror,[contenteditable=true],textarea');
		return hasBody && (t.indexOf('存草稿') >= 0 || t.indexOf('下一步') >= 0);
	})()`, &ok)
	return ok
}

// WaitLogin 等待用户手动完成登录。
func (d *Driver) WaitLogin(timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if text, err := d.PageText(); err == nil {
			if !strings.Contains(text, "扫码登录") && !strings.Contains(text, "密码登录") &&
				!strings.Contains(text, "手机号登录") {
				return nil
			}
		}
		time.Sleep(1500 * time.Millisecond)
	}
	return errors.New("等待登录超时：请在浏览器窗口里登录后重试")
}

// clickByText 按文本匹配并真实点击。
func (d *Driver) clickByText(labels ...string) (string, error) {
	script := `(function(labels){
		var nodes = document.querySelectorAll('button,a,span,div[role=button]');
		for (var i = 0; i < nodes.length; i++) {
			var el = nodes[i];
			var t = (el.textContent || '').replace(/\s+/g, ' ').trim();
			for (var k = 0; k < labels.length; k++) {
				if (t !== labels[k]) continue;
				var r = el.getBoundingClientRect();
				if (r.width < 4 || r.height < 4) continue;
				el.scrollIntoView({ block: 'center' });
				return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: t };
			}
		}
		return null;
	})(` + jsString("__L__") + `)`
	// 把标签数组注入
	arr, _ := json.Marshal(labels)
	script = strings.Replace(script, jsString("__L__"), string(arr), 1)

	var box *struct {
		X    float64 `json:"x"`
		Y    float64 `json:"y"`
		Text string  `json:"text"`
	}
	if err := d.eval(script, &box); err != nil {
		return "", err
	}
	if box == nil {
		return "", nil
	}
	if err := chromedp.Run(d.ctx, chromedp.MouseClickXY(box.X, box.Y)); err != nil {
		return "", err
	}
	return box.Text, nil
}

// TypeInto 用 execCommand 逐字写入（触发真实 input 事件），并模拟节奏。
func (d *Driver) TypeInto(selector, text string, speed float64) error {
	if speed <= 0 {
		speed = d.cfg.TypingSpeed
	}
	if speed <= 0 {
		speed = 1.8
	}
	var ok bool
	focus := `(function(sel){
		var el = document.querySelector(sel);
		if (!el) return false;
		el.scrollIntoView({ block: 'center' });
		el.focus();
		if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
			try { el.select(); } catch (e) {}
			var d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
			if (d && d.set) { d.set.call(el, ''); } else { el.value = ''; }
			el.dispatchEvent(new Event('input', { bubbles: true }));
			return true;
		}
		var r = document.createRange();
		r.selectNodeContents(el);
		var s = window.getSelection();
		s.removeAllRanges();
		s.addRange(r);
		document.execCommand('delete', false, null);
		return true;
	})(` + jsString(selector) + `)`
	if err := d.eval(focus, &ok); err != nil {
		return err
	}
	if !ok {
		return fmt.Errorf("找不到输入区域 %s", selector)
	}

	base := 46.0 / speed
	for i, r := range []rune(text) {
		if r == '\n' {
			enter := `(function(sel){
				var el = document.querySelector(sel);
				if (!el) return false;
				el.focus();
				document.execCommand('insertParagraph', false, null);
				return true;
			})(` + jsString(selector) + `)`
			_ = d.eval(enter, &ok)
			time.Sleep(time.Duration(620/speed) * time.Millisecond)
			continue
		}
		ins := `(function(sel, ch){
			var el = document.querySelector(sel);
			if (!el) return false;
			el.focus();
			document.execCommand('insertText', false, ch);
			return true;
		})(` + jsString(selector) + `, ` + jsString(string(r)) + `)`
		if err := d.eval(ins, &ok); err != nil {
			return err
		}
		delay := base + rand.Float64()*34/speed
		if strings.ContainsRune("，。、；：！？", r) {
			delay += 210 / speed
		}
		if i > 0 && i%90 == 0 {
			delay += 900 / speed
		}
		if i > 0 && i%25 == 0 {
			// 定期回收焦点，避免富文本编辑器重渲染后丢光标
			refocus := `(function(sel){
				var el = document.querySelector(sel);
				if (!el) return false;
				el.focus();
				return true;
			})(` + jsString(selector) + `)`
			_ = d.eval(refocus, &ok)
		}
		time.Sleep(time.Duration(math.Max(1, delay)) * time.Millisecond)
	}
	return nil
}

// BodyLen 返回正文区的汉字数。
func (d *Driver) BodyLen() int {
	var n int
	_ = d.eval(`(function(){
		var el = document.querySelector('[data-fn-body]') || document.querySelector('.ProseMirror') || document.querySelector('[contenteditable=true]');
		if (!el) return 0;
		var t = (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') ? el.value : (el.innerText || el.textContent || '');
		var m = t.match(/[\u4e00-\u9fa5]/g);
		return m ? m.length : 0;
	})()`, &n)
	return n
}

// BodyTail 返回正文结尾若干字（用于校验是否写完）。
func (d *Driver) BodyTail(n int) string {
	var s string
	_ = d.eval(`(function(k){
		var el = document.querySelector('[data-fn-body]') || document.querySelector('.ProseMirror') || document.querySelector('[contenteditable=true]');
		if (!el) return '';
		var t = (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') ? el.value : (el.innerText || el.textContent || '');
		t = t.replace(/\s/g, '');
		return t.slice(-k);
	})(`+fmt.Sprint(n)+`)`, &s)
	return s
}
