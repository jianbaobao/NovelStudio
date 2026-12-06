package web

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/jianbaobao/novelstudio-fnos/internal/ai"
	"github.com/jianbaobao/novelstudio-fnos/internal/data"
	"github.com/jianbaobao/novelstudio-fnos/internal/publish"
	"github.com/jianbaobao/novelstudio-fnos/internal/site"
	"github.com/jianbaobao/novelstudio-fnos/internal/store"
	"github.com/jianbaobao/novelstudio-fnos/internal/text"
)

// Server 是飞牛 fnOS 上的 Web 服务。
type Server struct {
	rt *data.Runtime

	mu      sync.Mutex
	logs    []string
	clients map[chan string]struct{}

	busy     bool
	busyWhat string
	cancel   context.CancelFunc
	stopped  bool
}

// New 创建服务。
func New(rt *data.Runtime) *Server {
	s := &Server{rt: rt, clients: map[chan string]struct{}{}}
	rt.SetLogger(func(line string) { s.broadcast(line) })
	return s
}

func (s *Server) broadcast(line string) {
	s.mu.Lock()
	s.logs = append(s.logs, line)
	if len(s.logs) > 1000 {
		s.logs = s.logs[len(s.logs)-1000:]
	}
	chans := make([]chan string, 0, len(s.clients))
	for c := range s.clients {
		chans = append(chans, c)
	}
	s.mu.Unlock()
	for _, c := range chans {
		select {
		case c <- line:
		default:
		}
	}
}

func (s *Server) recentLogs() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.logs...)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"ok": false, "error": msg})
}

// Handler 返回带网关前缀适配的路由。
func (s *Server) Handler(prefix string) http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("/api/state", s.handleState)
	mux.HandleFunc("/api/projects", s.handleProjects)
	mux.HandleFunc("/api/project", s.handleProject)
	mux.HandleFunc("/api/chapter", s.handleChapter)
	mux.HandleFunc("/api/plan", s.handlePlan)
	mux.HandleFunc("/api/write", s.handleWrite)
	mux.HandleFunc("/api/publish", s.handlePublish)
	mux.HandleFunc("/api/cancel", s.handleCancel)
	mux.HandleFunc("/api/settings", s.handleSettings)
	mux.HandleFunc("/api/settings/test", s.handleTestAI)
	mux.HandleFunc("/api/materials", s.handleMaterials)
	mux.HandleFunc("/api/logs", s.handleLogs)
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"ok": true, "version": data.Version})
	})
	mux.Handle("/", http.HandlerFunc(s.serveStatic))

	if prefix != "" && prefix != "/" {
		outer := http.NewServeMux()
		outer.Handle(prefix+"/", http.StripPrefix(prefix, mux))
		outer.Handle(prefix, http.StripPrefix(prefix, mux))
		outer.Handle("/", mux)
		return outer
	}
	return mux
}

func (s *Server) handleState(w http.ResponseWriter, r *http.Request) {
	cfg := s.rt.Settings.Get()
	projects := []map[string]any{}
	for _, p := range s.rt.Projects.All() {
		published := 0
		pending := 0
		failed := 0
		for _, c := range p.Chapters {
			switch c.Status {
			case "published":
				published++
			case "failed":
				failed++
			}
			if c.Content != "" && c.Status != "published" {
				pending++
			}
		}
		projects = append(projects, map[string]any{
			"id": p.ID, "name": p.Name, "title": p.Meta.Title,
			"genre": p.Meta.Genre, "chapters": len(p.Chapters),
			"outline": len(p.Outline), "words": p.Meta.Synopsis != "",
			"published": published, "pending": pending, "failed": failed,
			"platform": p.Run.Platform,
		})
	}
	s.mu.Lock()
	busy, busyWhat := s.busy, s.busyWhat
	s.mu.Unlock()
	writeJSON(w, 200, map[string]any{
		"ok": true,
		"version": data.Version,
		"provider": s.rt.ProviderSummary(),
		"platform": cfg.Publish.Platform,
		"typingSpeed": cfg.Typing.Speed,
		"chaptersPerRun": cfg.Writing.ChaptersPerRun,
		"targetWords": cfg.Writing.TargetWordsPerChapter,
		"materials": s.rt.Training.Count(),
		"dataDir": s.rt.DataDir,
		"busy": busy,
		"busyWhat": busyWhat,
		"projects": projects,
	})
}

func (s *Server) handleProjects(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		list := []any{}
		for _, p := range s.rt.Projects.All() {
			list = append(list, p)
		}
		writeJSON(w, 200, map[string]any{"ok": true, "projects": list})
	case http.MethodPost:
		var body struct {
			Name      string `json:"name"`
			Direction string `json:"direction"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			fail(w, 400, "请求格式错误")
			return
		}
		if strings.TrimSpace(body.Name) == "" {
			fail(w, 400, "作品名称不能为空")
			return
		}
		p := s.rt.Projects.Create(strings.TrimSpace(body.Name), strings.TrimSpace(body.Direction))
		writeJSON(w, 200, map[string]any{"ok": true, "project": p})
	default:
		fail(w, 405, "不支持的方法")
	}
}

func (s *Server) handleProject(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	p := s.rt.Projects.Get(id)
	if p == nil {
		fail(w, 404, "作品不存在")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "project": p})
}

func (s *Server) handleChapter(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		fail(w, 405, "不支持的方法")
		return
	}
	var body struct {
		ProjectID string `json:"projectId"`
		Index     int    `json:"index"`
		Title     string `json:"title"`
		Content   string `json:"content"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		fail(w, 400, "请求格式错误")
		return
	}
	content := text.SanitizeContent(body.Content)
	err := s.rt.Projects.UpsertChapter(body.ProjectID, store.Chapter{
		Index: body.Index, Title: body.Title, Content: content, Words: text.CountWords(content),
	})
	if err != nil {
		fail(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "words": text.CountWords(content)})
}

func (s *Server) handlePlan(w http.ResponseWriter, r *http.Request) {
	var body struct { ProjectID string `json:"projectId"` }
	_ = json.NewDecoder(r.Body).Decode(&body)
	p := s.rt.Projects.Get(body.ProjectID)
	if p == nil {
		fail(w, 404, "作品不存在")
		return
	}
	if !s.begin("生成设定与大纲") {
		fail(w, 409, "已有任务在进行中")
		return
	}
	go func() {
		defer s.end()
		cfg := s.rt.Settings.Get()
		platform := platformName(cfg.Publish.Platform)
		s.broadcast("开始生成设定与大纲（" + platform + "）")
		client := s.rt.AIClient()
		raw, _, err := client.Chat("你是资深网文主编，只输出严格 JSON。",
			ai.PlanPrompt(p.Direction, platform, 12), nil)
		if err != nil {
			s.broadcast("生成失败：" + err.Error())
			return
		}
		book, err := ai.ParsePlan(raw)
		if err != nil {
			s.broadcast("解析大纲失败：" + err.Error())
			return
		}
		if err := s.rt.Projects.Update(p.ID, func(pp *store.Project) { book.Apply(pp) }); err != nil {
			s.broadcast("保存失败：" + err.Error())
			return
		}
		s.broadcast(fmt.Sprintf("设定完成：《%s》，%d 章大纲", book.Title, len(book.Outline)))
	}()
	writeJSON(w, 202, map[string]any{"ok": true, "accepted": true})
}

func (s *Server) handleWrite(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ProjectID string `json:"projectId"`
		Count     int    `json:"count"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	p := s.rt.Projects.Get(body.ProjectID)
	if p == nil {
		fail(w, 404, "作品不存在")
		return
	}
	if len(p.Outline) == 0 {
		fail(w, 400, "还没有大纲，请先生成设定与大纲")
		return
	}
	if !s.begin("写章节") {
		fail(w, 409, "已有任务在进行中")
		return
	}
	count := body.Count
	if count <= 0 {
		count = s.rt.Settings.Get().Writing.ChaptersPerRun
	}
	go func() {
		defer s.end()
		s.writeChapters(p.ID, count)
	}()
	writeJSON(w, 202, map[string]any{"ok": true, "accepted": true, "count": count})
}

func (s *Server) writeChapters(projectID string, count int) {
	cfg := s.rt.Settings.Get()
	platform := platformName(cfg.Publish.Platform)
	client := s.rt.AIClient()
	for i := 0; i < count; i++ {
		if s.canceled() {
			s.broadcast("已取消")
			return
		}
		cur := s.rt.Projects.Get(projectID)
		if cur == nil {
			return
		}
		idx := s.rt.Projects.NextIndex(projectID)
		spec, ok := ai.FindOutline(cur.Outline, idx)
		if !ok {
			s.broadcast(fmt.Sprintf("缺少第 %d 章大纲，正在补生成", idx))
			raw, _, err := client.Chat("你是资深网文主编，只输出严格 JSON。",
				ai.PlanPrompt(cur.Direction, platform, idx+4), nil)
			if err != nil {
				s.broadcast("补大纲失败：" + err.Error())
				return
			}
			if book, e2 := ai.ParsePlan(raw); e2 == nil {
				_ = s.rt.Projects.Update(projectID, func(pp *store.Project) { book.MergeOutline(pp) })
				cur = s.rt.Projects.Get(projectID)
				spec, ok = ai.FindOutline(cur.Outline, idx)
			}
			if !ok {
				s.broadcast("仍然缺少大纲，停止")
				return
			}
		}
		s.broadcast(fmt.Sprintf("正在写第 %d 章：%s", idx, spec.Title))
		ctx := ai.ChapterCtx{
			Title: cur.Meta.Title, Genre: cur.Meta.Genre, Tone: cur.Meta.Tone,
			Protagonist: cur.Meta.Protagonist.Name + "（" + cur.Meta.Protagonist.Identity + "，" + cur.Meta.Protagonist.Personality + "）",
			GoldenFinger: cur.Meta.GoldenFinger, Worldview: cur.Meta.Worldview,
		}
		var refs []string
		if cfg.Writing.UseTrainingRefs {
			refs = s.rt.Training.References(cur.Meta.Genre+" "+spec.Goal, cfg.Writing.RefsCount)
		}
		prevTail := ""
		if last := ai.LastChapter(cur.Chapters); last != nil {
			prevTail = tailRunes(last.Content, 420)
		}
		prompt := ai.ChapterPrompt(ctx, spec, cfg.Writing.TargetWordsPerChapter, refs, prevTail, platform)
		body, _, err := client.Chat("你是中文网络小说作者，文笔干净、有画面感，严格按要求输出正文。", prompt, nil)
		if err != nil {
			s.broadcast(fmt.Sprintf("第 %d 章写失败：%s", idx, err.Error()))
			_ = s.rt.Projects.UpsertChapter(projectID, store.Chapter{Index: idx, Status: "failed", Error: err.Error()})
			return
		}
		content := text.SanitizeContent(body)
		if cfg.Publish.Platform == "qimao" {
			content = text.SanitizeContent(text.PolishText(content))
			if chk := text.StyleCheck(content); !chk.OK {
				var parts []string
				for _, is := range chk.Issues {
					parts = append(parts, fmt.Sprintf("%s×%d", is.Label, is.Count))
				}
				s.broadcast(fmt.Sprintf("第 %d 章文笔体检：%s", idx, strings.Join(parts, "、")))
			} else {
				s.broadcast(fmt.Sprintf("第 %d 章文笔体检通过", idx))
			}
		}
		w := text.CountWords(content)
		_ = s.rt.Projects.UpsertChapter(projectID, store.Chapter{
			Index: idx, Title: spec.Title, Content: content, Words: w,
			Status: "written", Summary: truncateRunes(content, 90),
		})
		s.broadcast(fmt.Sprintf("第 %d 章完成：%d 字", idx, w))
	}
	s.broadcast("写作完成")
}

func (s *Server) handlePublish(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ProjectID  string `json:"projectId"`
		OnlyFailed bool   `json:"onlyFailed"`
		OnlyIndex  int    `json:"onlyIndex"`
		MaxChapters int   `json:"maxChapters"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	p := s.rt.Projects.Get(body.ProjectID)
	if p == nil {
		fail(w, 404, "作品不存在")
		return
	}
	cfg := s.rt.Settings.Get()
	platform := site.Fanqie
	if cfg.Publish.Platform == "qimao" {
		platform = site.Qimao
	}
	if skip, reason := site.ShouldSkipForNight(platform, cfg.Publish.ForceNight, time.Now()); skip {
		fail(w, 400, reason)
		return
	}
	if !s.begin("上传到平台") {
		fail(w, 409, "已有任务在进行中")
		return
	}
	go func() {
		defer s.end()
		ctx, cancel := context.WithCancel(context.Background())
		s.setCancel(cancel)
		defer cancel()
		s.broadcast("正在启动浏览器…")
		if _, err := s.rt.EnsureDriver(ctx, platform, true); err != nil {
			s.broadcast("浏览器启动失败：" + err.Error())
			return
		}
		results, err := s.rt.Runner.Run(ctx, p.ID, publish.RunOptions{
			OnlyFailed: body.OnlyFailed, OnlyIndex: body.OnlyIndex, MaxChapters: body.MaxChapters,
		})
		if err != nil {
			s.broadcast("发布失败：" + err.Error())
			return
		}
		okN := 0
		for _, rr := range results {
			if rr.OK {
				okN++
			}
		}
		s.broadcast(fmt.Sprintf("发布结束：成功 %d / %d 章", okN, len(results)))
	}()
	writeJSON(w, 202, map[string]any{"ok": true, "accepted": true})
}

func (s *Server) handleCancel(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	cancel := s.cancel
	s.stopped = true
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (s *Server) begin(what string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.busy {
		return false
	}
	s.busy = true
	s.busyWhat = what
	s.stopped = false
	return true
}

func (s *Server) end() {
	s.mu.Lock()
	s.busy = false
	s.busyWhat = ""
	s.cancel = nil
	s.mu.Unlock()
}

func (s *Server) setCancel(c context.CancelFunc) {
	s.mu.Lock()
	s.cancel = c
	s.mu.Unlock()
}

func (s *Server) canceled() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.stopped
}

func (s *Server) handleSettings(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		cur := s.rt.Settings.Get()
		p := cur.Providers
		if len(p) > 0 {
			p[0].APIKey = maskKey(p[0].APIKey)
		}
		writeJSON(w, 200, map[string]any{"ok": true, "settings": cur, "providerMasked": p})
	case http.MethodPost:
		var body struct {
			Provider struct {
				Name        string  `json:"name"`
				BaseURL     string  `json:"baseUrl"`
				Model       string  `json:"model"`
				APIKey      string  `json:"apiKey"`
				Protocol    string  `json:"protocol"`
				Temperature float64 `json:"temperature"`
			} `json:"provider"`
			Platform          string  `json:"platform"`
			TypingSpeed       float64 `json:"typingSpeed"`
			ChaptersPerRun    int     `json:"chaptersPerRun"`
			TargetWords       int     `json:"targetWords"`
			AutoRetry         bool    `json:"autoRetry"`
			StopOnError       bool    `json:"stopOnError"`
			ChapterTimeoutMin int     `json:"chapterTimeoutMin"`
			RetryBudgetMin    int     `json:"retryBudgetMin"`
			ForceNight        bool    `json:"forceNight"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			fail(w, 400, "请求格式错误")
			return
		}
		err := s.rt.Settings.Update(func(st *store.Settings) {
			if len(st.Providers) == 0 {
				st.Providers = []store.Provider{{ID: "deepseek"}}
			}
			p := &st.Providers[0]
			if strings.TrimSpace(body.Provider.Name) != "" {
				p.Name = strings.TrimSpace(body.Provider.Name)
			}
			if strings.TrimSpace(body.Provider.BaseURL) != "" {
				p.BaseURL = strings.TrimSpace(body.Provider.BaseURL)
			}
			if strings.TrimSpace(body.Provider.Model) != "" {
				p.Model = strings.TrimSpace(body.Provider.Model)
			}
			// 只在前端真的填了新 Key 时覆盖，避免把掩码写回
			if k := strings.TrimSpace(body.Provider.APIKey); k != "" && !strings.Contains(k, "****") {
				p.APIKey = k
			}
			if body.Provider.Protocol != "" {
				p.Protocol = body.Provider.Protocol
			}
			if body.Provider.Temperature > 0 {
				p.Temperature = body.Provider.Temperature
			}
			if body.Platform == "qimao" || body.Platform == "fanqie" {
				st.Publish.Platform = body.Platform
			}
			if body.TypingSpeed > 0 {
				st.Typing.Speed = body.TypingSpeed
			}
			if body.ChaptersPerRun > 0 {
				st.Writing.ChaptersPerRun = body.ChaptersPerRun
			}
			if body.TargetWords > 0 {
				st.Writing.TargetWordsPerChapter = body.TargetWords
			}
			st.Publish.AutoRetryFailed = body.AutoRetry
			st.Publish.StopOnError = body.StopOnError
			if body.ChapterTimeoutMin > 0 {
				st.Publish.ChapterTimeoutMin = body.ChapterTimeoutMin
			}
			if body.RetryBudgetMin > 0 {
				st.Publish.RetryBudgetMin = body.RetryBudgetMin
			}
			st.Publish.ForceNight = body.ForceNight
		})
		if err != nil {
			fail(w, 500, err.Error())
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true})
	default:
		fail(w, 405, "不支持的方法")
	}
}

func (s *Server) handleTestAI(w http.ResponseWriter, r *http.Request) {
	go func() {
		client := s.rt.AIClient()
		s.broadcast("正在测试 AI 连接…")
		if err := client.TestConnection(); err != nil {
			s.broadcast("AI 连接失败：" + err.Error())
			return
		}
		s.broadcast("AI 连接成功，模型可用")
	}()
	writeJSON(w, 202, map[string]any{"ok": true, "accepted": true})
}

func (s *Server) handleMaterials(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		q := r.URL.Query().Get("q")
		if strings.TrimSpace(q) == "" {
			writeJSON(w, 200, map[string]any{"ok": true, "count": s.rt.Training.Count()})
			return
		}
		refs := s.rt.Training.References(q, 5)
		writeJSON(w, 200, map[string]any{"ok": true, "count": s.rt.Training.Count(), "results": refs})
	case http.MethodPost:
		var body struct {
			Name string `json:"name"`
			Text string `json:"text"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			fail(w, 400, "请求格式错误")
			return
		}
		if strings.TrimSpace(body.Text) == "" {
			fail(w, 400, "素材正文不能为空")
			return
		}
		name := strings.TrimSpace(body.Name)
		if name == "" {
			name = "未命名素材"
		}
		n := s.rt.Training.Add(name, body.Text, nil)
		if err := s.rt.Training.Save(); err != nil {
			fail(w, 500, "保存失败："+err.Error())
			return
		}
		s.broadcast(fmt.Sprintf("已导入素材《%s》，切分 %d 个片段", name, n))
		writeJSON(w, 200, map[string]any{"ok": true, "chunks": n, "count": s.rt.Training.Count()})
	default:
		fail(w, 405, "不支持的方法")
	}
}

func (s *Server) handleLogs(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		fail(w, 500, "不支持流式输出")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	ch := make(chan string, 64)
	s.mu.Lock()
	s.clients[ch] = struct{}{}
	backlog := append([]string(nil), s.logs...)
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.clients, ch)
		s.mu.Unlock()
		close(ch)
	}()

	for _, l := range backlog {
		fmt.Fprintf(w, "data: %s\n\n", strings.ReplaceAll(l, "\n", " "))
	}
	flusher.Flush()

	ping := time.NewTicker(20 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case l, okc := <-ch:
			if !okc {
				return
			}
			fmt.Fprintf(w, "data: %s\n\n", strings.ReplaceAll(l, "\n", " "))
			flusher.Flush()
		case <-ping.C:
			fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}

func (s *Server) serveStatic(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/")
	if path == "" {
		path = "index.html"
	}
	data2, err := assetFS.ReadFile("assets/" + path)
	if err != nil {
		// SPA 兜底：未知路径统一回首页
		data2, err = assetFS.ReadFile("assets/index.html")
		if err != nil {
			http.NotFound(w, r)
			return
		}
	}
	switch {
	case strings.HasSuffix(path, ".css"):
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	case strings.HasSuffix(path, ".js"):
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	case strings.HasSuffix(path, ".png"):
		w.Header().Set("Content-Type", "image/png")
	case strings.HasSuffix(path, ".svg"):
		w.Header().Set("Content-Type", "image/svg+xml")
	default:
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
	}
	w.Header().Set("Cache-Control", "no-cache")
	_, _ = w.Write(data2)
}

func platformName(p string) string {
	if p == "qimao" {
		return "七猫中文网"
	}
	return "番茄小说"
}

func maskKey(k string) string {
	if len(k) <= 8 {
		if k == "" {
			return ""
		}
		return "****"
	}
	return k[:4] + "****" + k[len(k)-4:]
}

func tailRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[len(r)-n:])
}

func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}

// Listen 依据环境变量启动：优先 Unix Socket（fnOS 统一网关），否则 TCP 端口。
func (s *Server) Listen() error {
	prefix := os.Getenv("GATEWAY_PREFIX")
	if prefix == "" {
		prefix = "/app/Moyin"
	}
	h := s.Handler(prefix)
	if sock := os.Getenv("SOCKET_PATH"); sock != "" {
		_ = os.Remove(sock)
		l, err := netListenUnix(sock)
		if err != nil {
			return err
		}
		_ = os.Chmod(sock, 0o666)
		fmt.Println("listening on unix socket " + sock)
		return http.Serve(l, h)
	}
	port := os.Getenv("PORT")
	if port == "" {
		port = "18080"
	}
	addr := ":" + port
	fmt.Println("listening on " + addr + " prefix=" + prefix)
	return http.ListenAndServe(addr, h)
}

func netListenUnix(sock string) (net.Listener, error) {
	return net.Listen("unix", sock)
}
