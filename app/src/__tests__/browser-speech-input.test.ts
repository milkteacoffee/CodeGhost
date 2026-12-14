import assert from 'node:assert/strict';
import test from 'node:test';
import { browserSpeechConstructor, finishBrowserSpeech, recognizeBrowserSpeech, voiceInputErrorMessage,
  type BrowserSpeechRecognizer } from '../api/browserSpeechInput';
import type { InlineVoiceEvent } from '../api/systemVoiceInput';

class SpeechFixture implements BrowserSpeechRecognizer {
  static last: SpeechFixture;
  static fail = false;
  lang = ''; continuous = false; interimResults = false; aborted = 0;
  onstart: BrowserSpeechRecognizer['onstart'] = null;
  onend: BrowserSpeechRecognizer['onend'] = null;
  onerror: BrowserSpeechRecognizer['onerror'] = null;
  onresult: BrowserSpeechRecognizer['onresult'] = null;
  constructor() { SpeechFixture.last = this; }
  start() { if (SpeechFixture.fail) throw Error('network'); this.onstart?.(); }
  stop() { this.onend?.(); }
  abort() { this.aborted++; }
}
test('只检测实际暴露的标准／webkit接口，缺失不假定支持', () => {
  assert.equal(browserSpeechConstructor({}), undefined);
  assert.equal(browserSpeechConstructor({ SpeechRecognition: SpeechFixture }), SpeechFixture);
  assert.equal(browserSpeechConstructor({ webkitSpeechRecognition: SpeechFixture }), SpeechFixture);
});
test('浏览器识别中间结果与最终结果分离，重复最终事件不重复插入，结束清理并拒绝迟到结果', async () => {
  const received: InlineVoiceEvent[] = [];
  const pending = recognizeBrowserSpeech('one', event => received.push(event), SpeechFixture);
  const engine = SpeechFixture.last;
  assert.equal(engine.lang, 'zh-CN'); assert.equal(engine.continuous, true); assert.equal(engine.interimResults, true);
  const emit = engine.onresult!;
  emit({ resultIndex: 0, results: { length: 1, 0: { isFinal: false, 0: { transcript: '中' } } } });
  emit({ resultIndex: 0, results: { length: 1, 0: { isFinal: true, 0: { transcript: '中文' } } } });
  emit({ resultIndex: 0, results: { length: 1, 0: { isFinal: true, 0: { transcript: '中文' } } } });
  assert.equal(finishBrowserSpeech('missing', false), false);
  assert.equal(finishBrowserSpeech('one', false), true); await pending;
  emit({ resultIndex: 1, results: { length: 2, 1: { isFinal: true, 0: { transcript: '迟到' } } } });
  assert.deepEqual(received, [{ kind: 'listening' }, { kind: 'partial', text: '中' }, { kind: 'final', text: '中文' }]);
  assert.equal(engine.onresult, null); assert.equal(engine.aborted, 1);
});
test('取消、无语音、权限错误、启动失败和回调异常均释放本轮设备', async () => {
  let pending = recognizeBrowserSpeech('cancel', () => {}, SpeechFixture);
  await assert.rejects(recognizeBrowserSpeech('duplicate', () => {}, SpeechFixture), /已有/);
  assert.equal(finishBrowserSpeech('cancel', true), true); await pending;
  pending = recognizeBrowserSpeech('empty', () => {}, SpeechFixture); SpeechFixture.last.onend?.();
  await assert.rejects(pending, /no-speech/);
  pending = recognizeBrowserSpeech('denied', () => {}, SpeechFixture); SpeechFixture.last.onerror?.({ error: 'not-allowed' });
  await assert.rejects(pending, /not-allowed/);
  SpeechFixture.fail = true;
  await assert.rejects(recognizeBrowserSpeech('start', () => {}, SpeechFixture), /network/); SpeechFixture.fail = false;
  pending = recognizeBrowserSpeech('callback', event => { if (event.kind === 'final') throw Error('editor changed'); }, SpeechFixture);
  SpeechFixture.last.onresult?.({ resultIndex: 0, results: { length: 1, 0: { isFinal: true, 0: { transcript: 'a' } } } });
  await assert.rejects(pending, /editor changed/);
  await assert.rejects(recognizeBrowserSpeech('start-callback', () => { throw Error('listening callback'); }, SpeechFixture), /listening callback/);
});
test('静默、停止超时与重复停止受限，停止异常仍可重试新会话', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let pending = recognizeBrowserSpeech('timeout', () => {}, SpeechFixture);
  const engine = SpeechFixture.last; engine.stop = () => {};
  context.mock.timers.tick(60_000); finishBrowserSpeech('timeout', false);
  context.mock.timers.tick(5_000); await assert.rejects(pending, /超时/);
  pending = recognizeBrowserSpeech('stop-failed', () => {}, SpeechFixture);
  SpeechFixture.last.stop = () => { throw Error('stop unavailable'); };
  finishBrowserSpeech('stop-failed', false); await assert.rejects(pending, /stop unavailable/);
  pending = recognizeBrowserSpeech('abort-failed', () => {}, SpeechFixture);
  SpeechFixture.last.abort = () => { throw Error('already stopped'); };
  finishBrowserSpeech('abort-failed', true); await pending;
  context.mock.timers.reset();
});
test('用户提示精简且不泄露原始回执，常见错误分别提供检查方向', () => {
  for (const [error, text] of [
    ['not-allowed', '权限'], ['请在Windows设置中开启在线语音识别后重试', '系统语音服务'],
    ['language-not-supported', '语言'], ['audio-capture', '麦克风'], ['no-speech', '未听清'],
    ['network', '网络'], ['timeout', '超时'], ['输入焦点已变化', '输入位置'], ['尚未支持', '不支持'],
    ['long unknown raw stack', '暂不可用'],
  ]) assert.ok(voiceInputErrorMessage(new Error(error)).includes(text));
  assert.equal(voiceInputErrorMessage('raw'), '语音暂不可用，请重试');
});
