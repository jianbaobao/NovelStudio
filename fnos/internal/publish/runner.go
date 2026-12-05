package publish

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/jianbaobao/novelstudio-fnos/internal/site"
	"github.com/jianbaobao/novelstudio-fnos/internal/store"
	"github.com/jianbaobao/novelstudio-fnos/internal/text"
)

// Event 是发布过程中的一条事件（供界面实时显示）。
type Event struct {
	Type    string `json:"type"`
	Index   int    `json:"index,omitempty"`
	Title   string `json:"title,omitempty"`
	Text    string `json:"text,omitempty"`
	Percent float64 `json:"percent,omitempty"`
	Typed   int    `json:"typed,omitempty"`
	Total   int    `json:"total,omitempty"`
	OK      bool   `json:"ok,omitempty"`
	At      int64  `json:"at"`
}

func workbenchURL(p site.Platform) string {
	if p == site.Qimao {
		return "https://author.qimao.com"
	}
	return "https://fanqienovel.com/main/writer/"
}

// Runner 负责把章节逐章上传。
type Runner struct {
	projects *store.ProjectStore
	settings *store.Store
	driver   *site.Driver

	mu      sync.Mutex
	running bool
	cancel  context.CancelFunc
	log     []Event
	onEvent func(Event)
}

// NewRunner 创建编排器。
func NewRunner(projects *store.ProjectStore, settings *store.Store, driver *site.Driver) *Runner {
	return &Runner{projects: projects, settings: settings, driver: driver}
}

// SetEventHandler 注册事件回调。
func (r *Runner) SetEventHandler(fn func(Event)) { r.onEvent = fn }

func (r *Runner) emit(e Event) {
	e.At = time.Now().UnixMilli()
	r.mu.Lock()
	r.log = append(r.log, e)
	if len(r.log) > 500 {
		r.log = r.log[len(r.log)-500:]
	}
	fn := r.onEvent
	r.mu.Unlock()
	if fn != nil {
		fn(e)
	}
}

// Logs 返回最近的事件。
func (r *Runner) Logs() []Event {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]Event(nil), r.log...)
}

// IsRunning 是否正在发布。
func (r *Runner) IsRunning() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.running
}

// Cancel 请求中止。
func (r *Runner) Cancel() {
	r.mu.Lock()
	cancel := r.cancel
	r.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// ChapterResult 是单章结果。
type ChapterResult struct {
	Index int    `json:"index"`
	OK    bool   `json:"ok"`
	Mode  string `json:"mode,omitempty"`
	Error string `json:"error,omitempty"`
}

// RunOptions 是一次发布的选项。
type RunOptions struct {
	OnlyIndex  int  // 只发这一章（0 表示不限）
	OnlyFailed bool // 只重发失败的
	MaxChapters int // 最多发几章（0 表示不限）
}

// Run 执行发布，返回每章结果。
func (r *Runner) Run(ctx context.Context, projectID string, opts RunOptions) ([]ChapterResult, error) {
	r.mu.Lock()
	if r.running {
		r.mu.Unlock()
		return nil, fmt.Errorf("已有发布任务在进行中")
	}
	runCtx, cancel := context.WithCancel(ctx)
	r.cancel = cancel
	r.running = true
	r.mu.Unlock()

	defer func() {
		r.mu.Lock()
		r.running = false
		r.cancel = nil
		r.mu.Unlock()
		cancel()
	}()

	proj := r.projects.Get(projectID)
	if proj == nil {
		return nil, fmt.Errorf("作品不存在")
	}
	cfg := r.settings.Get()
	platform := site.Platform(proj.Run.Platform)
	if platform != site.Qimao {
		platform = site.Fanqie
	}

	// 夜间保护（只对真实番茄）
	if skip, reason := site.ShouldSkipForNight(platform, cfg.Publish.ForceNight, time.Now()); skip {
		r.emit(Event{Type: "warn", Text: reason})
		return nil, fmt.Errorf("%s", reason)
	}

	pending := r.projects.PendingChapters(projectID, opts.OnlyFailed)
	if opts.OnlyIndex > 0 {
		filtered := pending[:0]
		for _, c := range pending {
			if c.Index == opts.OnlyIndex {
				filtered = append(filtered, c)
			}
		}
		pending = filtered
	}
	if opts.MaxChapters > 0 && len(pending) > opts.MaxChapters {
		pending = pending[:opts.MaxChapters]
	}
	if len(pending) == 0 {
		return nil, fmt.Errorf("没有待发布的章节")
	}

	r.emit(Event{Type: "phase", Text: fmt.Sprintf("开始发布 %d 章（%s）", len(pending), platform)})

	if d := r.driver; d != nil {
		if err := d.Go(workbenchURL(platform)); err != nil {
			r.emit(Event{Type: "warn", Text: "打开工作台失败：" + err.Error()})
		}
	}

	results := make([]ChapterResult, 0, len(pending))
	for i, ch := range pending {
		select {
		case <-runCtx.Done():
			r.emit(Event{Type: "warn", Text: "已取消"})
			return results, nil
		default:
		}
		r.emit(Event{Type: "chapter:begin", Index: ch.Index, Title: ch.Title, Percent: float64(i) / float64(len(pending)) * 100})

		res := r.publishOne(runCtx, projectID, ch, cfg)
		results = append(results, res)
		r.emit(Event{Type: "chapter:done", Index: ch.Index, Title: ch.Title,
			Percent: float64(i+1) / float64(len(pending)) * 100, OK: res.OK, Text: res.Error})

		if !res.OK && cfg.Publish.StopOnError {
			r.emit(Event{Type: "warn", Text: "按设置停止后续章节"})
			break
		}
		time.Sleep(time.Duration(cfg.Publish.ChapterGapMs) * time.Millisecond)
	}

	// 失败补传
	if cfg.Publish.AutoRetryFailed {
		results = r.retryFailed(runCtx, projectID, results, cfg)
	}

	okCount := 0
	for _, r0 := range results {
		if r0.OK {
			okCount++
		}
	}
	r.emit(Event{Type: "phase", Text: fmt.Sprintf("发布结束：成功 %d / %d 章", okCount, len(results))})
	return results, nil
}

func (r *Runner) publishOne(ctx context.Context, projectID string, ch store.Chapter, cfg store.Settings) ChapterResult {
	timeout := time.Duration(cfg.Publish.ChapterTimeoutMin) * time.Minute
	if timeout <= 0 {
		timeout = 9 * time.Minute
	}
	type outcome struct {
		res ChapterResult
	}
	ch2 := make(chan outcome, 1)
	go func() {
		ch2 <- outcome{res: r.doPublish(ch, cfg)}
	}()
	select {
	case o := <-ch2:
		if o.res.OK {
			_ = r.projects.UpsertChapter(projectID, store.Chapter{
				Index: ch.Index, Status: "published", Error: "",
			})
		} else {
			_ = r.projects.UpsertChapter(projectID, store.Chapter{
				Index: ch.Index, Status: "failed", Error: o.res.Error,
			})
		}
		return o.res
	case <-time.After(timeout):
		msg := fmt.Sprintf("第%d章 超过 %d 分钟没有进展，已跳过", ch.Index, cfg.Publish.ChapterTimeoutMin)
		_ = r.projects.UpsertChapter(projectID, store.Chapter{Index: ch.Index, Status: "failed", Error: msg})
		return ChapterResult{Index: ch.Index, OK: false, Error: msg}
	case <-ctx.Done():
		return ChapterResult{Index: ch.Index, OK: false, Error: "已取消"}
	}
}

func (r *Runner) doPublish(ch store.Chapter, cfg store.Settings) ChapterResult {
	d := r.driver
	if d == nil {
		return ChapterResult{Index: ch.Index, OK: false, Error: "浏览器未启动"}
	}
	if err := d.EnsureEditor(); err != nil {
		return ChapterResult{Index: ch.Index, OK: false, Error: err.Error()}
	}
	if state, err := d.FillSerial(ch.Index); err != nil {
		return ChapterResult{Index: ch.Index, OK: false, Error: "填写章节序号失败：" + err.Error()}
	} else if state == "mismatch" {
		return ChapterResult{Index: ch.Index, OK: false, Error: fmt.Sprintf("章节序号没写进「%d」，为避免顺序错乱已中止", ch.Index)}
	}
	if err := d.FillTitle(ch.Title); err != nil {
		return ChapterResult{Index: ch.Index, OK: false, Error: "填写标题失败：" + err.Error()}
	}
	body := text.SanitizeContent(ch.Content)
	r.emit(Event{Type: "typing", Index: ch.Index, Text: "开始逐字写入", Percent: 50})
	if err := d.FillBody(body, cfg.Typing.Speed); err != nil {
		return ChapterResult{Index: ch.Index, OK: false, Error: "写入正文失败：" + err.Error()}
	}
	// 校验写入字数
	want := text.CountWords(body)
	if got := d.BodyLen(); got > 0 && want > 0 && got < int(float64(want)*0.9) {
		r.emit(Event{Type: "warn", Index: ch.Index, Text: fmt.Sprintf("页面字数 %d 少于本地 %d，可能漏字", got, want)})
	}
	res, err := d.Publish(site.PublishOptions{
		Title: ch.Title, Body: body, Serial: ch.Index,
		ForceNight: cfg.Publish.ForceNight, TypingSpeed: cfg.Typing.Speed,
	})
	if err != nil {
		return ChapterResult{Index: ch.Index, OK: false, Error: err.Error()}
	}
	if res.Skipped {
		return ChapterResult{Index: ch.Index, OK: false, Error: res.Reason}
	}
	if !res.OK {
		return ChapterResult{Index: ch.Index, OK: false, Error: res.Reason}
	}
	return ChapterResult{Index: ch.Index, OK: true, Mode: res.Mode}
}

func (r *Runner) retryFailed(ctx context.Context, projectID string, results []ChapterResult, cfg store.Settings) []ChapterResult {
	var failed []int
	for _, x := range results {
		if !x.OK && !strings.Contains(x.Error, "夜间") {
			failed = append(failed, x.Index)
		}
	}
	if len(failed) == 0 {
		return results
	}
	budget := time.Duration(cfg.Publish.RetryBudgetMin) * time.Minute
	if budget <= 0 {
		budget = 5 * time.Minute
	}
	deadline := time.Now().Add(budget)
	r.emit(Event{Type: "phase", Text: fmt.Sprintf("补传本轮失败的 %d 章", len(failed))})
	for _, idx := range failed {
		if time.Now().After(deadline) {
			r.emit(Event{Type: "warn", Text: "补传超过时间上限，剩余章节下次再传"})
			break
		}
		select {
		case <-ctx.Done():
			return results
		default:
		}
		ch := r.projects.Get(projectID)
		if ch == nil {
			continue
		}
		var target *store.Chapter
		for i := range ch.Chapters {
			if ch.Chapters[i].Index == idx {
				target = &ch.Chapters[i]
				break
			}
		}
		if target == nil {
			continue
		}
		if r.driver != nil {
			_ = r.driver.Go(workbenchURL(site.Platform(ch.Run.Platform)))
		}
		res := r.doPublish(*target, cfg)
		for i := range results {
			if results[i].Index == idx && res.OK {
				results[i].OK = true
				results[i].Mode = res.Mode + "+retry"
				results[i].Error = ""
				_ = r.projects.UpsertChapter(projectID, store.Chapter{Index: idx, Status: "published", Error: ""})
			}
		}
		r.emit(Event{Type: "chapter:done", Index: idx, OK: res.OK, Text: res.Error})
	}
	return results
}
