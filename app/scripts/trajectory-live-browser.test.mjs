import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
import { fixtureOptions, buildPcFixture, serveFixture } from './timeline-fixture-server.mjs';

const options = await fixtureOptions('trajectory-live');
const files = await buildPcFixture(options, 'trajectory-live.browser.tsx', `(${interactionBackendFixture.toString()})();`);
await serveFixture(options, files, { '/': '/pc.html', '/pc': '/pc.html' }, [
  '真实 begin()', '流式思考 +1', '流式正文 +1', '执行阶段', '工具开始', '工具结束', '多工具并行', '工具失败',
  '结束未验证', '失败结束', '请求停止', '确认停止', '迟到回执', '待核对结束', '切到会话 B', '返回会话 A',
  '离开对话页', '返回对话页', '新建对照窗口', '深色主题', '浅色主题', '显示 IDE 探针', '隐藏 IDE 探针',
]);
