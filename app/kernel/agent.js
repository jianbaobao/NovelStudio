'use strict';

const SYS = '你是「墨引 AI 小说工坊」的内置助手，可以调用函数操作本程序的全部功能；\n' +
  '只读/分析类直接调用；写库/发布/删除类会弹用户审批，被拒绝时不要绕过、不要重试硬撞，向用户说明；\n' +
  '回答简洁、中文。';

function capToTool(cap) {
  return {
    name: String(cap.id).replace(/:/g, '_'),
    description: (cap.title || '') + (cap.desc ? ' — ' + cap.desc : ''),
    input_schema: cap.params || { type: 'object', properties: {}, additionalProperties: true },
  };
}

function toolNameToCapId(name) {
  return String(name).replace(/_/g, ':');
}

function resultToString(result) {
  if (result === null) return 'null';
  if (typeof result === 'object') return JSON.stringify(result, null, 2);
  return String(result);
}

function createAgent(kernel, ai, logger) {
  let controller = null;
  let inFlight = false;

  function bindSignal(optsSignal) {
    const c = new AbortController();
    controller = c;
    const onExt = function () { try { c.abort(); } catch (e) {} };
    if (optsSignal) {
      if (optsSignal.aborted) c.abort();
      else optsSignal.addEventListener('abort', onExt, { once: true });
    }
    return c.signal;
  }

  async function chat({ messages, onEvent, signal } = {}) {
    inFlight = true;
    try {
      if (typeof kernel.isAiEnabled === 'function' && !kernel.isAiEnabled()) {
        return { text: 'AI 已全局关闭。请到「AI 助手 → 控制中心」打开全局开关后重试。', steps: [], usage: {} };
      }
      const sig = bindSignal(signal);
      const res = await ai.chatTools(messages || [], [], { onToken: undefined, onEvent, signal: sig });
      return { text: res.text || '', steps: [], usage: res.usage || {} };
    } finally {
      inFlight = false;
      controller = null;
    }
  }

  async function run({ task, onEvent, signal, maxSteps = 12 } = {}) {
    inFlight = true;
    const steps = [];
    const history = [{ role: 'system', content: SYS }];
    if (task) history.push({ role: 'user', content: String(task) });
    let usage = {};
    let lastText = '';
    try {
      if (typeof kernel.isAiEnabled === 'function' && !kernel.isAiEnabled()) {
        return { text: 'AI 已全局关闭。请到「AI 助手 → 控制中心」打开全局开关后重试。', steps: [], usage: {} };
      }
      for (let i = 0; i < maxSteps; i++) {
        if (signal && signal.aborted) break;
        const sig = bindSignal(signal);
        const caps = kernel.list();
        const tools = caps.map(capToTool);
        const res = await ai.chatTools(history, tools, { onToken: undefined, onEvent, signal: sig });
        usage = res.usage || {};
        lastText = res.text || '';

        if (res.toolCalls && res.toolCalls.length) {
          history.push({ role: 'assistant', content: '' });
          for (const tc of res.toolCalls) {
            const capId = toolNameToCapId(tc.name);
            let result;
            try {
              result = await kernel.call(capId, tc.args || {}, { onEvent, signal });
            } catch (e) {
              result = { ok: false, error: String(e && e.message ? e.message : e) };
            }
            history.push({ role: 'tool', tool_call_id: tc.id, name: tc.name, content: resultToString(result) });
            steps.push({ step: i + 1, tool: tc.name, capId: capId, args: tc.args || {}, result: result, ok: !(result && result.ok === false) });
            if (signal && signal.aborted) break;
          }
        } else {
          return { text: lastText, steps: steps, usage: usage };
        }
      }
      return { text: lastText || '已达到最大步数（' + maxSteps + '），停止。', steps: steps, usage: usage };
    } finally {
      inFlight = false;
      controller = null;
    }
  }

  function cancel() {
    try { if (controller) controller.abort(); } catch (e) { if (logger) logger.warn('agent', 'cancel: ' + e.message); }
  }

  function pending() {
    return inFlight;
  }

  return { chat: chat, run: run, cancel: cancel, pending: pending };
}

module.exports = { createAgent: createAgent };

