package store

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

// Chapter 是一章正文。
type Chapter struct {
	Index      int    `json:"index"`
	Title      string `json:"title"`
	Content    string `json:"content"`
	Summary    string `json:"summary"`
	Words      int    `json:"words"`
	Status     string `json:"status"` // draft|written|published|failed
	Error      string `json:"error,omitempty"`
	VerifyWords int   `json:"verifyWords,omitempty"`
	UpdatedAt  int64  `json:"updatedAt"`
}

// OutlineItem 是大纲里的一章。
type OutlineItem struct {
	Index    int    `json:"index"`
	Title    string `json:"title"`
	Goal     string `json:"goal"`
	Conflict string `json:"conflict"`
	Twist    string `json:"twist"`
	Hook     string `json:"hook"`
	Status   string `json:"status"`
}

// Protagonist 是主角设定。
type Protagonist struct {
	Name        string `json:"name"`
	Identity    string `json:"identity"`
	Personality string `json:"personality"`
	Goal        string `json:"goal"`
}

// Meta 是作品元信息。
type Meta struct {
	Title       string      `json:"title"`
	Genre       string      `json:"genre"`
	Tags        []string    `json:"tags"`
	Synopsis    string      `json:"synopsis"`
	Protagonist Protagonist `json:"protagonist"`
	GoldenFinger string     `json:"goldenFinger"`
	Worldview   string      `json:"worldview"`
	Tone        string      `json:"tone"`
	PlatformCreated bool    `json:"platformCreated"`
}

// Run 是这本书的运行参数。
type Run struct {
	Platform             string `json:"platform"`
	ChaptersPerRun       int    `json:"chaptersPerRun"`
	TargetWordsPerChapter int   `json:"targetWordsPerChapter"`
	TypingSpeed          float64 `json:"typingSpeed"`
	PlatformTitle        string `json:"platformTitle"`
	AutoPublish          bool   `json:"autoPublish"`
}

// Project 是一本书。
type Project struct {
	ID        string        `json:"id"`
	Name      string        `json:"name"`
	Direction string        `json:"direction"`
	Meta      Meta          `json:"meta"`
	Run       Run           `json:"run"`
	Outline   []OutlineItem `json:"outline"`
	Chapters  []Chapter     `json:"chapters"`
	CreatedAt int64         `json:"createdAt"`
	UpdatedAt int64         `json:"updatedAt"`
}

// ProjectStore 管理作品目录。
type ProjectStore struct {
	mu   sync.RWMutex
	dir  string
	list map[string]*Project
}

func newID(prefix string) string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return prefix + "_" + hex.EncodeToString(b)
}

// OpenProjects 载入全部作品。
func OpenProjects(dir string) (*ProjectStore, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	ps := &ProjectStore{dir: dir, list: map[string]*Project{}}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		if e.IsDir() || filepath.Ext(e.Name()) != ".json" {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		var p Project
		if json.Unmarshal(raw, &p) == nil && p.ID != "" {
			ps.list[p.ID] = &p
		}
	}
	return ps, nil
}

// Create 新建一本书。
func (ps *ProjectStore) Create(name, direction string) *Project {
	ps.mu.Lock()
	defer ps.mu.Unlock()
	now := time.Now().UnixMilli()
	p := &Project{
		ID: newID("prj"), Name: name, Direction: direction,
		CreatedAt: now, UpdatedAt: now,
		Run: Run{Platform: "fanqie", ChaptersPerRun: 3, TargetWordsPerChapter: 2600,
			TypingSpeed: 1.8, AutoPublish: true},
	}
	ps.list[p.ID] = p
	_ = ps.persist(p)
	return p
}

// Get 取一本书（副本）。
func (ps *ProjectStore) Get(id string) *Project {
	ps.mu.RLock()
	defer ps.mu.RUnlock()
	p, ok := ps.list[id]
	if !ok {
		return nil
	}
	cp := *p
	cp.Chapters = append([]Chapter(nil), p.Chapters...)
	cp.Outline = append([]OutlineItem(nil), p.Outline...)
	return &cp
}

// All 返回按更新时间倒序的列表。
func (ps *ProjectStore) All() []*Project {
	ps.mu.RLock()
	defer ps.mu.RUnlock()
	out := make([]*Project, 0, len(ps.list))
	for _, p := range ps.list {
		cp := *p
		out = append(out, &cp)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UpdatedAt > out[j].UpdatedAt })
	return out
}

// Update 修改一本书。
func (ps *ProjectStore) Update(id string, fn func(*Project)) error {
	ps.mu.Lock()
	defer ps.mu.Unlock()
	p, ok := ps.list[id]
	if !ok {
		return os.ErrNotExist
	}
	fn(p)
	p.UpdatedAt = time.Now().UnixMilli()
	return ps.persist(p)
}

// UpsertChapter 插入或更新一章，保持按 index 升序。
func (ps *ProjectStore) UpsertChapter(id string, ch Chapter) error {
	return ps.Update(id, func(p *Project) {
		ch.UpdatedAt = time.Now().UnixMilli()
		for i := range p.Chapters {
			if p.Chapters[i].Index == ch.Index {
				// 只覆盖非零字段，避免把 status 误清空
				if ch.Title != "" {
					p.Chapters[i].Title = ch.Title
				}
				if ch.Content != "" {
					p.Chapters[i].Content = ch.Content
				}
				if ch.Status != "" {
					p.Chapters[i].Status = ch.Status
				}
				if ch.Summary != "" {
					p.Chapters[i].Summary = ch.Summary
				}
				if ch.Words > 0 {
					p.Chapters[i].Words = ch.Words
				}
				if ch.VerifyWords > 0 {
					p.Chapters[i].VerifyWords = ch.VerifyWords
				}
				p.Chapters[i].Error = ch.Error
				p.Chapters[i].UpdatedAt = ch.UpdatedAt
				sortChapters(p.Chapters)
				return
			}
		}
		if ch.Status == "" {
			ch.Status = "draft"
		}
		p.Chapters = append(p.Chapters, ch)
		sortChapters(p.Chapters)
	})
}

func sortChapters(c []Chapter) {
	sort.Slice(c, func(i, j int) bool { return c[i].Index < c[j].Index })
}

// NextIndex 返回下一章编号。
func (ps *ProjectStore) NextIndex(id string) int {
	p := ps.Get(id)
	if p == nil || len(p.Chapters) == 0 {
		return 1
	}
	max := 0
	for _, c := range p.Chapters {
		if c.Index > max {
			max = c.Index
		}
	}
	return max + 1
}

// PendingChapters 返回待发布的章节（按序号升序）。onlyFailed 时只返回失败的。
func (ps *ProjectStore) PendingChapters(id string, onlyFailed bool) []Chapter {
	p := ps.Get(id)
	if p == nil {
		return nil
	}
	out := make([]Chapter, 0, len(p.Chapters))
	for _, c := range p.Chapters {
		if c.Content == "" || c.Status == "published" {
			continue
		}
		if onlyFailed && c.Status != "failed" {
			continue
		}
		out = append(out, c)
	}
	sortChapters(out)
	return out
}

func (ps *ProjectStore) persist(p *Project) error {
	raw, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		return err
	}
	target := filepath.Join(ps.dir, p.ID+".json")
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, target)
}
