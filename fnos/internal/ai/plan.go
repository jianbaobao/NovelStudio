package ai

import (
	"encoding/json"
	"strings"

	"github.com/jianbaobao/novelstudio-fnos/internal/store"
)

// Book 是从模型解析出来的作品设定。
type Book struct {
	Title        string              `json:"title"`
	Genre        string              `json:"genre"`
	Tags         []string            `json:"tags"`
	Synopsis     string              `json:"synopsis"`
	Protagonist  store.Protagonist   `json:"protagonist"`
	GoldenFinger string              `json:"goldenFinger"`
	Worldview    string              `json:"worldview"`
	Tone         string              `json:"tone"`
	Outline      []store.OutlineItem `json:"outline"`
}

// ParsePlan 从模型输出里抠出 JSON 并解析。
func ParsePlan(raw string) (*Book, error) {
	s := strings.TrimSpace(raw)
	if i := strings.Index(s, "```"); i >= 0 {
		s = s[i+3:]
		if j := strings.Index(s, "```"); j >= 0 {
			s = s[:j]
		}
		s = strings.TrimPrefix(s, "json")
	}
	start := strings.Index(s, "{")
	end := strings.LastIndex(s, "}")
	if start >= 0 && end > start {
		s = s[start : end+1]
	}
	var b Book
	if err := json.Unmarshal([]byte(s), &b); err != nil {
		return nil, err
	}
	if b.Title == "" {
		b.Title = "未命名作品"
	}
	return &b, nil
}

// Apply 把设定写进项目。
func (b *Book) Apply(p *store.Project) {
	p.Meta.Title = b.Title
	p.Meta.Genre = b.Genre
	p.Meta.Tags = b.Tags
	p.Meta.Synopsis = b.Synopsis
	p.Meta.Protagonist = b.Protagonist
	p.Meta.GoldenFinger = b.GoldenFinger
	p.Meta.Worldview = b.Worldview
	p.Meta.Tone = b.Tone
	p.Outline = normalizeOutline(b.Outline)
}

// MergeOutline 只补大纲，不动已有章节。
func (b *Book) MergeOutline(p *store.Project) {
	existing := map[int]bool{}
	for _, o := range p.Outline {
		existing[o.Index] = true
	}
	for _, o := range normalizeOutline(b.Outline) {
		if !existing[o.Index] {
			p.Outline = append(p.Outline, o)
		}
	}
	p.Outline = normalizeOutline(p.Outline)
}

func normalizeOutline(in []store.OutlineItem) []store.OutlineItem {
	out := make([]store.OutlineItem, 0, len(in))
	for i, o := range in {
		if o.Index == 0 {
			o.Index = i + 1
		}
		if o.Status == "" {
			o.Status = "planned"
		}
		out = append(out, o)
	}
	for i := 1; i < len(out); i++ {
		for j := i; j > 0 && out[j].Index < out[j-1].Index; j-- {
			out[j], out[j-1] = out[j-1], out[j]
		}
	}
	return out
}

// FindOutline 找到指定章的大纲。
func FindOutline(list []store.OutlineItem, index int) (store.ChapterSpec, bool) {
	for _, o := range list {
		if o.Index == index {
			return store.ChapterSpec{
				Index: o.Index, Title: o.Title, Goal: o.Goal,
				Conflict: o.Conflict, Twist: o.Twist, Hook: o.Hook,
			}, true
		}
	}
	return store.ChapterSpec{}, false
}

// LastChapter 返回最后一章有正文的章节。
func LastChapter(list []store.Chapter) *store.Chapter {
	var best *store.Chapter
	for i := range list {
		if strings.TrimSpace(list[i].Content) == "" {
			continue
		}
		if best == nil || list[i].Index > best.Index {
			best = &list[i]
		}
	}
	return best
}