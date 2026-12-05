package ui

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"

	"fyne.io/fyne/v2"
	"fyne.io/fyne/v2/container"
	"fyne.io/fyne/v2/dialog"
	"fyne.io/fyne/v2/theme"
	"fyne.io/fyne/v2/widget"

	"github.com/jianbaobao/novelstudio-fnos/internal/ai"
	"github.com/jianbaobao/novelstudio-fnos/internal/publish"
	"github.com/jianbaobao/novelstudio-fnos/internal/site"
	"github.com/jianbaobao/novelstudio-fnos/internal/store"
	"github.com/jianbaobao/novelstudio-fnos/internal/text"
)

func (u *UI) studioTab() fyne.CanvasObject {
	projSel := widget.NewSelect(nil, func(name string) {
		for _, p := range u.rt.Projects.All() {
			if p.Name == name {
				u.projectID = p.ID
				u.rt.Settings.Update(func(s *store.Settings) { s.UI.LastProject = p.ID })
				u.setStatus("已选择《" + p.Name + "》")
				return
			}
		}
	})

	newBtn := widget.NewButtonWithIcon("新建作品", theme.ContentAddIcon(), func() {
		entry := widget.NewEntry()
		entry.SetPlaceHolder("作品名称")
		dirEntry := widget.NewMultiLineEntry()
		dirEntry.SetPlaceHolder("方向与思路，例如：都市异能，被裁员的算法工程师意外获得看见命运漏洞的能力")
		dirEntry.SetMinRowsVisible(4)
		form := container.NewVBox(widget.NewLabel("新建作品"), entry, dirEntry)
		dialog.ShowCustomConfirm("新建作品", "创建", "取消", form, func(ok bool) {
			if !ok || strings.TrimSpace(entry.Text) == "" {
				return
			}
			p := u.rt.Projects.Create(strings.TrimSpace(entry.Text), strings.TrimSpace(dirEntry.Text))
			u.projectID = p.ID
			projSel.SetOptions(u.projectNames())
			projSel.SetSelected(p.Name)
			u.setStatus("已创建《" + p.Name + "》")
		}, u.w)
	})

	projSel.PlaceHolder = "选择作品"
	refreshBtn := widget.NewButtonWithIcon("", theme.ViewRefreshIcon(), func() {
		projSel.SetOptions(u.projectNames())
	})

	topRow := container.NewBorder(nil, nil, nil,
		container.NewHBox(refreshBtn, newBtn), projSel)

	// —— 参数区 ——
	platformSel := widget.NewSelect([]string{"番茄小说", "七猫中文网"}, nil)
	if u.rt.Settings.Get().Publish.Platform == "qimao" {
		platformSel.SetSelected("七猫中文网")
	} else {
		platformSel.SetSelected("番茄小说")
	}

	chapterEntry := widget.NewEntry()
	chapterEntry.SetText(strconv.Itoa(u.rt.Settings.Get().Writing.ChaptersPerRun))

	wordEntry := widget.NewEntry()
	wordEntry.SetText(strconv.Itoa(u.rt.Settings.Get().Writing.TargetWordsPerChapter))

	speedEntry := widget.NewEntry()
	speedEntry.SetText(fmt.Sprintf("%.1f", u.rt.Settings.Get().Typing.Speed))

	directionEntry := widget.NewMultiLineEntry()
	directionEntry.SetMinRowsVisible(3)
	directionEntry.SetPlaceHolder("方向与思路（留空则用作品里保存的）")

	params := container.NewGridWithColumns(2,
		widget.NewLabel("发布平台"), platformSel,
		widget.NewLabel("本次章节数"), chapterEntry,
		widget.NewLabel("每章目标字数"), wordEntry,
		widget.NewLabel("打字速度倍率"), speedEntry,
	)

	applyParams := func() {
		ch, _ := strconv.Atoi(chapterEntry.Text)
		wd, _ := strconv.Atoi(wordEntry.Text)
		sp, _ := strconv.ParseFloat(speedEntry.Text, 64)
		plat := "fanqie"
		if platformSel.Selected == "七猫中文网" {
			plat = "qimao"
		}
		_ = u.rt.Settings.Update(func(s *store.Settings) {
			if ch > 0 {
				s.Writing.ChaptersPerRun = ch
			}
			if wd > 0 {
				s.Writing.TargetWordsPerChapter = wd
			}
			if sp > 0 {
				s.Typing.Speed = sp
			}
			s.Publish.Platform = plat
		})
		if u.projectID != "" {
			_ = u.rt.Projects.Update(u.projectID, func(p *store.Project) {
				if ch > 0 {
					p.Run.ChaptersPerRun = ch
				}
				if wd > 0 {
					p.Run.TargetWordsPerChapter = wd
				}
				if sp > 0 {
					p.Run.TypingSpeed = sp
				}
				p.Run.Platform = plat
				if d := strings.TrimSpace(directionEntry.Text); d != "" {
					p.Direction = d
				}
			})
		}
	}

	// —— 操作按钮 ——
	planBtn := widget.NewButtonWithIcon("生成设定与大纲", theme.DownloadIcon(), func() {
		u.runPlan(applyParams, directionEntry)
	})
	writeBtn := widget.NewButtonWithIcon("写章节（不上传）", theme.DocumentCreateIcon(), func() {
		u.runWrite(applyParams)
	})
	publishBtn := widget.NewButtonWithIcon("上传到平台", theme.UploadIcon(), func() {
		u.runPublish(applyParams)
	})
	retryBtn := widget.NewButtonWithIcon("重传失败章节", theme.ViewRefreshIcon(), func() {
		u.runRetryFailed(applyParams)
	})
	stopBtn := widget.NewButtonWithIcon("停止", theme.MediaStopIcon(), func() {
		u.rt.Runner.Cancel()
		u.setStatus("已请求停止")
	})
	stopBtn.Importance = widget.DangerImportance

	btns := container.NewHBox(planBtn, writeBtn, publishBtn, retryBtn, stopBtn)

	btnRow := container.NewHBox(
		widget.NewButtonWithIcon("只写不发布", theme.DocumentCreateIcon(), func() {
			u.runWrite(applyParams)
		}),
		widget.NewButtonWithIcon("发布试跑（只填不发）", theme.VisibilityIcon(), func() {
			u.setStatus("试跑已并入「写章节」：只写本地，不上传")
		}),
	)

	logPanel := container.NewBorder(
		widget.NewLabel("运行日志"),
		nil, nil, nil,
		container.NewVScroll(u.logList()),
	)

	form := container.NewVBox(
		topRow,
		widget.NewSeparator(),
		widget.NewLabel("本次任务参数"),
		params,
		directionEntry,
		btns,
		btnRow,
		widget.NewSeparator(),
		container.NewGridWrap(fyne.NewSize(0, 260), logPanel),
	)

	return container.NewVScroll(form)
}

func (u *UI) projectNames() []string {
	names := []string{}
	for _, p := range u.rt.Projects.All() {
		names = append(names, p.Name)
	}
	return names
}

func (u *UI) currentProject() *store.Project {
	if u.projectID == "" {
		return nil
	}
	return u.rt.Projects.Get(u.projectID)
}

// ---- 生成大纲 ----
func (u *UI) runPlan(apply func(), dirEntry *widget.Entry) {
	apply()
	p := u.currentProject()
	if p == nil {
		dialog.ShowInformation("提示", "请先新建或选择一个作品", u.w)
		return
	}
	direction := strings.TrimSpace(dirEntry.Text)
	if direction == "" {
		direction = p.Direction
	}
	if direction == "" {
		dialog.ShowInformation("提示", "请填写方向与思路", u.w)
		return
	}
	platform := u.platformLabel()
	u.setStatus("正在生成设定与大纲…")
	go func() {
		client := u.rt.AIClient()
		prompt := ai.PlanPrompt(direction, platform, 12)
		raw, _, err := client.Chat("你是资深网文主编，只输出严格 JSON。", prompt, nil)
		if err != nil {
			u.appendLog("生成失败：" + err.Error())
			fyne.Do(func() { u.setStatus("生成失败：" + err.Error()) })
			return
		}
		book, err := ai.ParsePlan(raw)
		if err != nil {
			u.appendLog("解析大纲失败：" + err.Error())
			fyne.Do(func() { u.setStatus("解析大纲失败") })
			return
		}
		err = u.rt.Projects.Update(p.ID, func(pp *store.Project) {
			book.Apply(pp)
		})
		if err != nil {
			u.appendLog("保存失败：" + err.Error())
			return
		}
		u.appendLog(fmt.Sprintf("设定完成：《%s》 共 %d 章大纲", book.Title, len(book.Outline)))
		fyne.Do(func() { u.setStatus("设定完成：《" + book.Title + "》") })
	}()
}

// ---- 写章节 ----
func (u *UI) runWrite(apply func()) {
	apply()
	p := u.currentProject()
	if p == nil {
		dialog.ShowInformation("提示", "请先新建或选择一个作品", u.w)
		return
	}
	if len(p.Outline) == 0 {
		dialog.ShowInformation("提示", "还没有大纲，请先生成设定与大纲", u.w)
		return
	}
	cfg := u.rt.Settings.Get()
	count := cfg.Writing.ChaptersPerRun
	target := cfg.Writing.TargetWordsPerChapter
	platform := u.platformLabel()

	go func() {
		client := u.rt.AIClient()
		for i := 0; i < count; i++ {
			cur := u.rt.Projects.Get(p.ID)
			idx := u.rt.Projects.NextIndex(p.ID)
			spec, ok := ai.FindOutline(cur.Outline, idx)
			if !ok {
				u.appendLog(fmt.Sprintf("没有第 %d 章的大纲，先补一版", idx))
				raw, _, err := client.Chat("你是资深网文主编，只输出严格 JSON。",
					ai.PlanPrompt(cur.Direction, platform, idx+4), nil)
				if err != nil {
					u.appendLog("补大纲失败：" + err.Error())
					return
				}
				if book, err2 := ai.ParsePlan(raw); err2 == nil {
					_ = u.rt.Projects.Update(p.ID, func(pp *store.Project) { book.MergeOutline(pp) })
					cur = u.rt.Projects.Get(p.ID)
					spec, ok = ai.FindOutline(cur.Outline, idx)
				}
				if !ok {
					u.appendLog("仍然没有大纲，停止")
					return
				}
			}
			fyne.Do(func() { u.setStatus(fmt.Sprintf("正在写第 %d 章…", idx)) })

			ctx := ai.ChapterCtx{
				Title: cur.Meta.Title, Genre: cur.Meta.Genre, Tone: cur.Meta.Tone,
				Protagonist: cur.Meta.Protagonist.Name + "（" + cur.Meta.Protagonist.Identity + "，" + cur.Meta.Protagonist.Personality + "）",
				GoldenFinger: cur.Meta.GoldenFinger, Worldview: cur.Meta.Worldview,
			}
			refs := []string{}
			if cfg.Writing.UseTrainingRefs {
				refs = u.rt.Training.References(cur.Meta.Genre+" "+spec.Goal, cfg.Writing.RefsCount)
			}
			prevTail := ""
			if c := ai.LastChapter(cur.Chapters); c != nil {
				prevTail = tailRunes(c.Content, 420)
			}
			prompt := ai.ChapterPrompt(ctx, spec, target, refs, prevTail, platform)
			body, _, err := client.Chat("你是中文网络小说作者，文笔干净、有画面感，严格按要求输出正文。", prompt, nil)
			if err != nil {
				u.appendLog(fmt.Sprintf("第 %d 章写失败：%s", idx, err.Error()))
				_ = u.rt.Projects.UpsertChapter(p.ID, store.Chapter{Index: idx, Status: "failed", Error: err.Error()})
				return
			}
			content := text.SanitizeContent(body)
			if platform == "七猫中文网" {
				content = text.SanitizeContent(text.PolishText(content))
				if chk := text.StyleCheck(content); !chk.OK {
					var parts []string
					for _, is := range chk.Issues {
						parts = append(parts, fmt.Sprintf("%s×%d", is.Label, is.Count))
					}
					u.appendLog(fmt.Sprintf("第 %d 章文笔体检：%s", idx, strings.Join(parts, "、")))
				} else {
					u.appendLog(fmt.Sprintf("第 %d 章文笔体检通过", idx))
				}
			}
			wordCount := text.CountWords(content)
			_ = u.rt.Projects.UpsertChapter(p.ID, store.Chapter{
				Index: idx, Title: spec.Title, Content: content,
				Words: wordCount, Status: "written", Summary: truncateRunes(content, 90),
			})
			u.appendLog(fmt.Sprintf("第 %d 章完成：%d 字", idx, wordCount))
		}
		fyne.Do(func() { u.setStatus("写作完成") })
	}()
}

// ---- 上传 ----
func (u *UI) runPublish(apply func()) {
	apply()
	if u.currentProject() == nil {
		dialog.ShowInformation("提示", "请先选择作品", u.w)
		return
	}
	cfg := u.rt.Settings.Get()
	platform := site.Fanqie
	if cfg.Publish.Platform == "qimao" {
		platform = site.Qimao
	}
	if skip, reason := site.ShouldSkipForNight(platform, cfg.Publish.ForceNight, time.Now()); skip {
		dialog.ShowInformation("夜间保护", reason, u.w)
		return
	}
	u.startPublish(publish.RunOptions{MaxChapters: cfg.Writing.ChaptersPerRun})
}

func (u *UI) runRetryFailed(apply func()) {
	apply()
	if u.currentProject() == nil {
		dialog.ShowInformation("提示", "请先选择作品", u.w)
		return
	}
	u.startPublish(publish.RunOptions{OnlyFailed: true})
}

func (u *UI) startPublish(opts publish.RunOptions) {
	p := u.currentProject()
	if p == nil {
		return
	}
	if u.rt.Runner.IsRunning() {
		dialog.ShowInformation("提示", "已有任务在跑", u.w)
		return
	}
	u.prog.Show()
	u.prog.SetValue(0)
	u.setStatus("正在启动浏览器…")
	cfg := u.rt.Settings.Get()
	platform := site.Fanqie
	if cfg.Publish.Platform == "qimao" {
		platform = site.Qimao
	}
	go func() {
		ctx := context.Background()
		if _, err := u.rt.EnsureDriver(ctx, platform, false); err != nil {
			u.appendLog("浏览器启动失败：" + err.Error())
			fyne.Do(func() {
				u.prog.Hide()
				u.setStatus("浏览器启动失败")
				dialog.ShowError(err, u.w)
			})
			return
		}
		// 先打开工作台，让用户确认登录
		if d, err := u.rt.EnsureDriver(ctx, platform, false); err == nil {
			_ = d.Go(workbenchURLOf(platform))
		}
		u.appendLog("浏览器已打开，如未登录请在浏览器窗口里登录（登录态会记住）")
		results, err := u.rt.Runner.Run(ctx, p.ID, opts)
		fyne.Do(func() {
			u.prog.Hide()
		})
		if err != nil {
			u.appendLog("发布失败：" + err.Error())
			fyne.Do(func() { u.setStatus("发布失败：" + err.Error()) })
			return
		}
		okN := 0
		for _, r := range results {
			if r.OK {
				okN++
			}
		}
		msg := fmt.Sprintf("发布结束：成功 %d / %d 章", okN, len(results))
		u.appendLog(msg)
		fyne.Do(func() { u.setStatus(msg) })
	}()
}

func publishOnlyIndex(i int) publish.RunOptions {
	return publish.RunOptions{OnlyIndex: i}
}

func workbenchURLOf(p site.Platform) string {
	if p == site.Qimao {
		return "https://author.qimao.com"
	}
	return "https://fanqienovel.com/main/writer/"
}

func tailRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[len(r)-n:])
}

func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}
