package main

import (
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"

	"github.com/jianbaobao/novelstudio-fnos/internal/data"
	"github.com/jianbaobao/novelstudio-fnos/internal/web"
)

// fnOS 会把数据目录通过环境变量传进来：TRIM_PKGVAR 是运行时数据目录。
// 本地/Docker 运行时用 MOYIN_HOME 或默认 ~/.config/Moyin。
func dataDir() string {
	for _, k := range []string{"MOYIN_HOME", "TRIM_PKGVAR", "DATA_DIR"} {
		if v := os.Getenv(k); v != "" {
			return v
		}
	}
	base, err := os.UserConfigDir()
	if err != nil || base == "" {
		base = "."
	}
	return base + "/Moyin"
}

func main() {
	dir := dataDir()
	rt, err := data.New(dir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "初始化失败：%v", err)
		os.Exit(1)
	}
	defer rt.Close()

	srv := web.New(rt)

	go func() {
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
		<-sig
		log.Println("收到退出信号，正在关闭")
		rt.Close()
		os.Exit(0)
	}()

	log.Printf("墨引 fnOS 服务启动，版本 %s，数据目录 %s", data.Version, dir)
	if err := srv.Listen(); err != nil {
		fmt.Fprintf(os.Stderr, "服务启动失败：%v", err)
		os.Exit(1)
	}
}