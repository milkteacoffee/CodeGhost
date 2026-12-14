import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';

test('真实历史与事实组件可渲染，候选须逐次确认，原文读取入口和边界说明可见（SSR，非浏览器验收）', async () => {
  const app = fileURLToPath(new URL('../', import.meta.url));
  const server = await createServer({ root: app, configFile: false, envDir: false, plugins: [react()],
    resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
    server: { middlewareMode: true, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  try {
    const { ProjectHistorySettings } = await server.ssrLoadModule('/src/components/ProjectHistorySettings.tsx');
    const { HistoryPage } = await server.ssrLoadModule('/src/components/HistoryPage.tsx');
    const session = { id: 'fixture', title: '合成项目', status: 'done', workspacePath: 'D:/fixture', messages: [] };
    const render = props => renderToStaticMarkup(React.createElement(ProjectHistorySettings, props));
    const html = render({ workspacePath: session.workspacePath, session });
    for (const text of ['完整历史检索', '当前会话', '当前项目所有会话', '项目事实版本库', '确认此版本生效', '确认停用', '确认删除（保留历史）']) {
      assert.ok(html.includes(text), '真实组件缺少入口：' + text);
    }
    assert.match(html, /disabled="">确认此版本生效/);
    assert.ok(html.includes('候选不会替换当前生效版本'));
    assert.ok(render({ workspacePath: '', session }).includes('选择项目文件夹后'));
    const history = renderToStaticMarkup(React.createElement(HistoryPage, { session,
      reference: { sessionId: 'fixture', page: 'a'.repeat(64), digest: 'b'.repeat(64), index: 0, position: 64 }, onLoaded() {} }));
    assert.ok(history.includes('载入第 65 条起的较早记录'));
    assert.ok(history.includes('最多64条'));
  } finally { await server.close(); }
});
