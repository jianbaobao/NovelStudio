package store

import (
	"os"
	"testing"
)

func TestSettingsDefaults(t *testing.T) {
	dir := t.TempDir()
	s, err := OpenSettings(dir)
	if err != nil {
		t.Fatal(err)
	}
	cur := s.Get()
	if cur.Publish.Platform != "fanqie" {
		t.Errorf("default platform = %q, want fanqie", cur.Publish.Platform)
	}
	if !cur.Publish.AutoRetryFailed {
		t.Error("autoRetryFailed should default true")
	}
	if cur.UI.Theme != "dark" {
		t.Errorf("theme = %q", cur.UI.Theme)
	}
}

func TestSettingsPersistence(t *testing.T) {
	dir := t.TempDir()
	s, _ := OpenSettings(dir)
	if err := s.Update(func(v *Settings) {
		v.Publish.Platform = "qimao"
		v.Typing.Speed = 3.5
	}); err != nil {
		t.Fatal(err)
	}
	// 重新打开，确认落盘
	s2, err := OpenSettings(dir)
	if err != nil {
		t.Fatal(err)
	}
	cur := s2.Get()
	if cur.Publish.Platform != "qimao" || cur.Typing.Speed != 3.5 {
		t.Fatalf("not persisted: %+v", cur.Publish)
	}
	if _, err := os.Stat(dir + "/settings.json"); err != nil {
		t.Fatal("settings.json missing")
	}
}

func TestProjectCRUD(t *testing.T) {
	dir := t.TempDir()
	ps, err := OpenProjects(dir)
	if err != nil {
		t.Fatal(err)
	}
	p := ps.Create("测试书", "一个失业的算法工程师")
	if p.ID == "" {
		t.Fatal("id empty")
	}
	if ps.Get(p.ID) == nil {
		t.Fatal("get failed")
	}
	if err := ps.Update(p.ID, func(q *Project) { q.Meta.Title = "新书名" }); err != nil {
		t.Fatal(err)
	}
	if got := ps.Get(p.ID).Meta.Title; got != "新书名" {
		t.Fatalf("update failed: %q", got)
	}
	if len(ps.All()) != 1 {
		t.Fatalf("all() = %d", len(ps.All()))
	}
}

func TestUpsertChapterKeepsOrder(t *testing.T) {
	dir := t.TempDir()
	ps, _ := OpenProjects(dir)
	p := ps.Create("书", "")
	_ = ps.UpsertChapter(p.ID, Chapter{Index: 3, Title: "c3", Content: "正文3", Status: "written"})
	_ = ps.UpsertChapter(p.ID, Chapter{Index: 1, Title: "c1", Content: "正文1", Status: "written"})
	_ = ps.UpsertChapter(p.ID, Chapter{Index: 2, Title: "c2", Content: "正文2", Status: "written"})
	got := ps.Get(p.ID)
	if len(got.Chapters) != 3 {
		t.Fatalf("chapters = %d", len(got.Chapters))
	}
	for i, c := range got.Chapters {
		if c.Index != i+1 {
			t.Fatalf("order wrong at %d: %+v", i, got.Chapters)
		}
	}
}

func TestPendingChaptersSortAndFilter(t *testing.T) {
	dir := t.TempDir()
	ps, _ := OpenProjects(dir)
	p := ps.Create("书", "")
	_ = ps.UpsertChapter(p.ID, Chapter{Index: 2, Content: "a", Status: "failed"})
	_ = ps.UpsertChapter(p.ID, Chapter{Index: 1, Content: "b", Status: "published"})
	_ = ps.UpsertChapter(p.ID, Chapter{Index: 3, Content: "c", Status: "written"})

	all := ps.PendingChapters(p.ID, false)
	if len(all) != 2 || all[0].Index != 2 || all[1].Index != 3 {
		t.Fatalf("pending = %+v", all)
	}
	failed := ps.PendingChapters(p.ID, true)
	if len(failed) != 1 || failed[0].Index != 2 {
		t.Fatalf("onlyFailed = %+v", failed)
	}
}

func TestNextIndex(t *testing.T) {
	dir := t.TempDir()
	ps, _ := OpenProjects(dir)
	p := ps.Create("书", "")
	if got := ps.NextIndex(p.ID); got != 1 {
		t.Fatalf("empty next = %d", got)
	}
	_ = ps.UpsertChapter(p.ID, Chapter{Index: 7, Content: "x"})
	if got := ps.NextIndex(p.ID); got != 8 {
		t.Fatalf("next = %d", got)
	}
}
