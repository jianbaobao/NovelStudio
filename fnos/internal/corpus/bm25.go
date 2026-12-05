package corpus

import (
	"math"
	"sort"
	"strings"
	"unicode"
)

// Doc 是一个训练素材分片。
type Doc struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Text     string   `json:"text"`
	Tags     []string `json:"tags,omitempty"`
}

// Index 是内存倒排索引（BM25）。
type Index struct {
	docs   []Doc
	tf     []map[string]int
	df     map[string]int
	length []int
	avgLen float64
}

// tokenize 同时保留中文双字与英文单词，避免中文整段无法命中。
func tokenize(s string) []string {
	s = strings.ToLower(s)
	var out []string
	var buf []rune
	flush := func() {
		if len(buf) == 0 {
			return
		}
		// 单字 + 双字都入索引：单字保证召回，双字保证精度。
		// 只用双字时，像「推门的声音」这种查询会因为「推开那扇门」没有连续双字而漏检。
		for _, ch := range buf {
			out = append(out, string(ch))
		}
		for i := 0; i+1 < len(buf); i++ {
			out = append(out, string(buf[i:i+2]))
		}
		buf = buf[:0]
	}
	for _, ch := range s {
		if unicode.Is(unicode.Han, ch) {
			buf = append(buf, ch)
			continue
		}
		flush()
		if unicode.IsLetter(ch) || unicode.IsDigit(ch) {
			out = append(out, string(ch))
		}
	}
	flush()
	return out
}

// Build 用一批文档建索引。
func Build(docs []Doc) *Index {
	idx := &Index{docs: docs, df: map[string]int{}}
	idx.tf = make([]map[string]int, len(docs))
	idx.length = make([]int, len(docs))
	total := 0
	for i, d := range docs {
		toks := tokenize(d.Text)
		m := map[string]int{}
		for _, t := range toks {
			m[t]++
		}
		idx.tf[i] = m
		idx.length[i] = len(toks)
		total += len(toks)
		for t := range m {
			idx.df[t]++
		}
	}
	if len(docs) > 0 {
		idx.avgLen = float64(total) / float64(len(docs))
	}
	return idx
}

// Len 返回文档数量。
func (i *Index) Len() int { return len(i.docs) }

// Search 返回与查询最相关的前 k 条。
func (i *Index) Search(query string, k int) []Doc {
	if i == nil || len(i.docs) == 0 {
		return nil
	}
	if k <= 0 {
		k = 4
	}
	q := tokenize(query)
	if len(q) == 0 {
		return nil
	}
	const (
		k1 = 1.5
		b  = 0.75
	)
	n := float64(len(i.docs))
	type scored struct {
		idx int
		sc  float64
	}
	var all []scored
	for di := range i.docs {
		var score float64
		dl := float64(i.length[di])
		for _, term := range q {
			f, ok := i.tf[di][term]
			if !ok {
				continue
			}
			df := float64(i.df[term])
			idf := math.Log(1 + (n-df+0.5)/(df+0.5))
			tf := float64(f)
			denom := tf + k1*(1-b+b*dl/math.Max(1, i.avgLen))
			score += idf * (tf * (k1 + 1)) / denom
		}
		if score > 0 {
			all = append(all, scored{di, score})
		}
	}
	sort.Slice(all, func(a, b2 int) bool { return all[a].sc > all[b2].sc })
	if len(all) > k {
		all = all[:k]
	}
	out := make([]Doc, 0, len(all))
	for _, s := range all {
		out = append(out, i.docs[s.idx])
	}
	return out
}
