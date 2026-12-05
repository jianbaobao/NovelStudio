package ui

import (
	"fmt"
	"strings"
	"sync"

	"fyne.io/fyne/v2"
	"fyne.io/fyne/v2/container"
	"fyne.io/fyne/v2/layout"
	"fyne.io/fyne/v2/theme"
	"fyne.io/fyne/v2/widget"

	"github.com/jianbaobao/novelstudio-fnos/internal/data"
)

// UI 持有界面状态。
type UI struct {
	rt *data.Runtime
	w  fyne.Window

	logs   []string
	logMu  sync.Mutex
	logBox *widget.List

	status *widget.Label
	prog   *widget.ProgressBar

	// 当前选中作品
	projectID string
	onProject func(string)
}

// Build 组装主窗口。
func Build(rt *data.Runtime, w fyne.Window) {
	u := &UI{rt: rt, w: w}
	u.status = widget.NewLabel("就绪")
	u.prog = widget.NewProgressBar()
	u.prog.Hide()

	rt.SetLogger(u.appendLog)

	tabs := container.NewAppTabs(
		container.NewTabItemWithIcon("创作台", theme.HomeIcon(), u.studioTab()),
		container.NewTabItemWithIcon("章节", theme.ListIcon(), u.chaptersTab()),
		container.NewTabItemWithIcon("素材库", theme.StorageIcon(), u.materialsTab()),
		container.NewTabItemWithIcon("设置", theme.SettingsIcon(), u.settingsTab()),
	)
	tabs.SetTabLocation(container.TabLocationTop)

	bottom := container.NewVBox(
		widget.NewSeparator(),
		container.NewBorder(nil, nil, nil, u.prog, u.status),
	)
	w.SetContent(container.NewBorder(nil, bottom, nil, nil, tabs))
}

func (u *UI) setStatus(s string) {
	u.status.SetText(s)
}

// appendLog 追加一条日志（线程安全，界面用 List 懒渲染）。
func (u *UI) appendLog(s string) {
	if strings.TrimSpace(s) == "" {
		return
	}
	u.logMu.Lock()
	u.logs = append(u.logs, s)
	if len(u.logs) > 800 {
		u.logs = u.logs[len(u.logs)-800:]
	}
	n := len(u.logs)
	u.logMu.Unlock()
	if u.logBox != nil {
		fyne.Do(func() {
			u.logBox.Refresh()
			if n > 0 {
				u.logBox.ScrollToBottom()
			}
		})
	}
}

func (u *UI) logList() *widget.List {
	u.logBox = widget.NewList(
		func() int {
			u.logMu.Lock()
			defer u.logMu.Unlock()
			return len(u.logs)
		},
		func() fyne.CanvasObject {
			l := widget.NewLabel("")
			l.Wrapping = fyne.TextWrapWord
			l.TextStyle = fyne.TextStyle{Monospace: true}
			return l
		},
		func(i widget.ListItemID, o fyne.CanvasObject) {
			u.logMu.Lock()
			if i < len(u.logs) {
				o.(*widget.Label).SetText(u.logs[i])
			}
			u.logMu.Unlock()
		},
	)
	return u.logBox
}

func (u *UI) projects() []*dataProject {
	list := u.rt.Projects.All()
	out := make([]*dataProject, 0, len(list))
	for _, p := range list {
		out = append(out, &dataProject{ID: p.ID, Name: p.Name})
	}
	return out
}

type dataProject struct {
	ID   string
	Name string
}

func (u *UI) platformLabel() string {
	p := u.rt.Settings.Get().Publish.Platform
	if p == "qimao" {
		return "七猫中文网"
	}
	return "番茄小说"
}

func (u *UI) statusLine() string {
	return fmt.Sprintf("平台：%s ｜ 引擎：%s ｜ 数据：%s", u.platformLabel(), u.rt.ProviderSummary(), u.rt.DataDir)
}

var _ = layout.NewSpacer
