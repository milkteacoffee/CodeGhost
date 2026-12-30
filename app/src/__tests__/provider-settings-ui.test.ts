import assert from 'node:assert/strict';
import './ssr-css-loader';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const { BoundedSelect } = await import('../components/BoundedSelect');
const { FAILOVER_TUNING_FIELDS } = await import('../api/failoverTuning');
const { Button } = await import('../components/ui/Button');
const { MODEL_OUTPUT_TYPES } = await import('../api/modelOutputTypes');
const outputControls: Array<{ checked: boolean; onChange: (event: { target: { checked: boolean } }) => void }> = [];
type Control = { id?: string; value?: string | number; onChange?: (event: { target: { value: string } }) => void; onClick?: () => void };
// SSR 中切换模型会重新渲染父组件，每个 id 只保留最终一轮的回调。
const controls = new Map<string, Control>();
const buttons = new Map<string, () => void>();
let selectModel = false;
Object.assign(globalThis, { React: { ...React, createElement: (type: React.ElementType, props: Control | null, ...children: React.ReactNode[]) => {
  if (props) {
    if ((typeof type === 'string' || type === BoundedSelect) && props.id && props.onChange) {
      controls.set(props.id, props);
      if (selectModel && type === BoundedSelect && props.id === 'capability-model') {
        selectModel = false;
        props.onChange({ target: { value: 'second' } });
      }
    }
    if (type === 'input' && (props as any).type === 'checkbox' && props.onChange) outputControls.push(props as any);
    if ((type === 'button' || type === Button) && props.onClick && children.length === 1 && typeof children[0] === 'string') {
      buttons.set(children[0], props.onClick);
    }
  }
  return React.createElement(type, props, ...children);
} } });
const { AdvancedFailoverSettings } = await import('../components/AdvancedFailoverSettings');
const { ModelCapabilitySettings } = await import('../components/ModelCapabilitySettings');
const changes: unknown[] = [];
renderToStaticMarkup(React.createElement(AdvancedFailoverSettings, { value: { requestLimit: 2 }, onChange: value => changes.push(value) }));
for (const [id, control] of controls) {
  if (!id.startsWith('failover-')) continue;
  assert.ok(control.onChange);
  control.onChange({ target: { value: '123' } });
  control.onChange({ target: { value: '' } });
}
const resetFailover = buttons.get('恢复默认切换参数');
assert.ok(resetFailover, '必须捕获真实的恢复默认切换参数按钮');
resetFailover();
assert.deepEqual([...controls.keys()].filter(id => id.startsWith('failover-')).sort(),
  Object.keys(FAILOVER_TUNING_FIELDS).map(key => `failover-${key}`).sort(), '覆盖全部实际参数，不遗漏新增字段');
assert.equal(changes.length, Object.keys(FAILOVER_TUNING_FIELDS).length * 2 + 1);
assert.equal(changes.at(-1), undefined);
controls.clear();
buttons.clear();
changes.length = 0;
selectModel = true;
const modelValue = { primary: { tools: true }, second: { vision: false, contextTokens: 20 } };
const markup = renderToStaticMarkup(React.createElement(ModelCapabilitySettings, { models: ['primary', 'second'],
  value: modelValue,
  catalog: { primary: { tools: false }, second: { vision: true, tools: false, contextTokens: 64000 } },
  onChange: value => changes.push(value) }));
assert.equal(selectModel, false, '必须执行模型选择回调');
assert.equal(controls.get('capability-model')?.value, 'second', '模型选择必须触发 SSR 重新渲染');
assert.equal(changes.length, 0, '切换编辑模型不能修改能力声明');
assert.match(markup, /id="capability-context"[^>]*value="20"/, '手动上下文覆盖优先于目录值');
// 目录回退另在回调检查后渲染，避免覆盖此处捕获的真实编辑回调。
assert.equal((markup.match(/role="combobox"/g) ?? []).length, 5, '能力细项保留五个真实下拉，输出类型统一由模型协议区编辑');
assert.match(markup, /<button[^>]*aria-expanded="false"[^>]*class="settings-disclosure-trigger"[^>]*><span class="cg-setting-glyph" aria-hidden="true"><svg\b.*?<\/svg><\/span><span>模型能做什么<\/span>/, '折叠按钮默认收起且装饰图标不改变可访问名称');
assert.match(markup, /只有明确不支持时，才会排除该模型。/);
assert.match(markup, /模型和当前连接都确认支持后，才直接发送录音/);
for (const [key, label, selected] of [
  ['model', '编辑模型', 'second'],
  ['vision', '接收图片', '不支持'],
  ['tools', '使用工具', '按默认方式处理'],
  ['audioInput', '直接接收录音（MP3/WAV）', '按默认方式处理'],
]) {
  const id = `capability-${key}`;
  assert.ok(markup.includes(`<label for="${id}">${label}</label>`), `${id} 必须关联真实标签`);
  const combobox = markup.match(new RegExp(`<button\\b[^>]*\\bid="${id}"[^>]*>(.*?)</button>`));
  assert.ok(combobox, `必须渲染 ${id} 的真实按钮`);
  assert.match(combobox[0], /role="combobox"/);
  assert.match(combobox[0], /aria-expanded="false"/);
  assert.ok(combobox[1].includes(`<span class="bounded-select-value">${selected}</span>`), `${id} 必须显示选中正文 ${selected}`);
}
for (const key of ['vision', 'tools', 'audioInput'] as const) {
  const control = controls.get(`capability-${key}`);
  assert.ok(control?.onChange, `必须捕获 ${key} 的组件级 onChange`);
  assert.equal(control.value, key === 'vision' ? 'false' : '');
  for (const [value, expected] of [['', undefined], ['true', true], ['false', false], ['65536', false]] as const) {
    const count: number = changes.length;
    control.onChange({ target: { value } });
    assert.equal(changes.length, count + 1, `${key}=${value} 必须触发一次回调`);
    assert.deepEqual(changes.at(-1), { ...modelValue, second: { ...modelValue.second, [key]: expected } });
  }
}
assert.match(markup, /输入 Token 数设置单次上限；Token 是模型计算文字用量的单位，不等于普通字数。/);
const context = controls.get('capability-context');
assert.ok(context?.onChange, '必须捕获上下文窗口输入回调');
assert.equal(context.value, '20');
for (const [value, expected] of [['', undefined], ['65536', 65536], ['128K', 128000], ['1M', 1000000]] as const) {
  const count: number = changes.length;
  context.onChange({ target: { value } });
  assert.equal(changes.length, count + 1);
  assert.deepEqual(changes.at(-1), { ...modelValue, second: { ...modelValue.second, contextTokens: expected } });
}
for (const value of ['true', 'false', '-1', '0', 'bad']) {
  const count = changes.length;
  context.onChange({ target: { value } });
  assert.equal(changes.length, count, '无效上下文保留在输入层，不持久化 NaN 或非法值');
}
const resetCapabilities = buttons.get('恢复默认设置');
assert.ok(resetCapabilities, '必须捕获真实的恢复默认设置按钮，不能点击下拉触发器');
resetCapabilities();
assert.equal(changes.length, 17);
assert.deepEqual(changes.at(-1), { primary: modelValue.primary, second: {} });
renderToStaticMarkup(React.createElement(ModelCapabilitySettings, { models: ['second'],
  value: { second: { outputType: 'video', tools: true } }, catalog: {}, onChange: value => changes.push(value) }));
buttons.get('恢复默认设置')!();
assert.deepEqual(changes.at(-1), { second: { outputType: 'video' } });
const inferredMarkup = renderToStaticMarkup(React.createElement(ModelCapabilitySettings, { models: ['second'],
  value: {}, catalog: { second: { contextTokens: 64000 } }, onChange: () => undefined }));
assert.match(inferredMarkup, /id="capability-context"[^>]*value="64000"/, '未覆盖时显示模型目录上下文');
const { ModelGenerationSettings } = await import('../components/ModelGenerationSettings');
outputControls.length = 0;
const generationChanges: unknown[] = [];
const generationValue = { second: { synthetic: true } };
renderToStaticMarkup(React.createElement(ModelGenerationSettings, { providerId: 'fixture', models: ['second'], advanced: true,
  baseUrl: 'https://fixture.example.test/v1', capabilities: modelValue, catalog: {}, endpoints: [], value: generationValue as any,
  onChange: value => generationChanges.push(value), onCapabilitiesChange: value => changes.push(value) }));
assert.equal(outputControls.length, MODEL_OUTPUT_TYPES.length, '全部输出能力均有真实多选回调');
for (const [index, type] of MODEL_OUTPUT_TYPES.entries()) {
  const output = outputControls[index];
  assert.equal(output.checked, type === 'text');
  for (const checked of [true, false]) {
    const count = changes.length;
    output.onChange({ target: { checked } });
    const types = MODEL_OUTPUT_TYPES.filter(item => item === type ? checked : item === 'text');
    assert.equal(changes.length, count + 1);
    assert.deepEqual(changes.at(-1), { ...modelValue, second: { ...modelValue.second,
      outputType: undefined, outputTypes: types.length ? types : undefined } });
    assert.deepEqual(generationChanges.at(-1), {}, '输出能力变化必须移除不兼容的旧生成草稿');
  }
}
const resetOutput = buttons.get('恢复自动识别');
assert.ok(resetOutput, '必须捕获真实恢复自动识别按钮');
resetOutput();
assert.deepEqual(changes.at(-1), { ...modelValue, second: { ...modelValue.second, outputType: undefined, outputTypes: undefined } });
assert.deepEqual(generationChanges.at(-1), {});
assert.ok(changes.some(value => typeof value === 'object' && value !== null && 'second' in value));
assert.match(renderToStaticMarkup(React.createElement(ModelCapabilitySettings, { models: [], value: {}, catalog: {}, onChange: () => undefined })), /请先选择模型/);
console.log('PASS 高级参数与能力编辑真实React渲染、三态输入、模型切换及恢复默认回调');
