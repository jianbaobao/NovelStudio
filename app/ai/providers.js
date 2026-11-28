'use strict';
// AI 服务商预设：baseUrl / 常用模型 / 协议。所有 OpenAI 兼容的服务都能直接用，
// 不在列表里的走「自定义」，填 baseUrl 即可。

const PRESETS = [
  {
    id: 'deepseek', name: 'DeepSeek', protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    note: '性价比高，长文写作推荐 deepseek-chat',
  },
  {
    id: 'openai', name: 'OpenAI', protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'o4-mini'],
    note: '需要海外网络与海外支付方式',
  },
  {
    id: 'moonshot', name: 'Moonshot 月之暗面', protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['kimi-k2-0905-preview', 'moonshot-v1-32k', 'moonshot-v1-8k'],
    note: '长上下文友好',
  },
  {
    id: 'zhipu', name: '智谱 GLM', protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4-plus', 'glm-4-air', 'glm-4-flash'],
    note: 'flah 系列免费额度多，适合先试',
  },
  {
    id: 'qwen', name: '通义千问 DashScope', protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen-long'],
    note: '阿里云，中文网文语感较好',
  },
  {
    id: 'siliconflow', name: '硅基流动 SiliconFlow', protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct', 'Pro/deepseek-ai/DeepSeek-R1'],
    note: '聚合多家开源模型，一个 Key 通用',
  },
  {
    id: 'ollama', name: 'Ollama 本地', protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['qwen2.5:7b', 'llama3.1:8b', 'deepseek-r1:7b'],
    note: '本机跑，不需要 Key（apiKey 随便填），速度取决于显卡',
  },
  {
    id: 'anthropic', name: 'Anthropic Claude', protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    models: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    note: '使用 /messages 协议，与 OpenAI 不兼容，已单独适配',
  },
  {
    id: 'custom', name: '自定义（OpenAI 兼容）', protocol: 'openai',
    baseUrl: '',
    models: [],
    note: '任何兼容 /chat/completions 的服务：填 Base URL 与模型名即可',
  },
];

function getPreset(id) {
  return PRESETS.find((p) => p.id === id) || null;
}

function makeProvider(presetId, name) {
  const preset = getPreset(presetId) || getPreset('custom');
  return {
    id: presetId === 'custom' ? 'custom_' + Date.now().toString(36) : presetId,
    preset: preset.id,
    name: name || preset.name,
    protocol: preset.protocol,
    baseUrl: preset.baseUrl,
    apiKey: '',
    model: (preset.models && preset.models[0]) || '',
  };
}

module.exports = { PRESETS: PRESETS, getPreset: getPreset, makeProvider: makeProvider };
