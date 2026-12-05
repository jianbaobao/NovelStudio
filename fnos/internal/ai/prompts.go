package ai

import (
	"strings"

	"github.com/jianbaobao/novelstudio-fnos/internal/store"
)

// StyleGuide 返回平台专属写作硬性要求（七猫审核更严）。
func StyleGuide(platform string) []string {
	p := strings.ToLower(platform)
	switch {
	case strings.Contains(p, "七猫") || strings.Contains(p, "qimao"):
		return []string{
			"【七猫审核硬性要求（逐条满足）】",
			"A. 用词准确，少堆形容词；同一段不要反复用同一个词；不写网络口水词（绝了、破防、yyds）。",
			"B. 禁止碎句流（他抬头。他低头。他走了。），也禁止一口气读不完的长复句。",
			"C. 标点只用常见几种；不连用感叹号、不用省略号拖节奏、不通篇破折号。",
			"D. 每章必须有推进（人物处境或关系发生变化），禁止原地打转和大段回忆注水。",
			"E. 人物行为要有动机，前后不能自相矛盾，伏笔要能回收。",
			"F. 写具体动作与细节（手在做什么、有什么声音），不要空写「他很愤怒」「气氛紧张」。",
			"G. 红线：不写血腥暴力细节、不写色情擦边、不涉政涉恐、不美化犯罪、不出现真实品牌与真人姓名。",
			"H. 标题与正文都要通顺，不能有病句或错别字。",
		}
	case strings.Contains(p, "番茄") || strings.Contains(p, "fanqie"):
		return []string{"【番茄风格】节奏快、爽点密、开篇强钩子；句子可以更短更直接。"}
	}
	return nil
}

// PlanPrompt 是生成设定与大纲的提示词。
func PlanPrompt(direction, platform string, count int) string {
	lines := []string{
		"你是一位签约过千万字作品的网文主编，擅长为免费阅读平台设计开局。",
		"作者给出的方向与思路：",
		"\"\"\"",
		direction,
		"\"\"\"",
		"平台：" + platform + "。请产出一份可直接上架的作品设定，并规划前 " + itoa(count) + " 章大纲。",
		"要求：",
		"1. 严格输出 JSON，不要解释、不要 Markdown 代码块标记。",
		"2. 书名要有强钩子，避免生僻字，控制在 8 个字以内。",
		"3. 简介前三句必须制造冲突或悬念，禁止空泛抒情。",
		"4. 每章大纲必须有明确目标、冲突、反转与结尾钩子，章与章之间要留因果链。",
		"5. 金手指必须带代价或限制。",
	}
	lines = append(lines, StyleGuide(platform)...)
	lines = append(lines,
		"JSON 结构：",
		"{",
		`  "title": "书名，8字以内",`,
		`  "genre": "题材",`,
		`  "tags": ["3-6个平台标签"],`,
		`  "synopsis": "150-220字简介",`,
		`  "protagonist": { "name": "", "identity": "", "personality": "", "goal": "" },`,
		`  "goldenFinger": "金手指及其代价",`,
		`  "worldview": "世界观一句话",`,
		`  "tone": "文风基调",`,
		`  "outline": [{ "index": 1, "title": "第1章 标题", "goal": "", "conflict": "", "twist": "", "hook": "" }]`,
		"}",
	)
	return strings.Join(lines, "\n")
}

// ChapterPrompt 是写某一章的提示词。
type ChapterCtx struct {
	Title       string
	Genre       string
	Tone        string
	Protagonist string
	GoldenFinger string
	Worldview   string
	Perspective string
	Pacing      string
	DialogueRatio float64
}

// ChapterPrompt 组装章节写作提示词。
func ChapterPrompt(ctx ChapterCtx, spec store.ChapterSpec, targetWords int, refs []string, prevTail, platform string) string {
	lines := []string{
		"你是这部作品的执笔作者，正在写第 " + itoa(spec.Index) + " 章。",
		"【作品设定】",
		"书名：" + ctx.Title + "｜题材：" + ctx.Genre + "｜基调：" + ctx.Tone,
		"主角：" + ctx.Protagonist,
		"金手指：" + ctx.GoldenFinger,
		"世界观：" + ctx.Worldview,
		"【本章大纲】",
		"标题：" + spec.Title,
		"目标：" + spec.Goal + "｜冲突：" + spec.Conflict + "｜反转：" + spec.Twist + "｜钩子：" + spec.Hook,
	}
	if prevTail != "" {
		lines = append(lines, "【上一章结尾】\n"+prevTail)
	}
	if len(refs) > 0 {
		lines = append(lines, "【风格参考（只学语感与节奏，禁止照抄）】")
		for i, r := range refs {
			lines = append(lines, itoa(i+1)+". "+r)
		}
	}
	lines = append(lines,
		"【写作要求】",
		"1. 字数控制在 "+itoa(int(float64(targetWords)*0.92))+"-"+itoa(int(float64(targetWords)*1.08))+" 个汉字。",
		"2. 第三人称，快节奏，对话占比约 35%。",
		"3. 开篇 150 字内必须给出画面或冲突；结尾必须有钩子，不要总结陈词。",
		"4. 段落短，手机阅读友好，每段 1-3 句，段与段之间不要空行。",
		"5. 像正常网文作者那样行文：句子长短交错、连贯推进，不要一句一断的短句堆叠；标点克制自然。",
		"6. 不要写「他抬头。他低头。他走了。」这种碎句流，也不要通篇整齐对仗。",
		"7. 只输出小说正文本身：第一句就是故事内容，最后一句就是故事内容。",
		"8. 禁止出现「第几章」「本章完」「字数」这类字样，禁止输出说明、提纲或自我点评。",
	)
	lines = append(lines, StyleGuide(platform)...)
	return strings.Join(lines, "\n")
}

// SummaryPrompt 用于生成章节摘要。
func SummaryPrompt(title, content string) string {
	if len([]rune(content)) > 4000 {
		content = string([]rune(content)[:4000])
	}
	return "用不超过 80 字概括这一章发生了什么（只写事件与结果）：\n章节：" + title + "\n正文：\n" + content
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}
