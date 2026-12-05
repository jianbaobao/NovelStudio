package ui

import (
	"fmt"
	"strings"

	"fyne.io/fyne/v2"
	"fyne.io/fyne/v2/container"
	"fyne.io/fyne/v2/dialog"
	"fyne.io/fyne/v2/theme"
	"fyne.io/fyne/v2/widget"

)

func (u *UI) materialsTab() fyne.CanvasObject {
	countLabel := widget.NewLabel(fmt.Sprintf("已索引片段：%d", u.rt.Training.Count()))
	queryEntry := widget.NewEntry()
	queryEntry.SetPlaceHolder("输入关键词检索风格片段，例如：雨夜的氛围")
	resultBox := widget.NewMultiLineEntry()
	resultBox.SetMinRowsVisible(12)
	resultBox.SetPlaceHolder("检索结果会显示在这里")

	searchBtn := widget.NewButtonWithIcon("检索", theme.SearchIcon(), func() {
		q := strings.TrimSpace(queryEntry.Text)
		if q == "" {
			return
		}
		refs := u.rt.Training.References(q, 5)
		if len(refs) == 0 {
			resultBox.SetText("没有匹配的片段")
			return
		}
		var b strings.Builder
		for i, r := range refs {
			b.WriteString(fmt.Sprintf("【%d】%s\n\n", i+1, r))
		}
		resultBox.SetText(b.String())
	})

	addBtn := widget.NewButtonWithIcon("导入外部素材", theme.ContentAddIcon(), func() {
		entry := widget.NewMultiLineEntry()
		entry.SetMinRowsVisible(12)
		entry.SetPlaceHolder("把要学习的文本粘贴到这里")
		nameEntry := widget.NewEntry()
		nameEntry.SetPlaceHolder("素材名称")
		form := container.NewVBox(widget.NewLabel("素材名称"), nameEntry, widget.NewLabel("素材正文"), entry)
		dialog.ShowCustomConfirm("导入素材", "导入", "取消", form, func(ok bool) {
			if !ok || strings.TrimSpace(entry.Text) == "" {
				return
			}
			name := strings.TrimSpace(nameEntry.Text)
			if name == "" {
				name = "未命名素材"
			}
			n := u.rt.Training.Add(name, entry.Text, nil)
			if err := u.rt.Training.Save(); err != nil {
				u.appendLog("保存素材失败：" + err.Error())
			}
			countLabel.SetText(fmt.Sprintf("已索引片段：%d", u.rt.Training.Count()))
			u.appendLog(fmt.Sprintf("已导入《%s》，切分为 %d 个片段", name, n))
		}, u.w)
	})

	statsLabel := widget.NewLabel("")
	statsLabel.Wrapping = fyne.TextWrapWord
	statsLabel.SetText("训练库用于给 AI 提供「语感参照」：\n· 只学句子节奏与画面感，禁止照抄\n· 分片长度 520 字，带重叠\n· 支持关键词检索（BM25）")

	top := container.NewHBox(countLabel, addBtn)
	searchRow := container.NewBorder(nil, nil, nil, searchBtn, queryEntry)

	return container.NewVBox(
		top,
		widget.NewSeparator(),
		statsLabel,
		widget.NewSeparator(),
		widget.NewLabel("检索"),
		searchRow,
		container.NewVScroll(resultBox),
	)
}
