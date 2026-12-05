package ui

import (
	"image/color"

	"fyne.io/fyne/v2"
	"fyne.io/fyne/v2/theme"
)

// DarkTheme 是墨引的深色主题。
type DarkTheme struct{}

var _ fyne.Theme = (*DarkTheme)(nil)

// Color 返回主题色板。
func (DarkTheme) Color(name fyne.ThemeColorName, _ fyne.ThemeVariant) color.Color {
	switch name {
	case theme.ColorNameBackground:
		return color.NRGBA{R: 0x0b, G: 0x0d, B: 0x13, A: 0xff}
	case theme.ColorNameForeground:
		return color.NRGBA{R: 0xe6, G: 0xe8, B: 0xee, A: 0xff}
	case theme.ColorNameButton:
		return color.NRGBA{R: 0x1b, G: 0x1f, B: 0x2a, A: 0xff}
	case theme.ColorNamePrimary:
		return color.NRGBA{R: 0x7c, G: 0x5c, B: 0xff, A: 0xff}
	case theme.ColorNameHover:
		return color.NRGBA{R: 0x24, G: 0x2a, B: 0x38, A: 0xff}
	case theme.ColorNameSeparator:
		return color.NRGBA{R: 0x2a, G: 0x2f, B: 0x3a, A: 0xff}
	case theme.ColorNameInputBackground:
		return color.NRGBA{R: 0x16, G: 0x1a, B: 0x24, A: 0xff}
	case theme.ColorNamePlaceHolder:
		return color.NRGBA{R: 0x7a, G: 0x82, B: 0x94, A: 0xff}
	case theme.ColorNameDisabled:
		return color.NRGBA{R: 0x55, G: 0x5b, B: 0x68, A: 0xff}
	case theme.ColorNameSuccess:
		return color.NRGBA{R: 0x4a, G: 0xde, B: 0x80, A: 0xff}
	case theme.ColorNameError:
		return color.NRGBA{R: 0xf8, G: 0x71, B: 0x71, A: 0xff}
	case theme.ColorNameWarning:
		return color.NRGBA{R: 0xfa, G: 0xcc, B: 0x15, A: 0xff}
	}
	return theme.DefaultTheme().Color(name, theme.VariantDark)
}

// Font 使用默认字体。
func (DarkTheme) Font(style fyne.TextStyle) fyne.Resource {
	return theme.DefaultTheme().Font(style)
}

// Icon 使用默认图标。
func (DarkTheme) Icon(name fyne.ThemeIconName) fyne.Resource {
	return theme.DefaultTheme().Icon(name)
}

// Size 使用默认尺寸。
func (DarkTheme) Size(name fyne.ThemeSizeName) float32 {
	if name == theme.SizeNameText {
		return 13
	}
	return theme.DefaultTheme().Size(name)
}
