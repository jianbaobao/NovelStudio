package corpus

import (
	"strings"
	"testing"
)

func TestChunkCoversText(t *testing.T) {
	text := strings.Repeat("这是一段用于测试分片的长文本。", 100)
	chunks := Chunk(text, 200)
	if len(chunks) < 2 {
		t.Fatalf("expected multiple chunks, got %d", len(chunks))
	}
	for _, c := range chunks {
		if len([]rune(c)) > 200 {
			t.Fatalf("chunk too long: %d", len([]rune(c)))
		}
	}
	// 首尾内容都要覆盖到
	if !strings.Contains(chunks[0], "这是一段") {
		t.Error("first chunk lost head")
	}
	if !strings.Contains(chunks[len(chunks)-1], "长文本。") {
		t.Error("last chunk lost tail")
	}
}

func TestBM25RanksRelevantFirst(t *testing.T) {
	docs := []Doc{
		{ID: "1", Text: "雨夜，陆昭站在楼顶，风把他的外套吹得猎猎作响。"},
		{ID: "2", Text: "办公室里，沈砚翻着一份合同，脸色越来越难看。"},
		{ID: "3", Text: "厨房的汤煮干了，锅底发出焦糊的味道。"},
	}
	idx := Build(docs)
	got := idx.Search("楼顶的风", 1)
	if len(got) != 1 || got[0].ID != "1" {
		t.Fatalf("expected doc1 first, got %+v", got)
	}
}

func TestBM25EmptyQuery(t *testing.T) {
	idx := Build([]Doc{{ID: "1", Text: "abc"}})
	if got := idx.Search("", 3); got != nil {
		t.Fatalf("expected nil, got %+v", got)
	}
}

func TestTrainingAddAndReferences(t *testing.T) {
	dir := t.TempDir()
	db, err := OpenTraining(dir, 120)
	if err != nil {
		t.Fatal(err)
	}
	n := db.Add("素材A", strings.Repeat("他慢慢推开那扇门，门轴发出干涩的响声。", 20), []string{"悬疑"})
	if n < 1 {
		t.Fatalf("chunks = %d", n)
	}
	if db.Count() != n {
		t.Fatalf("count = %d", db.Count())
	}
	refs := db.References("推门的声音", 2)
	if len(refs) == 0 {
		t.Fatal("no references")
	}
	if err := db.Save(); err != nil {
		t.Fatal(err)
	}
	db2, err := OpenTraining(dir, 120)
	if err != nil {
		t.Fatal(err)
	}
	if db2.Count() != n {
		t.Fatalf("reload count = %d, want %d", db2.Count(), n)
	}
}

func TestTokenizeChineseBigrams(t *testing.T) {
	toks := tokenize("雨夜")
	// 单字 + 双字都要有
	joined0 := strings.Join(toks, ",")
	if !strings.Contains(joined0, "雨") || !strings.Contains(joined0, "雨夜") {
		t.Fatalf("got %+v", toks)
	}
	toks2 := tokenize("ab cd")
	joined := strings.Join(toks2, ",")
	if !strings.Contains(joined, "a") || !strings.Contains(joined, "d") {
		t.Fatalf("ascii tokens = %+v", toks2)
	}
}
