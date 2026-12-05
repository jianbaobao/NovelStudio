package site

import (
	"strings"
	"testing"
	"time"
)

func TestDefaultConfig(t *testing.T) {
	fq := DefaultConfig(Fanqie, "/tmp/x")
	if fq.Platform != Fanqie || !strings.Contains(fq.WorkbenchURL, "fanqienovel.com") {
		t.Fatalf("bad fanqie cfg: %+v", fq)
	}
	qm := DefaultConfig(Qimao, "/tmp/x")
	if qm.Platform != Qimao || !strings.Contains(qm.WorkbenchURL, "qimao.com") {
		t.Fatalf("bad qimao cfg: %+v", qm)
	}
}

func TestNightGuardOnlyForFanqie(t *testing.T) {
	night := time.Date(2026, 1, 1, 3, 0, 0, 0, time.Local)
	if skip, _ := ShouldSkipForNight(Fanqie, false, night); !skip {
		t.Error("fanqie at 3am should skip")
	}
	if skip, _ := ShouldSkipForNight(Fanqie, true, night); skip {
		t.Error("forceNight should bypass")
	}
	if skip, _ := ShouldSkipForNight(Qimao, false, night); skip {
		t.Error("qimao should not be guarded")
	}
	day := time.Date(2026, 1, 1, 10, 0, 0, 0, time.Local)
	if skip, _ := ShouldSkipForNight(Fanqie, false, day); skip {
		t.Error("daytime should publish")
	}
}

func TestCleanTitle(t *testing.T) {
	cases := []struct{ in, want string }{
		{"第1章 雨夜", "第1章 雨夜"},
		{"雨夜/门后", "雨夜门后"},
		{"a:b*c?d", "abcd"},
		{"  ", ""},
	}
	for _, c := range cases {
		if got := CleanTitle(c.in); got != c.want {
			t.Errorf("CleanTitle(%q) = %q, want %q", c.in, got, c.want)
		}
	}
	long := strings.Repeat("字", 40)
	if n := len([]rune(CleanTitle(long))); n != 30 {
		t.Errorf("long title len = %d, want 30", n)
	}
}
