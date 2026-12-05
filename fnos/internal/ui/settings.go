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
)

func (u *UI) settingsTab() fyne.CanvasObject {
	cfg := u.rt.Settings.Get()
	provider := cfg.Providers[0]

	nameEntry := widget.NewEntry()
	nameEntry.SetText(provider.Name)
	baseEntry := widget.NewEntry()
	baseEntry.SetText(provider.BaseURL)
	modelEntry := widget.NewEntry()
	modelEntry.SetText(provider.Model)
	keyEntry := widget.NewPasswordEntry()
	keyEntry.SetText(provider.APIKey)
	protoSel := widget.NewSelect([]string{"openai", "anthropic"}, nil)
	protoSel.SetSelected(provider.Protocol)
	tempEntry := widget.NewEntry()
	tempEntry.SetText(fmt.Sprintf("%.2f", provider.Temperature))

	platformSel := widget.NewSelect([]string{"番茄小说", "七猫中文网"}, nil)
	if cfg.Publish.Platform == "qimao" {
		platformSel.SetSelected("七猫中文网")
	} else {
		platformSel.SetSelected("番茄小说")
	}

	speedEntry := widget.NewEntry()
	speedEntry.SetText(fmt.Sprintf("%.1f", cfg.Typing.Speed))
	gapEntry := widget.NewEntry()
	gapEntry.SetText(strconv.Itoa(cfg.Publish.ChapterGapMs))
	retryEntry := widget.NewEntry()
	retryEntry.SetText(strconv.Itoa(cfg.Publish.Retry))

	stopSel := widget.NewSelect([]string{"跳过继续", "遇错停止"}, nil)
	if cfg.Publish.StopOnError {
		stopSel.SetSelected("遇错停止")
	} else {
		stopSel.SetSelected("跳过继续")
	}
	autoRetrySel := widget.NewSelect([]string{"开启", "关闭"}, nil)
	if cfg.Publish.AutoRetryFailed {
		autoRetrySel.SetSelected("开启")
	} else {
		autoRetrySel.SetSelected("关闭")
	}
	retryBudgetEntry := widget.NewEntry()
	retryBudgetEntry.SetText(strconv.Itoa(cfg.Publish.RetryBudgetMin))
	chapTimeoutEntry := widget.NewEntry()
	chapTimeoutEntry.SetText(strconv.Itoa(cfg.Publish.ChapterTimeoutMin))
	nightSel := widget.NewSelect([]string{"启用夜间保护", "允许夜间发布"}, nil)
	if cfg.Publish.ForceNight {
		nightSel.SetSelected("允许夜间发布")
	} else {
		nightSel.SetSelected("启用夜间保护")
	}

	resultLabel := widget.NewLabel("")
	resultLabel.Wrapping = fyne.TextWrapWord

	testBtn := widget.NewButtonWithIcon("测试连接", theme.MediaPlayIcon(), func() {
		u.saveSettingsForm(provider.ID, nameEntry, baseEntry, modelEntry, keyEntry, protoSel, tempEntry,
			platformSel, speedEntry, gapEntry, retryEntry, stopSel, autoRetrySel, retryBudgetEntry, chapTimeoutEntry, nightSel)
		client := u.rt.AIClient()
		resultLabel.SetText("正在测试…")
		go func() {
			err := client.TestConnection()
			fyne.Do(func() {
				if err != nil {
					resultLabel.SetText("连接失败：" + err.Error())
				} else {
					resultLabel.SetText("连接成功，模型可用")
				}
			})
		}()
	})

	saveBtn := widget.NewButtonWithIcon("保存设置", theme.DocumentSaveIcon(), func() {
		u.saveSettingsForm(provider.ID, nameEntry, baseEntry, modelEntry, keyEntry, protoSel, tempEntry,
			platformSel, speedEntry, gapEntry, retryEntry, stopSel, autoRetrySel, retryBudgetEntry, chapTimeoutEntry, nightSel)
		u.setStatus("设置已保存")
		dialog.ShowInformation("已保存", "设置已保存到本地", u.w)
	})

	form := container.NewVBox(
		widget.NewLabelWithStyle("AI 服务商", fyne.TextAlignLeading, fyne.TextStyle{Bold: true}),
		container.NewGridWithColumns(2,
			widget.NewLabel("名称"), nameEntry,
			widget.NewLabel("接口地址"), baseEntry,
			widget.NewLabel("模型"), modelEntry,
			widget.NewLabel("API Key"), keyEntry,
			widget.NewLabel("协议"), protoSel,
			widget.NewLabel("温度"), tempEntry,
		),
		container.NewHBox(testBtn, saveBtn),
		resultLabel,
		widget.NewSeparator(),

		widget.NewLabelWithStyle("发布", fyne.TextAlignLeading, fyne.TextStyle{Bold: true}),
		container.NewGridWithColumns(2,
			widget.NewLabel("发布平台"), platformSel,
			widget.NewLabel("打字速度倍率"), speedEntry,
			widget.NewLabel("章节间隔(ms)"), gapEntry,
			widget.NewLabel("失败重试次数"), retryEntry,
			widget.NewLabel("出错后"), stopSel,
			widget.NewLabel("失败自动补传"), autoRetrySel,
			widget.NewLabel("补传上限(分钟)"), retryBudgetEntry,
			widget.NewLabel("单章超时(分钟)"), chapTimeoutEntry,
			widget.NewLabel("夜间"), nightSel,
		),
		widget.NewSeparator(),
		widget.NewLabelWithStyle("数据", fyne.TextAlignLeading, fyne.TextStyle{Bold: true}),
		widget.NewLabel("数据目录："+u.rt.DataDir),
		widget.NewLabel("平台：番茄小说 / 七猫中文网（已移除沙盒）"),
	)

	return container.NewVScroll(form)
}

func (u *UI) saveSettingsForm(providerID string, nameE, baseE, modelE, keyE *widget.Entry,
	protoSel *widget.Select, tempE *widget.Entry, platSel *widget.Select,
	speedE, gapE, retryE *widget.Entry, stopSel, autoRetrySel *widget.Select,
	retryBudgetE, chapTimeoutE *widget.Entry, nightSel *widget.Select) {

	temp, _ := strconv.ParseFloat(tempE.Text, 64)
	if temp <= 0 {
		temp = 1.1
	}
	speed, _ := strconv.ParseFloat(speedE.Text, 64)
	gap, _ := strconv.Atoi(gapE.Text)
	retry, _ := strconv.Atoi(retryE.Text)
	budget, _ := strconv.Atoi(retryBudgetE.Text)
	chTimeout, _ := strconv.Atoi(chapTimeoutE.Text)

	platform := "fanqie"
	if platSel.Selected == "七猫中文网" {
		platform = "qimao"
	}

	_ = u.rt.Settings.Update(func(s *store.Settings) {
		if len(s.Providers) == 0 {
			s.Providers = []store.Provider{{ID: providerID}}
		}
		p := &s.Providers[0]
		p.ID = providerID
		p.Name = strings.TrimSpace(nameE.Text)
		p.BaseURL = strings.TrimSpace(baseE.Text)
		p.Model = strings.TrimSpace(modelE.Text)
		p.APIKey = strings.TrimSpace(keyE.Text)
		p.Protocol = protoSel.Selected
		p.Temperature = temp

		s.Publish.Platform = platform
		if speed > 0 {
			s.Typing.Speed = speed
		}
		if gap > 0 {
			s.Publish.ChapterGapMs = gap
		}
		s.Publish.Retry = retry
		s.Publish.StopOnError = stopSel.Selected == "遇错停止"
		s.Publish.AutoRetryFailed = autoRetrySel.Selected == "开启"
		if budget > 0 {
			s.Publish.RetryBudgetMin = budget
		}
		if chTimeout > 0 {
			s.Publish.ChapterTimeoutMin = chTimeout
		}
		s.Publish.ForceNight = nightSel.Selected == "允许夜间发布"
	})
	u.setStatus(u.statusLine())
}
