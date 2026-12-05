package site

import (
	"fmt"
	"strings"
	"time"

	"github.com/chromedp/chromedp"
)

// EnsureEditor 打开「新建章节」并进入编辑页。
func (d *Driver) EnsureEditor() error {
	if d.HasEditor() {
		return nil
	}
	// 番茄的「新建章节」是普通链接，直接读 href 跳转最稳
	var href string
	_ = d.eval(`(function(){
		var as = document.querySelectorAll('a[href]');
		for (var i = 0; i < as.length; i++) {
			var t = (as[i].textContent || '').replace(/\s+/g, ' ').trim();
			if (t === '新建章节' || t === '写新章节') {
				var r = as[i].getBoundingClientRect();
				if (r.width < 8) continue;
				return as[i].getAttribute('href') || '';
			}
		}
		return '';
	})()`, &href)

	if href != "" {
		var origin string
		_ = d.eval("location.origin", &origin)
		target := href
		if !strings.HasPrefix(href, "http") {
			target = origin + href
		}
		d.log("「新建章节」是链接，直接跳转")
		if err := d.Go(target); err == nil {
			for i := 0; i < 20; i++ {
				time.Sleep(time.Second)
				if d.HasEditor() {
					return nil
				}
			}
		}
	}
	// 兜底：点按钮
	if text, err := d.clickByText("新建章节", "写新章节", "开始写作"); err == nil && text != "" {
		d.log("已点击「%s」", text)
		for i := 0; i < 20; i++ {
			time.Sleep(time.Second)
			if d.HasEditor() {
				return nil
			}
		}
	}
	return fmt.Errorf("未能进入章节编辑页（请确认已在本书的章节管理页）")
}

// Selectors 按优先级返回候选选择器。
func (d *Driver) pick(selectors ...string) string {
	for _, sel := range selectors {
		var ok bool
		_ = d.eval(`(function(s){ return !!document.querySelector(s); })(`+jsString(sel)+`)`, &ok)
		if ok {
			return sel
		}
	}
	return ""
}

// FillSerial 填写章节序号。返回 ok/skipped/error。
func (d *Driver) FillSerial(serial int) (string, error) {
	sel := d.pick("input.serial-input", "input[class*=serial-input]")
	if sel == "" {
		return "skipped", nil // 页面没有这个字段
	}
	var ok bool
	script := `(function(sel, v){
		var el = document.querySelector(sel);
		if (!el) return false;
		el.scrollIntoView({ block: 'center' });
		el.focus();
		try { el.select(); } catch (e) {}
		var d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
		if (d && d.set) { d.set.call(el, v); } else { el.value = v; }
		el.dispatchEvent(new Event('input', { bubbles: true }));
		el.dispatchEvent(new Event('change', { bubbles: true }));
		return String(el.value) === String(v);
	})(` + jsString(sel) + `, ` + jsString(fmt.Sprint(serial)) + `)`
	if err := d.eval(script, &ok); err != nil {
		return "error", err
	}
	if !ok {
		return "mismatch", nil
	}
	return "ok", nil
}

// FillTitle 填写章节标题。
func (d *Driver) FillTitle(title string) error {
	sel := d.pick("input[placeholder='请输入标题']", "input[placeholder*='标题']", "input[placeholder*='章节名']", "[data-ns-chap=title]")
	if sel == "" {
		return fmt.Errorf("找不到章节标题输入框")
	}
	return d.TypeInto(sel, CleanTitle(title), 6) // 标题短，直接高速写
}

// FillBody 填写正文。
func (d *Driver) FillBody(body string, speed float64) error {
	sel := d.pick(".ProseMirror", "[contenteditable=true]", "textarea")
	if sel == "" {
		return fmt.Errorf("找不到正文编辑区")
	}
	// 打标记，便于后续读回
	_ = d.eval(`(function(sel){ var el=document.querySelector(sel); if(el) el.setAttribute('data-fn-body','1'); return true; })(`+jsString(sel)+`)`, new(bool))
	return d.TypeInto(sel, body, speed)
}

// Publish 走完整发布流程：下一步 → 内容检测 → 发布设置 → 确认提交。
func (d *Driver) Publish(opts PublishOptions) (PublishResult, error) {
	if skip, reason := ShouldSkipForNight(d.cfg.Platform, opts.ForceNight, time.Now()); skip {
		return PublishResult{OK: false, Skipped: true, Reason: reason}, nil
	}

	// 1) 点「下一步」
	if text, err := d.clickByText("下一步", "发布", "提交审核"); err != nil || text == "" {
		return PublishResult{}, fmt.Errorf("找不到「下一步」按钮")
	} else {
		d.log("已点击「%s」", text)
	}
	time.Sleep(4 * time.Second)

	// 2) 等内容检测对话框
	detected := false
	for i := 0; i < 12; i++ {
		page, _ := d.PageText()
		if strings.Contains(page, "内容检测") || strings.Contains(page, "基础检测") {
			detected = true
			break
		}
		if strings.Contains(page, "发布设置") || strings.Contains(page, "确认提交") {
			break
		}
		time.Sleep(time.Second)
	}
	if detected {
		if text, _ := d.clickByText("仅基础检测", "基础检测"); text != "" {
			d.log("内容检测：选择「%s」", text)
			for i := 0; i < 15; i++ {
				page, _ := d.PageText()
				if strings.Contains(page, "检测暂无风险") || strings.Contains(page, "可发布") ||
					strings.Contains(page, "发布设置") {
					d.log("内容检测完成")
					break
				}
				time.Sleep(time.Second)
			}
		}
		time.Sleep(2 * time.Second)
	}

	// 3) 发布设置：是否使用AI → 是
	if ok, err := d.chooseAIYes(); err == nil && ok {
		d.log("发布设置：是否使用AI → 是")
		time.Sleep(800 * time.Millisecond)
	}

	// 4) 点确认提交（多轮，直到离开编辑页）
	for round := 0; round < 3; round++ {
		text, err := d.clickByText("确认提交", "确定发布", "确认发布", "发布")
		if err != nil || text == "" {
			break
		}
		d.log("发布设置：点击「%s」", text)
		time.Sleep(3 * time.Second)
		if !d.HasEditor() {
			return PublishResult{OK: true, Mode: "nav"}, nil
		}
		// 可能有二次确认
		if t2, _ := d.clickByText("确定", "确认"); t2 != "" {
			d.log("二次确认：%s", t2)
			time.Sleep(2500 * time.Millisecond)
			if !d.HasEditor() {
				return PublishResult{OK: true, Mode: "nav"}, nil
			}
		}
	}

	page, _ := d.PageText()
	if strings.Contains(page, "发布成功") || strings.Contains(page, "提交成功") {
		return PublishResult{OK: true, Mode: "toast"}, nil
	}
	return PublishResult{OK: false, Reason: "未检测到发布成功的页面反馈"}, nil
}

// chooseAIYes 处理 arco radio 的「是否使用AI → 是」。
func (d *Driver) chooseAIYes() (bool, error) {
	var ok bool
	script := `(function(){
		var labels = document.querySelectorAll('label.arco-radio,[class*=arco-radio]');
		for (var i = 0; i < labels.length; i++) {
			var el = labels[i];
			var t = (el.textContent || '').replace(/\s+/g, ' ').trim();
			if (t !== '是') continue;
			var inp = el.querySelector('input[type=radio]');
			if (inp) { inp.click(); }
			el.click();
			var checked = document.querySelectorAll('.arco-radio-checked');
			for (var k = 0; k < checked.length; k++) {
				if ((checked[k].textContent || '').trim() === '是') return true;
			}
			return !!(inp && inp.checked);
		}
		return false;
	})()`
	if err := d.eval(script, &ok); err != nil {
		return false, err
	}
	return ok, nil
}

// Click 在坐标上真实点击（供测试或高级流程使用）。
func (d *Driver) Click(x, y float64) error {
	return chromedp.Run(d.ctx, chromedp.MouseClickXY(x, y))
}
