package ui

import (
	"fmt"
	"strconv"
	"strings"

	"fyne.io/fyne/v2"
	"fyne.io/fyne/v2/container"
	"fyne.io/fyne/v2/dialog"
	"fyne.io/fyne/v2/theme"
	"fyne.io/fyne/v2/widget"

	"github.com/jianbaobao/novelstudio-fnos/internal/store"
	"github.com/jianbaobao/novelstudio-fnos/internal/text"
)

func (u *UI) chaptersTab() fyne.CanvasObject {
	list := widget.NewList(
		func() int {
			p := u.currentProject()
			if p == nil {
				return 0
			}
			return len(p.Chapters)
		},
		func() fyne.CanvasObject {
			return widget.NewLabel("")
		},
		func(i widget.ListItemID, o fyne.CanvasObject) {
			p := u.currentProject()
			if p == nil || i >= len(p.Chapters) {
				return
			}
			c := p.Chapters[i]
			mark := "·"
			switch c.Status {
			case "published":
				mark = "✔"
			case "failed":
				mark = "✘"
			case "written":
				mark = "○"
			}
			o.(*widget.Label).SetText(fmt.Sprintf("%s 第%d章 %s（%d 字）", mark, c.Index, c.Title, c.Words))
		},
	)

	titleEntry := widget.NewEntry()
	titleEntry.SetPlaceHolder("章节标题")
	bodyEntry := widget.NewMultiLineEntry()
	bodyEntry.SetPlaceHolder("章节正文")
	bodyEntry.SetMinRowsVisible(18)
	wordLabel := widget.NewLabel("0 字")
	statusLabel := widget.NewLabel("")

	current := -1
	load := func(idx int) {
		p := u.currentProject()
		if p == nil || idx < 0 || idx >= len(p.Chapters) {
			titleEntry.SetText("")
			bodyEntry.SetText("")
			wordLabel.SetText("0 字")
			return
		}
		current = idx
		c := p.Chapters[idx]
		titleEntry.SetText(c.Title)
		bodyEntry.SetText(c.Content)
		wordLabel.SetText(fmt.Sprintf("%d 字", text.CountWords(c.Content)))
		statusLabel.SetText("状态：" + c.Status + statusSuffix(c.Error))
	}
	list.OnSelected = func(id widget.ListItemID) { load(id) }

	saveBtn := widget.NewButtonWithIcon("保存", theme.DocumentSaveIcon(), func() {
		p := u.currentProject()
		if p == nil || current < 0 || current >= len(p.Chapters) {
			return
		}
		idx := p.Chapters[current].Index
		content := text.SanitizeContent(bodyEntry.Text)
		_ = u.rt.Projects.UpsertChapter(p.ID, store.Chapter{
			Index: idx, Title: titleEntry.Text, Content: content,
			Words: text.CountWords(content),
		})
		u.appendLog(fmt.Sprintf("已保存第 %d 章", idx))
		list.Refresh()
		wordLabel.SetText(fmt.Sprintf("%d 字", text.CountWords(content)))
		u.setStatus(fmt.Sprintf("第 %d 章已保存", idx))
	})

	checkBtn := widget.NewButtonWithIcon("发布前体检", theme.SearchIcon(), func() {
		res := text.StyleCheck(bodyEntry.Text)
		if res.OK {
			dialog.ShowInformation("体检结果", "没有发现明显问题", u.w)
			return
		}
		var lines []string
		for _, is := range res.Issues {
			lines = append(lines, fmt.Sprintf("· %s ×%d", is.Label, is.Count))
		}
		dialog.ShowInformation("体检结果", strings.Join(lines, "\n"), u.w)
	})

	pubBtn := widget.NewButtonWithIcon("上传此章", theme.UploadIcon(), func() {
		p := u.currentProject()
		if p == nil || current < 0 || current >= len(p.Chapters) {
			return
		}
		if current >= 0 {
			idx := p.Chapters[current].Index
			u.startPublish(publishOnlyIndex(idx))
		}
	})

	bar := container.NewHBox(saveBtn, checkBtn, pubBtn, wordLabel)

	right := container.NewBorder(
		container.NewVBox(titleEntry, bar, statusLabel),
		nil, nil, nil,
		bodyEntry,
	)

	split := container.NewHSplit(
		container.NewBorder(widget.NewLabel("章节列表"), nil, nil, nil, list),
		right,
	)
	split.Offset = 0.28
	return split
}

func statusSuffix(errMsg string) string {
	if strings.TrimSpace(errMsg) == "" {
		return ""
	}
	return "（" + errMsg + "）"
}

// refreshChapters 供外部触发。
func (u *UI) refreshChapters() {
	_ = strconv.Itoa(0)
}
