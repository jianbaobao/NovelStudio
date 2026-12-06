package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/chromedp/chromedp"
)

func main() {
	url := os.Args[1]
	out := os.Args[2]
	w, h := 1440, 1050
	if len(os.Args) > 3 { fmt.Sscanf(os.Args[3], "%dx%d", &w, &h) }

	opts := append(chromedp.DefaultExecAllocatorOptions[:],
		chromedp.Flag("headless", "new"),
		chromedp.NoSandbox,
		chromedp.Flag("disable-gpu", true),
		chromedp.Flag("disable-dev-shm-usage", true),
		chromedp.Flag("hide-scrollbars", true),
		chromedp.WindowSize(w, h),
	)
	if p := os.Getenv("CHROME_BIN"); p != "" {
		opts = append(opts, chromedp.ExecPath(p))
	}
	alloc, cancel := chromedp.NewExecAllocator(context.Background(), opts...)
	defer cancel()
	ctx, cancel2 := chromedp.NewContext(alloc)
	defer cancel2()
	ctx, cancel3 := context.WithTimeout(ctx, 45*time.Second)
	defer cancel3()

	if err := chromedp.Run(ctx, chromedp.Navigate(url)); err != nil {
		fmt.Fprintln(os.Stderr, "navigate:", err)
	}
	time.Sleep(4 * time.Second)

	var data []byte
	if err := chromedp.Run(ctx, chromedp.ActionFunc(func(c context.Context) error {
		buf, e := pageCapture(c)
		if e != nil { return e }
		data = buf
		return nil
	})); err != nil {
		fmt.Fprintln(os.Stderr, "capture:", err)
		os.Exit(1)
	}
	if err := os.WriteFile(out, data, 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "write:", err)
		os.Exit(1)
	}
	fmt.Println("saved", out, len(data), "bytes")
}