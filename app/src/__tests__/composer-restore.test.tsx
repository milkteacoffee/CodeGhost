import './ssr-css-loader';
import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { composerContextView } from '../lib/composerContext';
import { ComposerContextGauge } from '../components/ComposerContextGauge';
import { ModelReasoningOptions } from '../components/ModelReasoningOptions';
import { ModelReasoningControls } from '../components/ModelReasoningControls';
Object.assign(globalThis, { React });

test('共享上下文圆环区分未知、零、边界和超限，非法计量不渲染比例', () => {
  for (const value of [undefined, -1, .5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.deepEqual(composerContextView(value, 100), { level: 'unknown', percent: undefined });
    assert.deepEqual(composerContextView(0, value), { level: 'unknown', percent: undefined });
  }
  assert.deepEqual(composerContextView(0, 0), { level: 'unknown', percent: undefined });
  for (const [total, level, percent] of [[0, 'normal', 0], [79, 'normal', 79], [80, 'warning', 80], [95, 'critical', 95], [130, 'critical', 100]] as const) {
    assert.deepEqual(composerContextView(total, 100), { level, percent });
    assert.match(renderToStaticMarkup(<ComposerContextGauge label="真实计量" percent={percent} />), new RegExp(`aria-valuenow="${percent}"`));
  }
  assert.doesNotMatch(renderToStaticMarkup(<ComposerContextGauge label="尚未测量" />), /aria-valuenow/);
});

test('菜单保留默认、真实档位、开关和能力说明，原始英文协议不变', () => {
  const onChange = () => assert.fail('静态渲染不应修改配置');
  const capability = { kind: 'effort', levels: ['low', 'high'], canDisable: true, defaultLevel: 'high' };
  const html = renderToStaticMarkup(<ModelReasoningOptions capability={capability} value="high" defaults onChange={onChange} />);
  assert.match(html, /默认思考/); assert.match(html, /高思考/); assert.doesNotMatch(html, /最高/);
  assert.match(html, /role="switch"/); assert.match(html, /aria-checked="true"/);
  const english = renderToStaticMarkup(<ModelReasoningOptions capability={{ ...capability, kind: 'toggle' }} value="off" english onChange={onChange} />);
  assert.match(english, /On \/ off/); assert.match(english, /aria-checked="false"/);
  const unknown = renderToStaticMarkup(<ModelReasoningOptions capability={{ ...capability, kind: 'unknown' }} value="" onChange={onChange} onConfigure={onChange} />);
  assert.match(unknown, /跟随模型默认/); assert.match(unknown, /配置思考/); assert.doesNotMatch(unknown, /role="switch"/);
  const fixed = renderToStaticMarkup(<ModelReasoningControls capability={{ kind: 'effort', canDisable: false, levels: ['高'], defaultLevel: '高' }} thinking={false} power="高" disabled onChange={onChange} />);
  assert.match(fixed, /disabled/); assert.match(fixed, /aria-pressed="true"/); assert.match(fixed, /不可关闭/);
});
