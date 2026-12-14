import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { translateReasoningLocally } from '../api/localReasoningTranslation';
import { workspaceDeliveryIntent } from '../api/taskDelivery';

const invoke = createPersistentKvFixture(async command => command === 'get_api_key' ? 'synthetic-test-model' : null);
Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke } } });
const { getReasoningLanguage, setReasoningLanguage } = await import('../api/reasoningLanguage');
const { hydratePersistentKv } = await import('../api/persistentKv');
const { runAgent } = await import('../api/agent');
const { DEFAULT_LOCALE_ENHANCEMENT_CONFIG } = await import('../api/localeEnhancement');

test('任务只发送原有请求，DeepSeek 收到选定语言且原文正常读取', async () => {
  await hydratePersistentKv();
  assert.equal(getReasoningLanguage(), 'zh-Hans');
  setReasoningLanguage('ja');
  assert.equal(getReasoningLanguage(), 'ja');
  const original = globalThis.fetch;
  const bodies: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  try {
    globalThis.fetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      const delta = { reasoning_content: 'Provider supplied English.', content: '回答です。' };
      return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
    };
    const reply = await runAgent('请回复一句话', { providerId: 'deepseek', model: 'deepseek-v3.2',
      apiKey: 'synthetic', mode: 'fullauto', localeEnhancement: { ...DEFAULT_LOCALE_ENHANCEMENT_CONFIG, profile: 'off' } });
    assert.equal(bodies.length, 1);
    const prompt = bodies[0].messages.find(message => message.role === 'system')?.content || '';
    assert.equal(prompt.match(/供用户查看的简短思考摘要/g)?.length, 1);
    assert.match(prompt, /使用日本語/);
    assert.ok(!bodies[0].messages.some(message => message.role === 'latest_reminder'));
    assert.match(reply.text, /回答です/);
    assert.match(reply.thinking ?? '', /Provider supplied English/);
  } finally {
    globalThis.fetch = original;
    setReasoningLanguage('zh-Hans');
  }
});

test('本机翻译仅使用已就绪语言包，保留代码、命令和路径原样', async () => {
  const source = 'This is a paragraph about a model response.';
  const literals = '\n\n```js\nThis line resembles ordinary English.\n\nThis line is still part of code.\n```\n\nsrc/demo.ts\n\ngit status --short';
  let translateCalls = 0;
  const runtime = {
    LanguageDetector: {
      availability: async () => 'available' as const,
      create: async () => ({ detect: async () => [{ detectedLanguage: 'en', confidence: 1 }], destroy() {} }),
    },
    Translator: {
      availability: async () => 'available' as const,
      create: async () => ({
        translate: async (value: string) => { assert.equal(value, source); translateCalls++; return '这是一段模型回复。'; },
        destroy() {},
      }),
    },
  };
  const signal = new AbortController().signal;
  assert.equal(await translateReasoningLocally(source + literals, 'zh-Hans', signal, runtime), '这是一段模型回复。' + literals);
  assert.equal(await translateReasoningLocally(source, 'auto', signal, runtime), undefined);
  assert.equal(await translateReasoningLocally(source, 'zh-Hans', signal, {
    ...runtime, Translator: { ...runtime.Translator, availability: async () => 'downloadable' },
  }), undefined);
  assert.equal(translateCalls, 1);
});

test('阅读和审查不要求交付文件，明确要求修改或写报告时需要交付', () => {
  assert.equal(workspaceDeliveryIntent('阅读这个项目，主要围绕相关的 skill 或者模块，并分析现有实现'), false);
  assert.equal(workspaceDeliveryIntent('Read the project and explain the implementation gaps'), false);
  assert.equal(workspaceDeliveryIntent('阅读这个项目，然后修改鉴权模块'), true);
  assert.equal(workspaceDeliveryIntent('审查登录流程，写一份设计文档到项目里'), true);
});
