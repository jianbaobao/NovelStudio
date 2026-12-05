package text

import (
	"regexp"
	"strings"
	"unicode"
)

var (
	reMultiSpace   = regexp.MustCompile("[ \t\u3000]+")
	reBlankLines   = regexp.MustCompile("\n{2,}")
	reLeadIndent   = regexp.MustCompile("(?m)^[ \t\u3000]+")
	reSpaceBefore  = regexp.MustCompile("[ \t]+([，。！？；：、])")
	rePunctThenEnd = regexp.MustCompile("[，、；：]+([。！？])")
	reBangRun      = regexp.MustCompile("[！!]{2,}")
	reEllipsisRun  = regexp.MustCompile("[…]{2,}|\\.{4,}")
	reDashRun      = regexp.MustCompile("[—]{2,}")
	reShortRun     = regexp.MustCompile("(?:[^。！？\n]{1,4}[。！？]){4,}")
	reChapterNoise = regexp.MustCompile("(?m)^\\s*(?:第[0-9一二三四五六七八九十百千]+章[\\s　:：、.·-]*)?$")
	reDotRun       = regexp.MustCompile("。{2,}")
	reCommaRun     = regexp.MustCompile("，{2,}")
)

// ClichéWords 是网文里容易被判「口水词」的表达。
var ClichéWords = []string{"绝了", "破防", "yyds", "笑死", "无语子", "奥利给"}

// countChar 统计汉字数量。
func CountWords(s string) int {
	n := 0
	for _, r := range s {
		if unicode.Is(unicode.Han, r) {
			n++
		}
	}
	return n
}

// collapseRepeatPunct 把「，，」「。。」这类连续重复标点收敛成一个。
// Go 的 RE2 不支持反向引用，所以这里手写扫描。
func collapseRepeatPunct(s string) string {
	r := []rune(s)
	out := make([]rune, 0, len(r))
	for i := 0; i < len(r); i++ {
		if i > 0 && r[i] == r[i-1] && strings.ContainsRune("，。、；：！？", r[i]) {
			continue
		}
		out = append(out, r[i])
	}
	return string(out)
}

// SanitizeContent 清掉模型回抄的写作要求、章节号、多余空行与缩进。
func SanitizeContent(s string) string {
	t := strings.ReplaceAll(s, "\r\n", "\n")
	t = strings.ReplaceAll(t, "\r", "\n")

	dropLines := []string{"字数", "本章完", "以上", "【写作要求】", "（以下为正文）", "以下是正文"}
	lines := strings.Split(t, "\n")
	out := make([]string, 0, len(lines))
	for _, ln := range lines {
		trimmed := strings.TrimSpace(ln)
		skip := false
		for _, d := range dropLines {
			if trimmed == d || strings.HasPrefix(trimmed, d+"：") || strings.HasPrefix(trimmed, d+":") {
				skip = true
				break
			}
		}
		if skip {
			continue
		}
		out = append(out, strings.TrimRight(ln, " \t\u3000"))
	}
	t = strings.Join(out, "\n")
	t = reLeadIndent.ReplaceAllString(t, "")
	t = reBlankLines.ReplaceAllString(t, "\n")
	t = reSpaceBefore.ReplaceAllString(t, "$1")
	t = rePunctThenEnd.ReplaceAllString(t, "$1")
	t = collapseRepeatPunct(t)
	t = reMultiSpace.ReplaceAllString(t, "")
	return strings.TrimSpace(t)
}

// Issue 是一条文笔体检问题。
type Issue struct {
	Key     string   `json:"key"`
	Label   string   `json:"label"`
	Count   int      `json:"count"`
	Samples []string `json:"samples,omitempty"`
}

// StyleResult 是体检结果。
type StyleResult struct {
	OK     bool    `json:"ok"`
	Issues []Issue `json:"issues"`
}

// StyleCheck 做文笔体检（主要给七猫这类审核严格的平台用）。
func StyleCheck(s string) StyleResult {
	res := StyleResult{OK: true}
	add := func(key, label string, count int, samples []string) {
		if count <= 0 {
			return
		}
		if len(samples) > 3 {
			samples = samples[:3]
		}
		res.Issues = append(res.Issues, Issue{Key: key, Label: label, Count: count, Samples: samples})
		res.OK = false
	}

	lower := strings.ToLower(s)
	nCliche := 0
	var clicheHits []string
	for _, w := range ClichéWords {
		if c := strings.Count(lower, w); c > 0 {
			nCliche += c
			clicheHits = append(clicheHits, w)
		}
	}
	add("cliche", "网络口水词", nCliche, clicheHits)
	add("bang", "连续感叹号", len(reBangRun.FindAllString(s, -1)), []string{"！！"})
	add("ellipsis", "省略号拖节奏", len(reEllipsisRun.FindAllString(s, -1)), []string{"……"})
	add("dash", "破折号滥用", len(reDashRun.FindAllString(s, -1)), []string{"——"})
	add("choppy", "碎句流（连续超短句）", len(reShortRun.FindAllString(s, -1)), nil)

	var longParas []string
	for _, p := range strings.Split(s, "\n") {
		if CountWords(p) > 200 {
			r := []rune(strings.TrimSpace(p))
			if len(r) > 28 {
				r = r[:28]
			}
			longParas = append(longParas, string(r)+"…")
		}
	}
	add("longpara", "超长段落", len(longParas), longParas)
	return res
}

// PolishText 只做不改原意的安全清理。
func PolishText(s string) string {
	t := s
	t = strings.ReplaceAll(t, "绝了", "")
	t = strings.ReplaceAll(t, "破防", "")
	t = reBangRun.ReplaceAllString(t, "！")
	t = reDotRun.ReplaceAllString(t, "。")
	t = reCommaRun.ReplaceAllString(t, "，")
	t = collapseRepeatPunct(t)
	t = rePunctThenEnd.ReplaceAllString(t, "$1")
	t = reSpaceBefore.ReplaceAllString(t, "$1")
	return strings.TrimSpace(t)
}

// NormalizeParagraphs 把正文整理成段间不空行。
func NormalizeParagraphs(s string) string {
	t := strings.TrimSpace(s)
	t = reBlankLines.ReplaceAllString(t, "\n")
	t = reChapterNoise.ReplaceAllString(t, "")
	return strings.TrimSpace(t)
}
