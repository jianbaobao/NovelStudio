package main

import (
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"

	"fyne.io/fyne/v2"
	"fyne.io/fyne/v2/app"
	"fyne.io/fyne/v2/theme"

	"github.com/jianbaobao/novelstudio-fnos/internal/data"
	"github.com/jianbaobao/novelstudio-fnos/internal/ui"
)

func dataDir() string {
	if v := os.Getenv("NOVELSTUDIO_HOME"); v != "" {
		return v
	}
	base, err := os.UserConfigDir()
	if err != nil || base == "" {
		base = "."
	}
	return filepath.Join(base, "NovelStudio")
}

func main() {
	// 某些飞牛/精简系统 LANG=C，Fyne 会报 locale 解析错误，这里给个兜底
	if os.Getenv("LANG") == "" || os.Getenv("LANG") == "C" || os.Getenv("LANG") == "POSIX" {
		_ = os.Setenv("LANG", "zh_CN.UTF-8")
	}
	a := app.NewWithID("com.jianbaobao.novelstudio")
	a.Settings().SetTheme(&ui.DarkTheme{})

	dir := dataDir()
	rt, err := data.New(dir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "初始化失败：%v\n", err)
		os.Exit(1)
	}
	defer rt.Close()

	w := a.NewWindow("墨引 · AI 小说工坊 " + Version + " (" + runtime.GOOS + "/" + runtime.GOARCH + ")")
	w.Resize(fyne.NewSize(1280, 840))
	w.CenterOnScreen()
	ui.Build(rt, w)
	w.ShowAndRun()

	log.Println("bye")
	_ = theme.ColorNameForeground
}
