'use strict';
const { sleep, truncate } = require('../util/core.js');
const prompts = require('./prompts.js');
const offline = require('./offline.js');

const FENCE = String.fromCharCode(96, 96, 96);

function stripFence(s) {
  let out = String(s).trim();
  if (out.startsWith(FENCE)) {
    const nl = out.indexOf('\n');
    out = nl >= 0 ? out.slice(nl + 1) : out.slice(FENCE.length);
  }
  if (out.endsWith(FENCE)) out = out.slice(0, -FENCE.length);
  return out.trim();
}

// 服务商内容审核拒答的特征串：这类英文提示混进正文会直接毁掉整章
// （实测 deepseek 网关在犯罪/尸检桥段上会中途插一句
//  "Inappropriate input/output rejected for security reasons" 然后断流）
const REFUSAL_RE = /(Inappropriate input\/output rejected|rejected for security reasons|violat\w* (?:our )?(?:usage|content) polic|content[_ ]?filter(?:ed)?)/i;

/** 文本里是否出现服务商拒答串，返回命中片段；没有则返回空串 */
function detectRefusal(text) {
  if (!text) return '';
  const m = String(text).match(REFUSAL_RE);
  return m ? m[1] : '';
}

function extractJson(text) {
  if (!text) throw new Error('模型返回为空');
  let s = stripFence(text);
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first >= 0 && last > first) s = s.slice(first, last + 1);
  try { return JSON.parse(s); }
  catch (e) {
    const relaxed = s.replace(/,\s*([}\]])/g, '$1');
    return JSON.parse(relaxed);
  }
}

function joinUrl(base, path) {
  const b = String(base || '').replace(/\/+$/, '');
  if (!b) return path;
  return b + path;
}

/** 粗略估算 token：中日韩字符按 1 个，其余按 4 字符 1 个 */
function approxTokens(text) {
  const s = String(text || '');
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if ((c >= 0x4e00 && c <= 0x9fa5) || (c >= 0x3040 && c <= 0x30ff)) cjk++;
  }
  return cjk + Math.ceil((s.length - cjk) / 4);
}

/**
 * 把各家的 usage 统一成 { promptTokens, completionTokens, cacheHit, cacheMiss, totalTokens }
 * · OpenAI 兼容（含 DeepSeek）：prompt_tokens / completion_tokens / prompt_cache_hit_tokens / prompt_cache_miss_tokens
 * · Anthropic：input_tokens / output_tokens / cache_read_input_tokens / cache_creation_input_tokens
 */
function normalizeUsage(u, fallback) {
  const fb = fallback || {};
  const out = {
    promptTokens: 0, completionTokens: 0, cacheHit: 0, cacheMiss: 0, totalTokens: 0,
    estimated: true, source: 'estimate',
  };
  if (u && typeof u === 'object') {
    const hit = u.prompt_cache_hit_tokens || u.cache_read_input_tokens || 0;
    const miss = u.prompt_cache_miss_tokens || 0;
    const prompt = u.prompt_tokens || (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    const completion = u.completion_tokens || u.output_tokens || 0;
    if (prompt || completion) {
      // 有些网关只回 completion_tokens，prompt 用估算补上，避免面板显示「输入 0」
      out.promptTokens = prompt || fb.promptTokens || 0;
      out.estimated = !prompt;
      out.completionTokens = completion || 0;
      out.cacheHit = hit;
      out.cacheMiss = miss || Math.max(0, (prompt || 0) - hit);
      out.totalTokens = u.total_tokens || (out.promptTokens + out.completionTokens);
      out.estimated = false;
      out.source = 'api';
      return out;
    }
  }
  out.promptTokens = fb.promptTokens || 0;
  out.completionTokens = fb.completionTokens || 0;
  out.totalTokens = out.promptTokens + out.completionTokens;
  return out;
}

function normalizeProvider(p) {
  const src = p || {};
  const protocol = src.protocol === 'anthropic' ? 'anthropic' : 'openai';
  return {
    id: src.id || 'custom',
    name: src.name || '自定义',
    protocol: protocol,
    baseUrl: String(src.baseUrl || '').trim(),
    apiKey: String(src.apiKey || '').trim(),
    model: String(src.model || '').trim(),
  };
}

class AI {
  constructor(settings, logger) {
    this.settings = settings;
    this.logger = logger;
    this.lastError = '';
  }

  raw() { return this.settings.get('ai') || {}; }

  /** 当前生效的服务商（支持临时覆盖，用于「测试连接」未保存的配置） */
  active(override) {
    if (override) return normalizeProvider(override);
    const ai = this.raw();
    const list = Array.isArray(ai.providers) ? ai.providers : [];
    const picked = list.find((x) => x.id === ai.provider) || list[0] || null;
    if (picked) return normalizeProvider(picked);
    return normalizeProvider({ id: 'custom', baseUrl: ai.baseUrl, apiKey: ai.apiKey, model: ai.model, protocol: ai.protocol });
  }

  get apiReady() { return !!this.active().apiKey; }

  get mode() {
    const e = this.settings.get('engine');
    if (e === 'offline') return 'offline';
    if (e === 'api') return this.apiReady ? 'api' : 'offline';
    return this.apiReady ? 'api' : 'offline';
  }

  /** 按协议组请求（openai 兼容 / anthropic messages） */
  buildRequest(provider, payload) {
    const p = normalizeProvider(provider);
    const body = { model: p.model, temperature: payload.temperature, max_tokens: payload.maxTokens };
    let url;
    const headers = { 'Content-Type': 'application/json' };
    if (p.protocol === 'anthropic') {
      url = joinUrl(p.baseUrl, '/messages');
      headers['x-api-key'] = p.apiKey;
      headers['anthropic-version'] = '2023-06-01';
      body.system = payload.system || '';
      body.messages = [{ role: 'user', content: payload.user }];
      body.stream = !!payload.stream;
    } else {
      url = joinUrl(p.baseUrl, '/chat/completions');
      headers.Authorization = 'Bearer ' + p.apiKey;
      const messages = [];
      if (payload.system) messages.push({ role: 'system', content: payload.system });
      messages.push({ role: 'user', content: payload.user });
      body.messages = messages;
      body.stream = !!payload.stream;
      // 让服务商在最后一帧带上 token 用量（DeepSeek / OpenAI / 硅基流动等均支持）
      // 个别兼容实现不认 stream_options，遇到 400 会自动去掉再试（见 chat 的 catch）
      if (payload.stream && !this._noStreamOptions) body.stream_options = { include_usage: true };
      if (payload.json) body.response_format = { type: 'json_object' };
    }
    return { url: url, headers: headers, body: body, protocol: p.protocol };
  }

  /** 从流式分片里取 usage（OpenAI 兼容在最后一帧，Anthropic 在 message_start / message_delta） */
  parseUsage(protocol, data) {
    try {
      const j = JSON.parse(data);
      if (protocol === 'anthropic') {
        if (j.type === 'message_start' && j.message && j.message.usage) return j.message.usage;
        if (j.type === 'message_delta' && j.usage) return j.usage;
        return null;
      }
      return j.usage || null;
    } catch (e) { return null; }
  }

  parseStreamChunk(protocol, data) {
    try {
      const j = JSON.parse(data);
      if (protocol === 'anthropic') {
        if (j.type === 'content_block_delta' && j.delta && j.delta.text) return j.delta.text;
        if (j.type === 'completion' && j.completion) return j.completion;
        return '';
      }
      const delta = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
      return delta || '';
    } catch (e) { return ''; }
  }

  parseFull(protocol, j) {
    if (protocol === 'anthropic') {
      const blocks = (j && j.content) || [];
      return blocks.map((b) => (b && b.text) || '').join('');
    }
    return (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
  }

  async chat(opts) {
    const system = opts.system;
    const user = opts.user;
    const json = !!opts.json;
    const onDelta = opts.onDelta;
    const onProgress = opts.onProgress || null;
    const signal = opts.signal;
    const ai = this.raw();
    const provider = this.active(opts.provider);

    if (!provider.baseUrl) throw new Error('未配置接口地址（Base URL）');
    if (!provider.model) throw new Error('未配置模型名');

    // 流式与「有没有 onDelta」解耦：即使不需要实时文本（比如生成 JSON 大纲），
    // 也走流式——网关通常对「长时间没有首包」才会 504，流式能显著降低超时概率。
    const streamOn = opts.stream === undefined ? ai.stream !== false : !!opts.stream;
    const emitDelta = onDelta || function () {};
    const req = this.buildRequest(provider, {
      system: system || '你是资深中文网络小说作者。',
      user: user,
      temperature: opts.temperature === undefined ? ai.temperature : opts.temperature,
      maxTokens: opts.maxTokens || ai.maxTokens || 8000,
      stream: streamOn,
      json: json,
    });

    let attempt = 0;
    let lastErr = null;
    const maxAttempts = 4;
    const backoff = [1500, 4000, 9000];
    while (attempt < maxAttempts) {
      attempt++;
      let timer = null;
      try {
        const ctrl = new AbortController();
        timer = setTimeout(() => ctrl.abort(), ai.timeoutMs || 180000);
        if (signal && signal.addEventListener) signal.addEventListener('abort', () => ctrl.abort(), { once: true });
        const res = await fetch(req.url, {
          method: 'POST',
          headers: req.headers,
          body: JSON.stringify(req.body),
          signal: ctrl.signal,
        });
        if (!res.ok) {
          const txt = await res.text().catch(() => '');
          let hint = '';
          if (res.status === 401 || res.status === 403) hint = '（Key 无效或无权限）';
          else if (res.status === 404) hint = '（接口地址不对，检查 Base URL 是否需要 /v1）';
          else if (res.status === 429) hint = '（触发限流，稍后再试）';
          throw new Error('HTTP ' + res.status + hint + ' ' + truncate(txt, 180));
        }
        let text = '';
        let usage = null;
        const t0 = Date.now();
        let firstAt = 0;
        let lastEmit = 0;
        const tick = (finished) => {
          if (!onProgress) return;
          const now = Date.now();
          if (!finished && now - lastEmit < 200) return;
          lastEmit = now;
          const out = approxTokens(text);
          // 之前用「首字时间」当分母，导致刚出字时 tps 上千甚至上万（109080 tok/s 就是这来的）
          const secs = Math.max(0.3, (now - t0) / 1000);
          onProgress({
            chars: text.length,
            tokens: out,
            tps: Math.round((out / secs) * 10) / 10,
            promptTokens: approxTokens(system) + approxTokens(user),
            elapsedMs: now - t0,
            estimated: true,
          });
        };

        if (streamOn && res.body && res.body.getReader) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          for (;;) {
            const step = await reader.read();
            if (step.done) break;
            buf += decoder.decode(step.value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop() || '';
            for (let i = 0; i < lines.length; i++) {
              const line = lines[i].trim();
              if (!line.startsWith('data:')) continue;
              const data = line.slice(5).trim();
              if (!data || data === '[DONE]') continue;
              const u = this.parseUsage(req.protocol, data);
              if (u) usage = Object.assign(usage || {}, u);
              const delta = this.parseStreamChunk(req.protocol, data);
              if (delta) {
                if (!firstAt) firstAt = Date.now();
                text += delta;
                // 拒答串一旦出现就立刻掐断：绝不能把它当正文写进章节
                const bad = detectRefusal(text);
                if (bad) {
                  try { await reader.cancel(); } catch (e2) {}
                  const err = new Error('模型拒答（服务商内容审核）：' + truncate(bad, 60));
                  err.refusal = true;
                  throw err;
                }
                emitDelta(delta);
                tick(false);
              }
            }
          }
        } else {
          const j = await res.json();
          text = this.parseFull(req.protocol, j);
          usage = j && j.usage ? j.usage : null;
        }
        if (timer) clearTimeout(timer);
        const refused = detectRefusal(text);
        if (refused) {
          const err = new Error('模型拒答（服务商内容审核）：' + truncate(refused, 60));
          err.refusal = true;
          throw err;
        }
        if (!text || !text.trim()) throw new Error('模型返回空内容');
        const elapsedMs = Date.now() - t0;
        this.lastUsage = normalizeUsage(usage, {
          promptTokens: approxTokens(system) + approxTokens(user),
          completionTokens: approxTokens(text),
        });
        this.lastUsage.ms = elapsedMs;
        this.lastUsage.tps = Math.round((this.lastUsage.completionTokens / Math.max(0.3, elapsedMs / 1000)) * 10) / 10;
        this.lastUsage.cacheHitRate = this.lastUsage.promptTokens
          ? Math.round((this.lastUsage.cacheHit / this.lastUsage.promptTokens) * 1000) / 10
          : 0;
        if (onProgress) {
          onProgress({
            chars: text.length,
            tokens: this.lastUsage.completionTokens,
            tps: this.lastUsage.tps,
            elapsedMs: elapsedMs,
            usage: this.lastUsage,
            done: true,
          });
        }
        return json ? extractJson(text) : text;
      } catch (e) {
        if (timer) clearTimeout(timer);
        // 用户点了停止：不要重试，直接把「已取消」抛给上层
        if ((signal && signal.aborted) || (e && e.name === 'AbortError' && signal && signal.aborted)) {
          throw new Error('已取消');
        }
        lastErr = e;
        this.lastError = e.message;
        const status = (e.message.match(/HTTP (\d{3})/) || [])[1];
        // 400 且带了 stream_options：多半是服务商不认这个字段，去掉后重试
        if (status === '400' && streamOn && !this._noStreamOptions) {
          this._noStreamOptions = true;
          if (this.logger) this.logger.warn('ai', '服务商不接受 stream_options，已关闭后重试');
          const req2 = this.buildRequest(provider, {
            system: system || '你是资深中文网络小说作者。',
            user: user,
            temperature: opts.temperature === undefined ? ai.temperature : opts.temperature,
            maxTokens: opts.maxTokens || ai.maxTokens || 8000,
            stream: true,
            json: json,
          });
          req.url = req2.url; req.headers = req2.headers; req.body = req2.body;
          await sleep(300);
          continue;
        }
        // 拒答是内容层面的确定性结果，重试只会再被拒一次
        if (e && e.refusal) {
          if (this.logger) this.logger.warn('ai', e.message + '；本次不重试');
          throw e;
        }
        const retryable = !status || Number(status) >= 500 || Number(status) === 429;
        if (this.logger) this.logger.warn('ai', '调用失败(' + attempt + '/' + maxAttempts + ') [' + provider.name + ']：' + e.message);
        if (!retryable || attempt >= maxAttempts) break;
        // 429 是限流：等得更久一点，并在日志里说清楚，免得用户以为是卡死
        const baseWait = backoff[Math.min(attempt - 1, backoff.length - 1)];
        const wait = Number(status) === 429 ? Math.max(baseWait, 15000 * attempt) : baseWait;
        if (this.logger) {
          this.logger.info('ai', (wait / 1000) + ' 秒后重试…' + (Number(status) === 429 ? '（接口限流，请稍候或换更低频的模型）' : ''));
        }
        await sleep(wait);
      }
    }
    throw lastErr || new Error('AI 调用失败');
  }

  /**
   * 带工具调用的对话（function calling）。
   * openai 协议（含 DeepSeek）：POST /chat/completions，带 tools 与 tool_choice:'auto'，解析 message.tool_calls。
   * anthropic 协议：tools 用 input_schema，解析 content 里的 tool_use 块。
   * tools 为空数组时就是普通对话。
   * 兜底：若请求带 tools 报错（网关不支持），改为在系统提示追加 JSON 工具约定，从文本里解析一次。
   * 返回 { text, toolCalls:[{id,name,args}], usage }。
   */
  async chatTools(messages, tools, opts = {}) {
    const onToken = opts.onToken || null;
    const onEvent = opts.onEvent || null;
    const signal = opts.signal || null;
    const ai = this.raw();
    const provider = this.active();
    if (!provider.baseUrl) throw new Error('未配置接口地址（Base URL）');
    if (!provider.model) throw new Error('未配置模型名');

    const hasTools = Array.isArray(tools) && tools.length > 0;
    let barrier = false;
    let lastErr = null;
    const maxAttempts = 4;
    const backoff = [1500, 4000, 9000];

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      let timer = null;
      try {
        const ctrl = new AbortController();
        timer = setTimeout(() => ctrl.abort(), ai.timeoutMs || 180000);
        if (signal && signal.addEventListener) signal.addEventListener('abort', () => ctrl.abort(), { once: true });

        const req = this._toolsRequest(provider, messages, tools, hasTools, barrier);
        const res = await fetch(req.url, {
          method: 'POST',
          headers: req.headers,
          body: JSON.stringify(req.body),
          signal: ctrl.signal,
        });
        if (!res.ok) {
          const txt = await res.text().catch(() => '');
          let hint = '';
          if (res.status === 401 || res.status === 403) hint = '（Key 无效或无权限）';
          else if (res.status === 404) hint = '（接口地址不对，检查 Base URL 是否需要 /v1）';
          else if (res.status === 429) hint = '（触发限流，稍后再试）';
          throw new Error('HTTP ' + res.status + hint + ' ' + truncate(txt, 180));
        }
        const j = await res.json();
        let usage = null;
        try { usage = j && j.usage ? j.usage : null; } catch (e) { usage = null; }
        this.lastUsage = normalizeUsage(usage, {
          promptTokens: approxTokens(JSON.stringify(messages || [])),
          completionTokens: 0,
        });
        const parsed = this._parseToolsResponse(req.protocol, j);
        if (parsed.toolCalls && parsed.toolCalls.length) {
          if (onToken) onToken(parsed.text || '');
          return { text: parsed.text || '', toolCalls: parsed.toolCalls, usage: this.lastUsage };
        }
        if (barrier) {
          const tc = this._parseFenceTool(parsed.text || '');
          if (tc) return { text: parsed.text, toolCalls: [tc], usage: this.lastUsage };
        }
        if (parsed.text && parsed.text.trim()) {
          if (onToken) onToken(parsed.text);
          return { text: parsed.text, toolCalls: [], usage: this.lastUsage };
        }
        throw new Error('模型返回空内容');
      } catch (e) {
        if (timer) clearTimeout(timer);
        if ((signal && signal.aborted) || (e && e.name === 'AbortError' && signal && signal.aborted)) {
          throw new Error('已取消');
        }
        lastErr = e;
        this.lastError = e.message;
        const status = (e.message.match(/HTTP (\d{3})/) || [])[1];
        // 网关不支持 tools：切到「文本 JSON 工具」兜底协议，只试一次
        if (!barrier && hasTools) {
          barrier = true;
          if (this.logger) this.logger.warn('ai', '带 tools 的请求失败，改用文本兜底协议重试：' + e.message);
          await sleep(300);
          continue;
        }
        const retryable = !status || Number(status) >= 500 || Number(status) === 429;
        if (!retryable || attempt >= maxAttempts - 1) break;
        const baseWait = backoff[Math.min(attempt, backoff.length - 1)];
        const wait = Number(status) === 429 ? Math.max(baseWait, 15000 * (attempt + 1)) : baseWait;
        if (this.logger) this.logger.info('ai', (wait / 1000) + ' 秒后重试…');
        await sleep(wait);
      }
    }
    throw lastErr || new Error('AI 调用失败');
  }

  /** 组装带工具的请求（openai / anthropic）；barrier=true 时去掉 tools 并追加文本工具约定 */
  _toolsRequest(provider, messages, tools, hasTools, barrier) {
    const headers = { 'Content-Type': 'application/json' };
    let body;
    let url;
    if (provider.protocol === 'anthropic') {
      url = joinUrl(provider.baseUrl, '/messages');
      headers['x-api-key'] = provider.apiKey;
      headers['anthropic-version'] = '2023-06-01';
      const systemParts = [];
      const conv = [];
      for (const m of messages || []) {
        if (!m) continue;
        if (m.role === 'system') { if (m.content) systemParts.push(String(m.content)); }
        else conv.push(m);
      }
      if (barrier && hasTools) {
        systemParts.push('需要调用工具时只输出 ```json {"tool":"名字","args":{...}} ```。');
      }
      body = {
        model: provider.model,
        system: systemParts.join('\n'),
        messages: this._anthropicToolMessages(conv),
        max_tokens: this.raw().maxTokens || 8000,
        temperature: this.raw().temperature,
      };
      if (hasTools && !barrier) {
        body.tools = (tools || []).map((t) => ({
          name: t.name,
          description: t.description || '',
          input_schema: t.input_schema || t.inputSchema || { type: 'object', properties: {} },
        }));
      }
      return { url: url, headers: headers, body: body, protocol: 'anthropic' };
    }
    url = joinUrl(provider.baseUrl, '/chat/completions');
    headers.Authorization = 'Bearer ' + provider.apiKey;
    const msgs = [];
    for (const m of messages || []) {
      if (!m) continue;
      if (m.role === 'system') { msgs.push({ role: 'system', content: String(m.content || '') }); continue; }
      if (m.role === 'tool') { msgs.push({ role: 'tool', tool_call_id: m.tool_call_id, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }); continue; }
      if (m.role === 'assistant' && m.tool_calls) {
        msgs.push({ role: 'assistant', content: m.content || '', tool_calls: m.tool_calls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) } })) });
        continue;
      }
      msgs.push({ role: m.role, content: m.content });
    }
    if (barrier && hasTools) {
      const hint = '\n需要调用工具时只输出 ```json {"tool":"名字","args":{...}} ```。';
      if (msgs.length && msgs[0].role === 'system') msgs[0].content = String(msgs[0].content || '') + hint;
      else msgs.unshift({ role: 'system', content: '你是助手。' + hint });
    }
    body = {
      model: provider.model,
      messages: msgs,
      temperature: this.raw().temperature,
      max_tokens: this.raw().maxTokens || 8000,
      stream: false,
    };
    if (hasTools && !barrier) {
      body.tools = (tools || []).map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description || '',
          parameters: t.input_schema || t.inputSchema || { type: 'object', properties: {} },
        },
      }));
      body.tool_choice = 'auto';
    }
    return { url: url, headers: headers, body: body, protocol: 'openai' };
  }

  /** anthropic 的消息格式：tool 结果转成 user 的 tool_result 块 */
  _anthropicToolMessages(msgs) {
    const out = [];
    for (const m of msgs) {
      if (m.role === 'tool') {
        out.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }] });
      } else if (m.role === 'assistant' && m.tool_calls) {
        const blocks = [];
        if (m.content) blocks.push({ type: 'text', text: String(m.content) });
        for (const tc of m.tool_calls) {
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.args || {} });
        }
        out.push({ role: 'assistant', content: blocks });
      } else {
        out.push({ role: m.role, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) });
      }
    }
    return out;
  }

  /** 解析 openai / anthropic 的回复为 { text, toolCalls } */
  _parseToolsResponse(protocol, j) {
    const parts = [];
    const calls = [];
    if (protocol === 'anthropic') {
      const blocks = (j && j.content) || [];
      for (const b of blocks) {
        if (b && b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
        else if (b && b.type === 'tool_use') calls.push({ id: b.id, name: b.name, args: typeof b.input === 'object' ? b.input : {} });
      }
    } else {
      const msg = (j.choices && j.choices[0] && j.choices[0].message) || {};
      if (typeof msg.content === 'string') parts.push(msg.content);
      for (const tc of (msg.tool_calls || [])) {
        if (!tc || tc.type !== 'function') continue;
        let args = {};
        try { args = typeof tc.function.arguments === 'string' ? JSON.parse(tc.function.arguments || '{}') : (tc.function.arguments || {}); } catch (e) { args = {}; }
        calls.push({ id: tc.id, name: tc.function.name, args: args });
      }
    }
    return { text: parts.join(''), toolCalls: calls };
  }

  /** 兜底协议：从文本里解析一次 ```json {"tool":"名字","args":{...}} ``` */
  _parseFenceTool(text) {
    const m = String(text).match(/```json\s*(\{[\s\S]*?\})\s*```/);
    if (!m) return null;
    try {
      const o = JSON.parse(m[1]);
      if (o && o.tool) return { id: 'call_' + Date.now().toString(36), name: String(o.tool), args: typeof o.args === 'object' ? o.args : {} };
    } catch (e) { return null; }
    return null;
  }


  /** 从服务商拉取可用模型列表（OpenAI /models、Anthropic /models） */
  async listModels(override) {
    const p = this.active(override);
    if (!p.baseUrl) throw new Error('未配置接口地址（Base URL）');
    const key = p.baseUrl + '|' + p.protocol + '|' + p.apiKey;
    const cached = this._modelsCache && this._modelsCache.get(key);
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) {
      return { models: cached.models, count: cached.models.length, ms: 0, cached: true };
    }

    const started = Date.now();
    const isAnthropic = p.protocol === 'anthropic';
    const headers = isAnthropic
      ? { 'x-api-key': p.apiKey, 'anthropic-version': '2023-06-01' }
      : { Authorization: 'Bearer ' + p.apiKey };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    let res;
    try {
      res = await fetch(joinUrl(p.baseUrl, '/models'), { headers: headers, signal: ctrl.signal });
    } catch (e) {
      clearTimeout(timer);
      throw new Error('连不上接口：' + (e && e.message || e));
    }
    clearTimeout(timer);
    if (!res.ok) {
      let hint = '';
      if (res.status === 401 || res.status === 403) hint = '（Key 无效或无权读取模型列表）';
      else if (res.status === 404) hint = '（该服务商不提供 /models，请手动填写模型名）';
      throw new Error('HTTP ' + res.status + hint);
    }
    let json = null;
    try { json = await res.json(); } catch (e) { throw new Error('返回不是 JSON'); }
    const raw = Array.isArray(json && json.data) ? json.data
      : Array.isArray(json && json.models) ? json.models : [];
    const ids = [];
    const seen = Object.create(null);
    raw.forEach(function (m) {
      const id = typeof m === 'string' ? m : (m && (m.id || m.name));
      if (!id || seen[id]) return;
      seen[id] = 1;
      ids.push(String(id));
    });
    if (!ids.length) throw new Error('没有解析到模型（返回结构不兼容）');
    const rank = function (id) {
      const s = id.toLowerCase();
      if (/embed|tts|whisper|rerank|moderation|vision-only/.test(s)) return 2;
      if (/chat|instruct|deepseek|gpt|claude|qwen|glm|kimi|moonshot|llama|mistral|yi|baichuan|hunyuan/.test(s)) return 0;
      return 1;
    };
    ids.sort(function (a, b) { return rank(a) - rank(b) || (a < b ? -1 : 1); });
    this._modelsCache = this._modelsCache || new Map();
    this._modelsCache.set(key, { at: Date.now(), models: ids });
    return { models: ids, count: ids.length, ms: Date.now() - started, cached: false };
  }

  /** 连通性测试：发一条极短请求，返回耗时与回复 */
  async test(override) {
    const p = this.active(override);
    const started = Date.now();
    const reply = await this.chat({
      system: '你是接口连通性测试助手，只回复要求的字。',
      user: '请只回复两个字：可用',
      provider: override,
      maxTokens: 32,
      temperature: 0,
      stream: false,
    });
    return {
      ok: true,
      provider: p.name,
      model: p.model,
      protocol: p.protocol,
      ms: Date.now() - started,
      reply: truncate(String(reply).trim(), 40),
    };
  }

  async plan(p) {
    p = p || {};
    if (this.mode === 'offline') {
      const book = offline.makeBook({ direction: p.direction || '', count: p.count || 12 });
      book.engine = 'offline';
      this.lastUsage = { promptTokens: 0, completionTokens: approxTokens(JSON.stringify(book)), cacheHit: 0, cacheMiss: 0, totalTokens: 0, estimated: true, source: 'offline', ms: 1, tps: 0, cacheHitRate: 0 };
      if (p.onProgress) p.onProgress({ tokens: this.lastUsage.completionTokens, tps: 0, usage: this.lastUsage, done: true });
      return book;
    }
    const out = await this.chat({
      system: '你是资深网文主编，只输出严格 JSON。',
      user: prompts.planPrompt({ direction: p.direction, count: p.count || 12, platform: p.platform || '番茄小说', hot: p.hot }),
      json: true,
      temperature: 1.1,
      onProgress: p.onProgress,
    });
    out.engine = 'api';
    if (!Array.isArray(out.outline) || !out.outline.length) throw new Error('大纲为空');
    return out;
  }

  async chapter(p) {
    const ctx = p.ctx, outlineItem = p.outlineItem;
    const targetWords = p.targetWords || 2600;
    if (this.mode === 'offline') {
      const startedAt = Date.now();
      const r = offline.makeChapter({
        book: { title: ctx.meta.title, protagonist: ctx.meta.protagonist, supporting: ctx.meta.supporting },
        index: outlineItem.index, targetWords: targetWords, outlineItem: outlineItem, refs: p.refs,
      });
      if (p.onDelta) {
        for (let i = 0; i < r.content.length; i += 60) {
          p.onDelta(r.content.slice(i, i + 60));
          await sleep(3);
        }
      }
      const outTokens = approxTokens(r.content);
      const ms = Math.max(1, Date.now() - startedAt);
      this.lastUsage = {
        promptTokens: approxTokens(String(ctx.meta.title || '') + ' ' + String(outlineItem && outlineItem.goal || '')),
        completionTokens: outTokens,
        cacheHit: 0, cacheMiss: 0,
        totalTokens: approxTokens(String(ctx.meta.title || '') + ' ' + String(outlineItem && outlineItem.goal || '')) + outTokens,
        estimated: true, source: 'offline', ms: ms,
        tps: Math.round((outTokens / (ms / 1000)) * 10) / 10,
        cacheHitRate: 0,
      };
      return { title: r.title, content: r.content, summary: r.summary, engine: 'offline', usage: this.lastUsage };
    }
    const text = await this.chat({
      system: '你是中文网络小说作者，文笔干净、有画面感，严格按要求输出正文。',
      user: prompts.chapterPrompt({ ctx: ctx, outlineItem: outlineItem, targetWords: targetWords, refs: p.refs, prevTail: p.prevTail, platform: p.platform }),
      temperature: this.raw().temperature || 1.15,
      onDelta: p.onDelta,
      onProgress: p.onProgress,
      signal: p.signal,
    });
    const content = this.cleanChapter(text);
    return { title: outlineItem.title, content: content, summary: truncate(content.replace(/\s/g, ''), 90), engine: 'api' };
  }

  cleanChapter(text) {
    let s = String(text);
    s = s.replace(/^\s*第[0-9一二三四五六七八九十百]+章[^\n]*\n?/, '');
    s = stripFence(s);
    s = s.replace(/\n{3,}/g, '\n\n');
    return s.trim();
  }

  async analyzeMaterial(p) {
    if (this.mode === 'offline') return offline.analyzeMaterial(p);
    const out = await this.chat({
      system: '你是数据标注员，只输出严格 JSON。',
      user: prompts.materialPrompt(p),
      json: true,
      temperature: 0.3,
      maxTokens: 900,
    });
    out.engine = 'api';
    return out;
  }
}

module.exports = {
  AI: AI,
  extractJson: extractJson,
  detectRefusal: detectRefusal,
  normalizeProvider: normalizeProvider,
  approxTokens: approxTokens,
  normalizeUsage: normalizeUsage,
};
