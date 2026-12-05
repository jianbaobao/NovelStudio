package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
)

// Provider 是一条可切换的 AI 服务商配置。
type Provider struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	BaseURL    string  `json:"baseUrl"`
	APIKey     string  `json:"apiKey"`
	Model      string  `json:"model"`
	Protocol   string  `json:"protocol"` // openai | anthropic
	Temperature float64 `json:"temperature"`
	MaxTokens  int     `json:"maxTokens"`
}

// Typing 是「真人打字」节奏参数。
type Typing struct {
	BaseDelayMs        int     `json:"baseDelayMs"`
	JitterMs           int     `json:"jitterMs"`
	PunctuationPauseMs int     `json:"punctuationPauseMs"`
	ParagraphPauseMs   int     `json:"paragraphPauseMs"`
	MistakeRate        float64 `json:"mistakeRate"`
	Speed              float64 `json:"speed"`
}

// Publish 是发布相关参数。
type Publish struct {
	Platform          string `json:"platform"` // fanqie | qimao
	ChapterGapMs      int    `json:"chapterGapMs"`
	Retry             int    `json:"retry"`
	StopOnError       bool   `json:"stopOnError"`
	AutoRetryFailed   bool   `json:"autoRetryFailed"`
	RetryBudgetMin    int    `json:"retryBudgetMin"`
	ChapterTimeoutMin int    `json:"chapterTimeoutMin"`
	ForceNight        bool   `json:"forceNight"`
}

// Settings 是全部可持久化设置。
type Settings struct {
	Engine    string     `json:"engine"` // auto | offline | api
	Providers []Provider `json:"providers"`
	Provider  string     `json:"provider"`
	Typing    Typing     `json:"typing"`
	Publish   Publish    `json:"publish"`
	Writing   Writing    `json:"writing"`
	UI        UI         `json:"ui"`
}

// Writing 是写作参数。
type Writing struct {
	ChaptersPerRun       int `json:"chaptersPerRun"`
	TargetWordsPerChapter int `json:"targetWordsPerChapter"`
	UseTrainingRefs      bool `json:"useTrainingRefs"`
	RefsCount            int  `json:"refsCount"`
}

// UI 是界面参数。
type UI struct {
	Theme        string `json:"theme"`
	LastProject  string `json:"lastProject"`
	Background   bool   `json:"background"`
}

// Default 返回出厂设置。
func Default() Settings {
	return Settings{
		Engine: "auto",
		Provider: "deepseek",
		Providers: []Provider{{
			ID: "deepseek", Name: "DeepSeek", BaseURL: "https://api.deepseek.com/v1",
			Model: "deepseek-chat", Protocol: "openai", Temperature: 1.1, MaxTokens: 8000,
		}},
		Typing: Typing{BaseDelayMs: 46, JitterMs: 34, PunctuationPauseMs: 210,
			ParagraphPauseMs: 620, MistakeRate: 0.012, Speed: 1.8},
		Publish: Publish{Platform: "fanqie", ChapterGapMs: 2600, Retry: 2,
			StopOnError: false, AutoRetryFailed: true, RetryBudgetMin: 5, ChapterTimeoutMin: 9},
		Writing: Writing{ChaptersPerRun: 3, TargetWordsPerChapter: 2600,
			UseTrainingRefs: true, RefsCount: 4},
		UI: UI{Theme: "dark", Background: true},
	}
}

// Store 负责把设置读写到磁盘。
type Store struct {
	mu   sync.RWMutex
	path string
	s    Settings
}

// OpenSettings 打开（或初始化）设置文件。
func OpenSettings(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	st := &Store{path: filepath.Join(dir, "settings.json"), s: Default()}
	raw, err := os.ReadFile(st.path)
	if err == nil {
		// 用默认值打底，再用文件内容覆盖，保证新字段有默认值
		var loaded Settings
		if json.Unmarshal(raw, &loaded) == nil {
			st.s = mergeDefault(loaded)
		}
	}
	return st, nil
}

func mergeDefault(in Settings) Settings {
	d := Default()
	if in.Engine != "" {
		d.Engine = in.Engine
	}
	if in.Provider != "" {
		d.Provider = in.Provider
	}
	if len(in.Providers) > 0 {
		d.Providers = in.Providers
	}
	if in.Typing.Speed > 0 {
		d.Typing = in.Typing
	}
	if in.Publish.Platform != "" {
		d.Publish = in.Publish
	}
	if in.Writing.TargetWordsPerChapter > 0 {
		d.Writing = in.Writing
	}
	if in.UI.Theme != "" {
		d.UI = in.UI
	}
	return d
}

// Get 返回设置副本。
func (s *Store) Get() Settings {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.s
}

// Update 修改并落盘。
func (s *Store) Update(fn func(*Settings)) error {
	s.mu.Lock()
	fn(&s.s)
	snapshot := s.s
	s.mu.Unlock()
	return s.persist(snapshot)
}

func (s *Store) persist(v Settings) error {
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

// ActiveProvider 返回当前选中的服务商。
func (s *Store) ActiveProvider() Provider {
	cur := s.Get()
	for _, p := range cur.Providers {
		if p.ID == cur.Provider {
			return p
		}
	}
	if len(cur.Providers) > 0 {
		return cur.Providers[0]
	}
	return Provider{}
}
