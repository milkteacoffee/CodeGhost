// CodeGhost · 可配置模型供应商目录
// 目录状态只描述“支持”，不代表用户已配置或接口已连通。
import type { Provider } from './types';

export const PROVIDERS: Provider[] = [
  {
    id: 'anthropic', grp: '海外官方', name: 'Anthropic', type: 'official', on: false, icon: 'pv-anthropic', color: '#D97757', protocol: 'anthropic',
    desc: 'Claude 官方接口。适合代码生成、复杂推理与长文本任务。', base: 'https://api.anthropic.com/v1', endpoint: 'https://api.anthropic.com/v1/messages', consoleUrl: 'https://console.anthropic.com/settings/keys',
    models: ['Claude Sonnet 4.5', 'Claude Opus 4.1', 'Claude Haiku 4'], codingPrefer: [/^claude.*(?:sonnet|opus)/i], economyPrefer: [/haiku/i], flagshipModel: 'Claude Sonnet 4.5',
  },
  {
    id: 'openai', grp: '海外官方', name: 'OpenAI', type: 'official', on: false, icon: 'pv-openai', color: '#10A37F', protocol: 'openai',
    desc: 'OpenAI 官方接口。支持 GPT 与 Codex 系列模型。', base: 'https://api.openai.com/v1', endpoint: 'https://api.openai.com/v1/chat/completions', consoleUrl: 'https://platform.openai.com/api-keys',
    models: ['GPT-5', 'GPT-5 Codex', 'GPT-4.1', 'o4-mini'], codingPrefer: [/codex/i, /^gpt-5(?:$|-codex)/i, /^gpt-4\.1(?:$|[-.])/i], economyPrefer: [/(?:^|[-/_.])mini(?=$|[-/_.])/i, /nano/i], flagshipModel: 'GPT-5 Codex',
  },
  {
    id: 'gemini', grp: '海外官方', name: 'Google Gemini', type: 'official', on: false, icon: 'pv-gemini', color: '#8AB4F8', protocol: 'openai',
    desc: 'Gemini 官方接口，通过 OpenAI 兼容协议接入。', base: 'https://generativelanguage.googleapis.com/v1beta/openai', endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', consoleUrl: 'https://aistudio.google.com/app/apikey',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'], codingPrefer: [/gemini.*pro/i], economyPrefer: [/flash/i], flagshipModel: 'gemini-2.5-pro',
  },
  {
    id: 'deepseek', grp: '中国官方', name: 'DeepSeek 深度求索', type: 'official', on: false, icon: 'pv-deepseek', color: '#6E8BFF', protocol: 'openai',
    desc: 'DeepSeek 官方接口，代码与推理性价比突出。', base: 'https://api.deepseek.com', endpoint: 'https://api.deepseek.com/chat/completions', consoleUrl: 'https://platform.deepseek.com/api_keys',
    models: ['DeepSeek V3.2', 'DeepSeek R2'], codingPrefer: [/coder/i, /deepseek.*(?:reasoner|r[12]|v[23])/i], economyPrefer: [/lite/i, /(?:^|[-/_.])mini(?=$|[-/_.])/i, /flash/i], flagshipModel: 'DeepSeek R2',
  },
  {
    id: 'kimi', grp: '中国官方', name: '月之暗面 Kimi', type: 'official', on: false, icon: 'pv-kimi', color: '#6B73FF', protocol: 'openai',
    desc: 'Kimi 官方接口，适合长上下文与中文开发任务。', base: 'https://api.moonshot.cn/v1', endpoint: 'https://api.moonshot.cn/v1/chat/completions', consoleUrl: 'https://platform.moonshot.cn/console/api-keys',
    models: ['Kimi K2', 'Kimi k1.5'], codingPrefer: [/kimi.*(?:k2|thinking)/i], economyPrefer: [/lite/i, /(?:^|[-/_.])mini(?=$|[-/_.])/i, /flash/i],
  },
  {
    id: 'qwen', grp: '中国官方', name: '阿里云百炼 · 通义千问', type: 'official', on: false, icon: 'pv-qwen', color: '#5B8FF9', protocol: 'openai',
    desc: '阿里云百炼兼容接口，支持按量计费、Coding Plan 与 Token Plan。', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', consoleUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
    models: ['qwen3.7-plus', 'qwen3.6-plus', 'kimi-k2.5', 'glm-5', 'MiniMax-M2.5', 'qwen3.5-plus', 'qwen3-max-2026-01-23', 'qwen3-coder-next', 'qwen3-coder-plus', 'glm-4.7'], codingPrefer: [/coder/i, /^qwen3.*plus/i], economyPrefer: [/^qwen.*flash/i, /^qwen.*turbo/i, /^qwen.*mini/i, /^qwen.*lite/i], flagshipModel: 'qwen3.7-plus',
  },
  {
    id: 'zhipu', grp: '中国官方', name: '智谱 AI', type: 'official', on: false, icon: 'pv-zhipu', color: '#4F7CFF', protocol: 'openai',
    desc: 'GLM 系列官方接口，中文理解与工具调用能力完善。', base: 'https://open.bigmodel.cn/api/paas/v4', endpoint: 'https://open.bigmodel.cn/api/paas/v4/chat/completions', consoleUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    models: ['GLM-4.6', 'GLM-4.5-Air', 'CodeGeeX-4'], codingPrefer: [/codegeex|glm.*(?:code|coding)/i, /glm.*(?:pro|plus)/i], economyPrefer: [/air/i, /lite/i, /flash/i],
  },
  {
    id: 'doubao', grp: '中国官方', name: '火山方舟 · 豆包', type: 'official', on: false, icon: 'pv-doubao', color: '#5B8CFF', protocol: 'openai',
    desc: '火山方舟兼容接口。请在控制台创建 Endpoint 后填写模型 ID。', base: 'https://ark.cn-beijing.volces.com/api/v3', endpoint: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions', consoleUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
    models: ['Doubao-Pro', 'Doubao-Seed-Code'], codingPrefer: [/seed.*code|code.*seed/i, /doubao.*pro/i], economyPrefer: [/lite/i, /flash/i, /(?:^|[-/_.])mini(?=$|[-/_.])/i],
  },
  {
    id: 'minimax', grp: '中国官方', name: 'MiniMax', type: 'official', on: false, icon: 'pv-minimax', color: '#A78BFA', protocol: 'openai',
    desc: 'MiniMax 官方接口，支持文本与多模态模型。', base: 'https://api.minimax.chat/v1', endpoint: 'https://api.minimax.chat/v1/text/chatcompletion_v2', consoleUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
    models: ['MiniMax-Text-01', 'abab6.5s'], codingPrefer: [/minimax.*(?:text|m2)/i], economyPrefer: [/abab.*s/i, /lite/i, /(?:^|[-/_.])mini(?=$|[-/_.])/i],
  },
  {
    id: 'baidu', grp: '中国官方', name: '百度智能云 · 千帆', type: 'official', on: false, icon: 'pv-baidu', color: '#3B82F6', protocol: 'openai',
    desc: '百度千帆兼容接口，支持文心与平台聚合模型。', base: 'https://qianfan.baidubce.com/v2', endpoint: 'https://qianfan.baidubce.com/v2/chat/completions', consoleUrl: 'https://console.bce.baidu.com/qianfan/ais/console/apiKey',
    models: ['ernie-4.5-turbo', 'ernie-lite-pro-128k'], codingPrefer: [/ernie.*(?:4\.5|turbo|pro)/i], economyPrefer: [/lite/i, /flash/i],
  },
  {
    id: 'hunyuan', grp: '中国官方', name: '腾讯混元', type: 'official', on: false, icon: 'pv-hunyuan', color: '#5B8FF9', protocol: 'openai',
    desc: '腾讯混元 OpenAI 兼容接口，适合中文内容和企业场景。', base: 'https://api.hunyuan.cloud.tencent.com/v1', endpoint: 'https://api.hunyuan.cloud.tencent.com/v1/chat/completions', consoleUrl: 'https://console.cloud.tencent.com/hunyuan/start',
    models: ['hunyuan-turbo', 'hunyuan-pro'], codingPrefer: [/hunyuan.*(?:pro|code)/i], economyPrefer: [/lite/i, /flash/i, /(?:^|[-/_.])mini(?=$|[-/_.])/i],
  },
  {
    id: 'spark', grp: '中国官方', name: '讯飞星火', type: 'official', on: false, icon: 'pv-spark', color: '#4DA3FF', protocol: 'openai',
    desc: '讯飞星火开放平台接口，支持中文与语音相关场景。', base: 'https://spark-api-open.xf-yun.com/v1', endpoint: 'https://spark-api-open.xf-yun.com/v1/chat/completions', consoleUrl: 'https://console.xfyun.cn/services/bm35',
    models: ['generalv3.5', 'max-32k', '4.0Ultra'], codingPrefer: [/ultra/i, /max/i], economyPrefer: [/lite/i, /flash/i],
  },
  {
    id: 'yi', grp: '中国官方', name: '零一万物 · Yi', type: 'official', on: false, icon: 'pv-yi', color: '#7C83FD', protocol: 'openai',
    desc: '零一万物官方兼容接口。', base: 'https://api.lingyiwanwu.com/v1', endpoint: 'https://api.lingyiwanwu.com/v1/chat/completions', consoleUrl: 'https://platform.lingyiwanwu.com/apikeys',
    models: ['yi-large', 'yi-lightning'], codingPrefer: [/yi.*(?:large|reasoner)/i], economyPrefer: [/lightning/i, /light/i, /flash/i],
  },
  {
    id: 'baichuan', grp: '中国官方', name: '百川智能', type: 'official', on: false, icon: 'pv-baichuan', color: '#4F8CFF', protocol: 'openai',
    desc: '百川智能官方兼容接口。', base: 'https://api.baichuan-ai.com/v1', endpoint: 'https://api.baichuan-ai.com/v1/chat/completions', consoleUrl: 'https://platform.baichuan-ai.com/console/apikey',
    models: ['Baichuan4-Turbo', 'Baichuan4-Air'], codingPrefer: [/baichuan4.*turbo/i], economyPrefer: [/air/i, /lite/i],
  },
  {
    id: 'stepfun', grp: '中国官方', name: '阶跃星辰', type: 'official', on: false, icon: 'pv-stepfun', color: '#00A6A6', protocol: 'openai',
    desc: '阶跃星辰官方 OpenAI 兼容接口，模型 ID 以官方控制台当前目录为准。', base: 'https://api.stepfun.com/v1', endpoint: 'https://api.stepfun.com/v1/chat/completions', consoleUrl: 'https://platform.stepfun.com/',
    models: [], codingPrefer: [], economyPrefer: [],
  },
  {
    id: 'openrouter', grp: '聚合平台', name: 'OpenRouter', type: 'relay', on: false, icon: 'pv-relay', color: '#B8C1D9', protocol: 'openai',
    desc: '聚合海外模型的统一 OpenAI 兼容接口。', base: 'https://openrouter.ai/api/v1', endpoint: 'https://openrouter.ai/api/v1/chat/completions', consoleUrl: 'https://openrouter.ai/settings/keys',
    models: ['anthropic/claude-sonnet-4.5', 'openai/gpt-5', 'google/gemini-2.5-pro'], codingPrefer: [/codex|coder/i, /claude.*(?:sonnet|opus)/i, /gpt-5/i], economyPrefer: [/haiku|flash|lite|air|nano/i, /(?:^|[-/_.])mini(?=$|[-/_.])/i],
  },
  {
    id: 'siliconflow', grp: '聚合平台', name: '硅基流动', type: 'relay', on: false, icon: 'pv-siliconflow', color: '#7C5CFC', protocol: 'openai',
    desc: '国内模型推理聚合平台，支持 DeepSeek、Qwen、GLM 等。', base: 'https://api.siliconflow.cn/v1', endpoint: 'https://api.siliconflow.cn/v1/chat/completions', consoleUrl: 'https://cloud.siliconflow.cn/account/ak',
    models: ['deepseek-ai/DeepSeek-V3.2', 'Qwen/Qwen3-Coder'], codingPrefer: [/coder/i, /deepseek.*(?:v|r)/i], economyPrefer: [/lite|flash|air/i, /(?:^|[-/_.])mini(?=$|[-/_.])/i],
  },
  {
    id: 'modelscope', grp: '聚合平台', name: '魔搭 ModelScope', type: 'relay', on: false, icon: 'pv-modelscope', color: '#35A7FF', protocol: 'openai',
    desc: '模型社区推理服务，使用兼容 OpenAI 的推理地址。', base: 'https://api-inference.modelscope.cn/v1', endpoint: 'https://api-inference.modelscope.cn/v1/chat/completions', consoleUrl: 'https://modelscope.cn/my/myaccesstoken',
    models: ['Qwen/Qwen3-Coder-480B-A35B-Instruct', 'deepseek-ai/DeepSeek-V3.2'], codingPrefer: [/coder/i, /deepseek.*(?:v|r)/i], economyPrefer: [/lite|flash/i, /(?:^|[-/_.])mini(?=$|[-/_.])/i],
  },
  {
    id: 'huggingface', grp: '聚合平台', name: 'Hugging Face', type: 'relay', on: false, icon: 'pv-huggingface', color: '#FFD21E', protocol: 'openai',
    desc: '通过 Router 访问 Hugging Face 推理服务。', base: 'https://router.huggingface.co/v1', endpoint: 'https://router.huggingface.co/v1/chat/completions', consoleUrl: 'https://huggingface.co/settings/tokens',
    models: ['meta-llama/Llama-3.3-70B-Instruct', 'Qwen/Qwen2.5-Coder-32B-Instruct'], codingPrefer: [/coder|code/i], economyPrefer: [/small|lite/i, /(?:^|[-/_.])mini(?=$|[-/_.])/i],
  },
  {
    id: 'oneapi', grp: '自定义网关', name: 'OneAPI / NewAPI', type: 'relay', on: false, icon: 'pv-relay', color: '#8B95A8', protocol: 'openai',
    desc: '自建网关或企业代理，填写完整 Base URL 和模型名称即可。', base: '', endpoint: '', consoleUrl: '',
    models: ['自定义模型名称'], codingPrefer: [/coder|codex|codegeex/i, /claude.*(?:sonnet|opus)/i, /^qwen3.*plus/i], economyPrefer: [/flash/i, /(?:^|[-/_.])mini(?=$|[-/_.])/i, /haiku/i, /air/i, /lite/i],
  },
  {
    id: 'ollama', grp: '本地', name: 'Ollama', type: 'local', on: false, icon: 'pv-relay', color: '#8B95A8', protocol: 'openai',
    desc: '连接本机 Ollama，使用已安装的模型。', models: [], codingPrefer: [], economyPrefer: [],
  },
  ...[
    ['lmstudio', 'LM Studio'], ['llamacpp', 'llama.cpp'], ['vllm', 'vLLM'], ['local-openai', '自定义兼容服务'],
  ].map(([id, name]): Provider => ({ id, name, grp: '本地', type: 'local', on: false, icon: 'pv-relay',
    color: '#8B95A8', protocol: 'openai', desc: '连接本机 OpenAI 兼容模型服务。', models: [], codingPrefer: [], economyPrefer: [] })),
];

export const PROVIDER_RATES: Record<string, string[]> = {};
export const PROVIDER_ENDPOINTS: Record<string, string> = Object.fromEntries(
  PROVIDERS.filter((provider) => provider.endpoint).map((provider) => [provider.id, provider.endpoint as string]),
);

export function providerById(id: string): Provider {
  const provider = PROVIDERS.find((item) => item.id === id);
  if (provider) return provider;
  if (id.startsWith('oneapi-')) {
    const template = PROVIDERS.find((item) => item.id === 'oneapi')!;
    return { ...template, id };
  }
  return PROVIDERS[0];
}
