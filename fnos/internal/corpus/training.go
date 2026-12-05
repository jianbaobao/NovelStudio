package corpus

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// TrainingDB 是把素材分片持久化并建索引的本地训练库。
type TrainingDB struct {
	mu    sync.RWMutex
	dir   string
	chunk int
	docs  []Doc
	idx   *Index
}

// ChunkSize 是分片长度（与 Electron 版一致，约 520 字符）。
const ChunkSize = 520

// OpenTraining 打开训练库。
func OpenTraining(dir string, chunk int) (*TrainingDB, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	if chunk <= 0 {
		chunk = ChunkSize
	}
	t := &TrainingDB{dir: dir, chunk: chunk}
	raw, err := os.ReadFile(filepath.Join(dir, "chunks.json"))
	if err == nil {
		_ = json.Unmarshal(raw, &t.docs)
	}
	t.idx = Build(t.docs)
	return t, nil
}

// Chunk 把长文切成带重叠的分片。
func Chunk(text string, size int) []string {
	if size <= 0 {
		size = ChunkSize
	}
	r := []rune(strings.Join(strings.Fields(text), " "))
	if len(r) <= size {
		if len(r) == 0 {
			return nil
		}
		return []string{string(r)}
	}
	const overlap = 60
	var out []string
	for i := 0; i < len(r); i += size - overlap {
		end := i + size
		if end > len(r) {
			end = len(r)
		}
		out = append(out, string(r[i:end]))
		if end == len(r) {
			break
		}
	}
	return out
}

// Add 导入一份素材，按分片入库。
func (t *TrainingDB) Add(name, text string, tags []string) int {
	t.mu.Lock()
	defer t.mu.Unlock()
	n := 0
	for _, c := range Chunk(text, t.chunk) {
		n++
		t.docs = append(t.docs, Doc{
			ID:   name + "#" + itoa(n),
			Name: name,
			Text: c,
			Tags: tags,
		})
	}
	t.idx = Build(t.docs)
	return n
}

// Rebuild 重建索引（素材变动后调用）。
func (t *TrainingDB) Rebuild() {
	t.mu.RLock()
	docs := append([]Doc(nil), t.docs...)
	t.mu.RUnlock()
	idx := Build(docs)
	t.mu.Lock()
	t.idx = idx
	t.mu.Unlock()
}

// Save 落盘。
func (t *TrainingDB) Save() error {
	t.mu.RLock()
	raw, err := json.MarshalIndent(t.docs, "", "  ")
	t.mu.RUnlock()
	if err != nil {
		return err
	}
	tmp := filepath.Join(t.dir, "chunks.json.tmp")
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(t.dir, "chunks.json"))
}

// Count 返回分片数。
func (t *TrainingDB) Count() int {
	t.mu.RLock()
	defer t.mu.RUnlock()
	return len(t.docs)
}

// References 按查询取风格参考片段。
func (t *TrainingDB) References(query string, k int) []string {
	t.mu.RLock()
	idx := t.idx
	t.mu.RUnlock()
	docs := idx.Search(query, k)
	out := make([]string, 0, len(docs))
	for _, d := range docs {
		out = append(out, d.Text)
	}
	return out
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}
