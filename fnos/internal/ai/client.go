package ai

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/jianbaobao/novelstudio-fnos/internal/store"
)

// Client 是 OpenAI 兼容 / Anthropic 兼容的流式客户端。
type Client struct {
	http     *http.Client
	provider store.Provider
}

// NewClient 依据服务商配置创建客户端。
func NewClient(p store.Provider) *Client {
	if p.MaxTokens <= 0 {
		p.MaxTokens = 8000
	}
	if p.Temperature <= 0 {
		p.Temperature = 1.1
	}
	if p.Protocol == "" {
		p.Protocol = "openai"
	}
	return &Client{http: &http.Client{Timeout: 10 * time.Minute}, provider: p}
}

// ChatMessage 是一条消息。
type ChatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// DeltaFunc 收到增量文本时回调。
type DeltaFunc func(text string)

// Usage 记录 token 用量。
type Usage struct {
	PromptTokens     int `json:"promptTokens"`
	CompletionTokens int `json:"completionTokens"`
	TotalTokens      int `json:"totalTokens"`
}

var ErrNoAPIKey = errors.New("未配置 API Key，请到设置里填写，或改用离线引擎")

// Chat 发起一次流式对话，onDelta 可能为 nil。
func (c *Client) Chat(system, user string, onDelta DeltaFunc) (string, Usage, error) {
	if strings.TrimSpace(c.provider.APIKey) == "" {
		return "", Usage{}, ErrNoAPIKey
	}
	if c.provider.Protocol == "anthropic" {
		return c.chatAnthropic(system, user, onDelta)
	}
	return c.chatOpenAI(system, user, onDelta)
}

func (c *Client) chatOpenAI(system, user string, onDelta DeltaFunc) (string, Usage, error) {
	body := map[string]any{
		"model":       c.provider.Model,
		"temperature": c.provider.Temperature,
		"max_tokens":  c.provider.MaxTokens,
		"stream":      true,
		"messages": []ChatMessage{
			{Role: "system", Content: system},
			{Role: "user", Content: user},
		},
		"stream_options": map[string]any{"include_usage": true},
	}
	raw, _ := json.Marshal(body)
	url := strings.TrimRight(c.provider.BaseURL, "/") + "/chat/completions"
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(raw))
	if err != nil {
		return "", Usage{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.provider.APIKey)
	req.Header.Set("Accept", "text/event-stream")

	resp, err := c.http.Do(req)
	if err != nil {
		return "", Usage{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return "", Usage{}, fmt.Errorf("AI 接口返回 %d：%s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}

	var sb strings.Builder
	var usage Usage
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if payload == "[DONE]" {
			break
		}
		var chunk struct {
			Choices []struct {
				Delta struct {
					Content string `json:"content"`
				} `json:"delta"`
			} `json:"choices"`
			Usage *struct {
				PromptTokens     int `json:"prompt_tokens"`
				CompletionTokens int `json:"completion_tokens"`
				TotalTokens      int `json:"total_tokens"`
			} `json:"usage"`
		}
		if json.Unmarshal([]byte(payload), &chunk) != nil {
			continue
		}
		if len(chunk.Choices) > 0 {
			if d := chunk.Choices[0].Delta.Content; d != "" {
				sb.WriteString(d)
				if onDelta != nil {
					onDelta(d)
				}
			}
		}
		if chunk.Usage != nil {
			usage = Usage{chunk.Usage.PromptTokens, chunk.Usage.CompletionTokens, chunk.Usage.TotalTokens}
		}
	}
	if err := sc.Err(); err != nil {
		return sb.String(), usage, err
	}
	return sb.String(), usage, nil
}

func (c *Client) chatAnthropic(system, user string, onDelta DeltaFunc) (string, Usage, error) {
	body := map[string]any{
		"model":      c.provider.Model,
		"max_tokens": c.provider.MaxTokens,
		"system":     system,
		"stream":     true,
		"messages":   []ChatMessage{{Role: "user", Content: user}},
	}
	raw, _ := json.Marshal(body)
	url := strings.TrimRight(c.provider.BaseURL, "/") + "/messages"
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(raw))
	if err != nil {
		return "", Usage{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-api-key", c.provider.APIKey)
	req.Header.Set("anthropic-version", "2023-06-01")
	req.Header.Set("Accept", "text/event-stream")

	resp, err := c.http.Do(req)
	if err != nil {
		return "", Usage{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return "", Usage{}, fmt.Errorf("AI 接口返回 %d：%s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}

	var sb strings.Builder
	var usage Usage
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		var ev struct {
			Type  string `json:"type"`
			Delta struct {
				Text string `json:"text"`
			} `json:"delta"`
			Usage *struct {
				InputTokens  int `json:"input_tokens"`
				OutputTokens int `json:"output_tokens"`
			} `json:"usage"`
		}
		if json.Unmarshal([]byte(payload), &ev) != nil {
			continue
		}
		if ev.Type == "content_block_delta" && ev.Delta.Text != "" {
			sb.WriteString(ev.Delta.Text)
			if onDelta != nil {
				onDelta(ev.Delta.Text)
			}
		}
		if ev.Usage != nil {
			usage = Usage{ev.Usage.InputTokens, ev.Usage.OutputTokens,
				ev.Usage.InputTokens + ev.Usage.OutputTokens}
		}
	}
	if err := sc.Err(); err != nil {
		return sb.String(), usage, err
	}
	return sb.String(), usage, nil
}

// TestConnection 快速验证服务商是否可用。
func (c *Client) TestConnection() error {
	text, _, err := c.Chat("你是一个测试助手。", "只回复两个字：可用", nil)
	if err != nil {
		return err
	}
	if strings.TrimSpace(text) == "" {
		return errors.New("接口返回为空")
	}
	return nil
}
