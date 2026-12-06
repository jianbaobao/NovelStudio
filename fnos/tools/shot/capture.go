package main

import (
	"context"

	"github.com/chromedp/cdproto/page"
)

// pageCapture 直接调 CDP 截图，不受 load 事件阻塞。
func pageCapture(ctx context.Context) ([]byte, error) {
	return page.CaptureScreenshot().WithFormat(page.CaptureScreenshotFormatPng).Do(ctx)
}