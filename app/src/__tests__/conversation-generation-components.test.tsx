import assert from 'node:assert/strict';
import './ssr-css-loader';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createConversationGeneration } from '../api/generation/conversation';
import { saveGenerationEndpoints } from '../api/generation/registry';
import type { GenerationEndpoint } from '../api/generation/types';
import type { TaskArtifact } from '../api/artifacts';
import { getDefaultSystemPrompt } from '../api/agentPrompts';

const { ConversationGenerationReview } = await import('../components/ConversationGenerationReview');
const { GeneratedMediaPreview } = await import('../components/GeneratedMediaPreview');

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
window: { __CODEGHOST_TEST__: true, dispatchEvent: () => true } });
const endpoint: GenerationEndpoint = { id: 'review-price', label: '合成费用组', kind: 'image', shape: 'openai-images',
  baseUrl: 'https://generation.example.test/v1', models: ['fixture-image'], enabled: true, verified: false };
const noop = () => {};
await test('等待生成时显示真实时限和取消计费边界，不伪造进度', () => {
  saveGenerationEndpoints([endpoint]);
  const controller = createConversationGeneration();
  controller.prepare({ prompt: '合成提示词', workspacePath: 'D:/synthetic', mode: 'work', sessionId: 'origin' },
    { key: 'work:origin', prompt: '合成提示词' }, noop, noop);
  const markup = renderToStaticMarkup(createElement(ConversationGenerationReview, { pending: { ...controller.getSnapshot()!, busy: true }, onApprove: noop, onDismiss: noop, onStop: noop }));
  assert.match(markup, /最长等待 10 分钟/); assert.match(markup, /不会自动重复请求/);
  assert.match(markup, /不代表远端取消或免费/); assert.match(markup, /停止等待/);
});
await test('Agent引导与当前对话入口一致，不再要求打开素材工作台', () => {
  const prompt = getDefaultSystemPrompt(); assert.match(prompt, /原对话选择对应生成模型/);
  assert.doesNotMatch(prompt, /＋ → 生成素材/);
});
await test('对话费用卡片明确模型、地址、本次提示词与目录，未审批不展示生成结果', () => {
  for (const priced of [false, true]) {
    saveGenerationEndpoints([{ ...endpoint, pricing: priced ? { currency: 'CNY', amount: 0.5, unit: 'artifact' } : undefined }]);
    const controller = createConversationGeneration();
    controller.prepare({ prompt: '合成提示词', workspacePath: 'D:/synthetic', mode: 'work', sessionId: 'origin' },
      { key: 'work:origin', prompt: '合成提示词' }, noop, noop);
    const pending = controller.getSnapshot()!;
    const markup = renderToStaticMarkup(createElement(ConversationGenerationReview, { pending, onApprove: noop, onDismiss: noop, onStop: noop }));
    assert.match(markup, /fixture-image/); assert.match(markup, /https:\/\/generation.example.test\/v1/);
    assert.match(markup, /仅发送本次提示词，不发送对话历史/); assert.match(markup, /合成提示词/); assert.match(markup, /D:\/synthetic/);
    assert.match(markup, priced ? /CNY 0.5000（非实际账单）/ : /费用未知，可能计费/);
    assert.match(markup, /确认生成（可能计费）/); assert.doesNotMatch(markup, /<img|<video|<audio/);
    const running = renderToStaticMarkup(createElement(ConversationGenerationReview, { pending: { ...pending, busy: true }, onApprove: noop, onDismiss: noop, onStop: noop }));
    assert.match(running, /正在生成/); assert.match(running, /停止等待/); assert.doesNotMatch(running, /确认生成（可能计费）/);
    assert.match(running, /可切换会话，结果仍保存在原对话/);
  }
});
await test('历史素材预览保留尺寸占位，不在服务端同步读取或自动播放', () => {
  for (const preview of ['image', 'audio', 'video'] as const) {
    const artifact: TaskArtifact = { id: preview, kind: 'change', title: preview, status: 'ok', preview, path: 'assets/fixture.' + preview };
    const markup = renderToStaticMarkup(createElement(GeneratedMediaPreview, { artifact, workspacePath: 'D:/synthetic' }));
    assert.match(markup, /滚动到此处查看素材/); assert.match(markup, preview === 'audio' ? /min-height:76px/ : /min-height:272px/);
    assert.doesNotMatch(markup, /autoplay|<img|<video|<audio/);
  }
});
