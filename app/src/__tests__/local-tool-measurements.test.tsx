import assert from 'node:assert/strict';
import './ssr-css-loader';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { createLocalToolMeasurements } from '../api/localToolMeasurements';
import { measurementActivities } from '../api/localToolMeasurementSummary';
import { annotationEvent, finishEvent, journalOf, measurementFixture, startEvent } from './local-tool-measurement.fixture';
import { deferred } from './local-tool-maintenance.fixture';
const { LocalToolMeasurements } = await import('../components/LocalToolMeasurements');
const { LocalToolMeasurementAnnotation } = await import('../components/LocalToolMeasurementAnnotation');

test('controller preserves revisions, validates period and consent, exports only exact reviewed snapshot', async () => {
  const setup = measurementFixture(journalOf(startEvent(), finishEvent())); const controller = setup.controller;
  let changes = 0; const stop = controller.subscribe(() => { changes += 1; });
  await controller.refresh(); assert.equal(controller.getSnapshot().summary?.total.activities, 1);
  controller.setPeriod({ from: 100, to: 1000 }); assert.equal(controller.getSnapshot().period.from, 100);
  controller.setPeriod({ from: 200, to: 100 }); assert.match(controller.getSnapshot().error, /UTC/);
  assert.equal(controller.getSnapshot().period.from, 100);
  await controller.annotate('activity-1', annotationEvent(), null);
  const original = setup.getJournal().events.find(event => event.kind === 'annotation')!;
  setup.fixture.now = 1100;
  await controller.annotate('activity-1', annotationEvent({ humanMinutes: 9, correctness: 'incorrect' }), original.id);
  assert.equal(setup.getJournal().events.filter(event => event.kind === 'annotation').length, 2);
  await controller.annotate('activity-1', annotationEvent({ humanMinutes: -1 }), original.id); assert.ok(controller.getSnapshot().error);
  await controller.annotate('activity-1', annotationEvent(), null); assert.ok(controller.getSnapshot().error);
  await controller.reviewExport(); const reviewed = controller.getSnapshot().exportReview;
  assert.ok(reviewed); await controller.export(reviewed, false); assert.equal(setup.fixture.exported.length, 0);
  await controller.reviewExport(); await controller.export('different', true); assert.equal(setup.fixture.exported.length, 0);
  await controller.reviewExport(); await controller.export(controller.getSnapshot().exportReview, true);
  assert.equal(setup.fixture.exported.length, 1); assert.match(controller.getSnapshot().notice, /SHA-256/);
  setup.fixture.cancelled = true; await controller.reviewExport(); await controller.export(controller.getSnapshot().exportReview, true);
  assert.match(controller.getSnapshot().notice, /取消导出/);
  setup.fixture.failExport = true; await controller.reviewExport(); await controller.export(controller.getSnapshot().exportReview, true);
  assert.match(controller.getSnapshot().error, /export failure/);
  assert.ok(changes > 0); stop(); controller.dispose();
  const before = controller.getSnapshot(); controller.setPeriod({ from: 0, to: 1 }); await controller.refresh(); assert.equal(controller.getSnapshot(), before);
});
test('read corruption does not reset data, duplicate in-flight actions do not race and disposed responses are ignored', async () => {
  const setup = measurementFixture(journalOf(startEvent(), finishEvent())); await setup.controller.refresh();
  setup.setRaw('{broken'); await setup.controller.refresh(); assert.ok(setup.controller.getSnapshot().error);
  assert.equal(setup.controller.getSnapshot().journal.events.length, 2);
  setup.setRaw(null); await setup.controller.reviewExport(); const wait = deferred<void>(); setup.fixture.gate = wait.promise;
  const pending = setup.controller.export(setup.controller.getSnapshot().exportReview, true);
  const snapshot = setup.controller.getSnapshot(); setup.controller.setPeriod({ from: 1, to: 2 }); await setup.controller.refresh();
  assert.equal(setup.controller.getSnapshot(), snapshot);
  setup.controller.dispose(); wait.resolve(); await pending; assert.equal(setup.controller.getSnapshot(), snapshot);
});
test('UI shows honest no-success/unknown/failed and latest sourced annotations instead of green engine claims', async () => {
  const setup = measurementFixture(journalOf(startEvent(), finishEvent({ status: 'failed' }), annotationEvent({ correctness: 'incorrect', independence: 'takeover' })));
  await setup.controller.refresh();
  const html = renderToStaticMarkup(createElement(LocalToolMeasurements, { controller: setup.controller, onClose: () => undefined }));
  for (const text of ['长期复用度量', '首次制作', '规则维护', '无成功结果', '运行失败', '未执行 8 人/四周', '生成完整脱敏预览', '来源', '窗口墙钟']) assert.ok(html.includes(text), text);
  await setup.controller.reviewExport();
  const preview = renderToStaticMarkup(createElement(LocalToolMeasurements, { controller: setup.controller, onClose: () => undefined }));
  assert.ok(preview.includes('将写入文件的全部 JSON')); assert.ok(preview.includes('选择新空目录并导出'));
  const activity = measurementActivities(setup.getJournal())[0];
  const annotation = renderToStaticMarkup(createElement(LocalToolMeasurementAnnotation, { activity, controller: setup.controller, disabled: false }));
  assert.ok(annotation.includes('PRIVATE_ACTOR'));
  // Radix mounts option text in the browser. project-fact-browser checks the selected label.
  assert.match(annotation, /标注来源<button[^>]+role="combobox"/);
  assert.equal(activity.annotation?.source, 'observerRecord');
  const other = { ...activity, annotation: annotationEvent({ modelBasis: 'invoice', modelCny: 0, otherBasis: 'estimate', otherCny: 1 }) };
  const amounts = renderToStaticMarkup(createElement(LocalToolMeasurementAnnotation, { activity: other, controller: setup.controller, disabled: true }));
  assert.ok(amounts.includes('本次全部模型费（元）')); assert.ok(amounts.includes('其他直接费用（元）'));
});
test('UI renders empty, complete actual and incomplete/estimated costs distinctly', async () => {
  const empty = measurementFixture(); await empty.controller.refresh();
  assert.ok(renderToStaticMarkup(createElement(LocalToolMeasurements, { controller: empty.controller, onClose: () => undefined })).includes('所选期间暂无记录'));
  for (const patch of [{}, { otherBasis: 'unknown' as const, otherCny: null }, { otherBasis: 'estimate' as const, otherCny: 0 }]) {
    const setup = measurementFixture(journalOf(startEvent(), finishEvent(), annotationEvent(patch))); await setup.controller.refresh();
    const html = renderToStaticMarkup(createElement(LocalToolMeasurements, { controller: setup.controller, onClose: () => undefined }));
    assert.ok(html.includes('每次独立正确复用')); assert.ok(!html.includes('无成功结果'));
  }
});
test('default annotation id remains unique and sourced with an explicitly isolated store', async () => {
  const setup = measurementFixture(journalOf(startEvent(), finishEvent()));
  const controller = createLocalToolMeasurements({ store: setup.store });
  await controller.annotate('activity-1', annotationEvent(), null);
  assert.equal(setup.getJournal().events.filter(event => event.kind === 'annotation').length, 1);
  controller.dispose();
});

test('UI separates monotonic elapsed time from wall-clock dates and discloses old timing limits', async () => {
  const setup = measurementFixture(journalOf(startEvent(), finishEvent()));
  await setup.controller.refresh();
  const html = renderToStaticMarkup(createElement(LocalToolMeasurements,
    { controller: setup.controller, onClose: () => undefined }));
  for (const text of ['观察历时', '进程单调时钟', '不是人工工时', '记录时刻不倒退',
    '旧耗时不重算', '不保证跨休眠或重启计时', '按活动开始时间归属 UTC']) {
    assert.ok(html.includes(text), text);
  }
});
