package text

import "testing"

func TestCountWords(t *testing.T) {
	cases := []struct{ in string; want int }{
		{"", 0},
		{"abc", 0},
		{"你好世界", 4},
		{"你好, world! 世界", 4},
	}
	for _, c := range cases {
		if got := CountWords(c.in); got != c.want {
			t.Errorf("CountWords(%q) = %d, want %d", c.in, got, c.want)
		}
	}
}

func TestSanitizeContentStripsPromptNoise(t *testing.T) {
	in := "他抬头看了一眼。\n字数：1200\n本章完\n他转身走了。"
	out := SanitizeContent(in)
	if out != "他抬头看了一眼。\n他转身走了。" {
		t.Fatalf("unexpected sanitize result: %q", out)
	}
}

func TestSanitizeContentCollapsesBlankLinesAndIndent(t *testing.T) {
	in := "　　第一段。\n\n\n　　第二段。\n"
	out := SanitizeContent(in)
	if out != "第一段。\n第二段。" {
		t.Fatalf("got %q", out)
	}
}

func TestSanitizeContentCollapsesRepeatedPunctuation(t *testing.T) {
	in := "他停下，，看着她。。"
	out := SanitizeContent(in)
	if out != "他停下，看着她。" {
		t.Fatalf("got %q", out)
	}
}

func TestStyleCheckCleanText(t *testing.T) {
	s := "雨点砸在铁皮上，声音密得像有人在屋顶上撒豆子。陆昭把票根又看了一遍，上面的时间已经过去了十七分钟。"
	if r := StyleCheck(s); !r.OK {
		t.Fatalf("expected clean, got %+v", r.Issues)
	}
}

func TestStyleCheckDetectsCliche(t *testing.T) {
	r := StyleCheck("这一手绝了，真的破防。")
	if r.OK {
		t.Fatal("cliche should be detected")
	}
	found := false
	for _, i := range r.Issues {
		if i.Key == "cliche" {
			found = true
		}
	}
	if !found {
		t.Fatalf("cliche issue missing: %+v", r.Issues)
	}
}

func TestStyleCheckDetectsPunctuationAbuse(t *testing.T) {
	r := StyleCheck("不可能！！！你说什么…………")
	keys := map[string]bool{}
	for _, i := range r.Issues {
		keys[i.Key] = true
	}
	if !keys["bang"] || !keys["ellipsis"] {
		t.Fatalf("expected bang+ellipsis, got %+v", r.Issues)
	}
}

func TestStyleCheckDetectsChoppy(t *testing.T) {
	r := StyleCheck("他抬头。他低头。他走了。他坐下。")
	for _, i := range r.Issues {
		if i.Key == "choppy" {
			return
		}
	}
	t.Fatalf("choppy issue missing: %+v", r.Issues)
}

func TestPolishTextKeepsMeaning(t *testing.T) {
	out := PolishText("这手绝了！！！他停下来，，看着她。。")
	if contains(out, "绝了") || contains(out, "！！") {
		t.Fatalf("not polished: %q", out)
	}
	if !contains(out, "他停下来") {
		t.Fatalf("content lost: %q", out)
	}
}

func contains(s, sub string) bool {
	return len(sub) == 0 || (len(s) >= len(sub) && indexOf(s, sub) >= 0)
}

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
