import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scriptRunHint } from '../src/api/taskCompletion.ts';
import { scriptRuntimeFor, scriptRuntimeNotice, projectNodeRuntimeNotice, checkProjectNodeRuntime, checkScriptRuntime } from '../src/api/scriptRuntime.ts';

test('Python 脚本说明用新手可理解的免费工具文案', () => {
  assert.match(scriptRunHint('工具.py'), /Python（一个免费工具）/);
  assert.match(scriptRunHint('工具.py'), /完整便携包随附.*无需另外安装/);
});
test('Node 脚本说明用新手可理解的免费工具文案', () => {
  assert.match(scriptRunHint('main.mjs'), /Node\.js（一个免费工具）/);
  assert.match(scriptRunHint('main.mjs'), /完整便携包随附.*无需另外安装/);
});
test('仅按脚本扩展名选择工具，不按模型正文或错误日志猜测', () => {
  for (const path of ['a.py', 'a.PYW']) assert.equal(scriptRuntimeFor(path), 'python');
  for (const path of ['a.js', 'a.MJS', 'a.cjs']) assert.equal(scriptRuntimeFor(path), 'node');
  for (const path of ['node_modules/missing.txt', 'a.py.txt', 'index.html', 'package.json', 'a.bat', 'a.sh', 'Python error']) assert.equal(scriptRuntimeFor(path), undefined);
});
test('未找到工具只给出对应官方链接，不声称已自动安装', () => {
  for (const runtime of ['python', 'node']) {
    const notice = scriptRuntimeNotice(runtime, { runtime, status: 'notFound', command: null });
    assert.match(notice.text, /当前命令路径里没有找到/);
    assert.match(notice.text, /如果已经安装/);
    assert.equal(new URL(notice.installUrl).host, runtime === 'node' ? 'nodejs.org' : 'www.python.org');
    assert.doesNotMatch(notice.text, /正在安装|安装完成/);
  }
});
test('找到程序不等于版本、项目依赖或脚本验证通过', () => {
  for (const [runtime, command] of [['node', 'node'], ['python', 'python3']]) {
    const notice = scriptRuntimeNotice(runtime, { runtime, status: 'found', command });
    assert.equal(notice.installUrl, undefined);
    assert.match(notice.text, /尚未运行脚本，也未检查版本和项目依赖/);
    assert.match(notice.text, /准备运行脚本.*再由你发送/);
    assert.doesNotMatch(notice.text, /需要先安装|可以直接双击|帮我运行这个脚本/);
  }
});
test('权限失败或检查失败不能被显示为缺少环境', () => {
  for (const report of [undefined, { runtime: 'python', status: 'unknown', command: null }, { runtime: 'node', status: 'notFound', command: null }, { runtime: 'python', status: 'found', command: 'py' }, { runtime: 'python', status: 'invalid', command: null }]) {
    const notice = scriptRuntimeNotice('python', report);
    assert.match(notice.text, /未能确认/);
    assert.doesNotMatch(notice.text, /没有找到它|已在当前命令路径找到/);
  }
});
test('网页项目 Node.js 检查区分找到、缺少和无法确认', () => {
  const found = projectNodeRuntimeNotice({ runtime: 'node', status: 'found', command: 'node' });
  assert.match(found.text, /找到 Node\.js/);
  assert.match(found.text, /尚未检查项目依赖或运行方式/);
  assert.equal(found.installUrl, undefined);

  const missing = projectNodeRuntimeNotice({ runtime: 'node', status: 'notFound', command: null });
  assert.match(missing.text, /没有找到 Node\.js/);
  assert.match(missing.text, /如果已安装，请检查命令路径/);
  assert.equal(new URL(missing.installUrl).href, 'https://nodejs.org/en/download');

  const unknown = projectNodeRuntimeNotice({ runtime: 'node', status: 'unknown', command: null });
  assert.match(unknown.text, /暂时无法确认/);
  assert.doesNotMatch(unknown.text, /没有找到 Node/);
  assert.equal(new URL(unknown.installUrl).host, 'nodejs.org');
  assert.match(projectNodeRuntimeNotice({ runtime: 'python', status: 'notFound', command: null }).text, /暂时无法确认/);
  assert.match(projectNodeRuntimeNotice({ runtime: 'node', status: 'found', command: 'npm' }).text, /暂时无法确认/);
});

test('网页 Node.js 检查在原生桥不可用时返回无法确认且不泄露错误', async () => {
  const notice = await checkProjectNodeRuntime();
  assert.match(notice.text, /暂时无法确认/);
  assert.doesNotMatch(notice.text, /__TAURI|TypeError/);
});

test('随包工具显示无需另装且不提供安装链接，也不冒充项目验证通过', () => {
  for (const runtime of ['node', 'python']) {
    const notice = scriptRuntimeNotice(runtime, { runtime, status: 'found', command: runtime, bundled: true });
    assert.match(notice.text, /已内置并校验/);
    assert.match(notice.text, /无需另外安装/);
    assert.match(notice.text, /尚未运行脚本或检查项目依赖/);
    assert.equal(notice.installUrl, undefined);
  }
  const project = projectNodeRuntimeNotice({ runtime: 'node', status: 'found', command: 'node', bundled: true });
  assert.match(project.text, /Node.js 与 npm/); assert.match(project.text, /尚未验证/);
  assert.equal(project.installUrl, undefined);
  const invalid = scriptRuntimeNotice('node', { runtime: 'node', status: 'notFound', command: null, bundled: true });
  assert.doesNotMatch(invalid.text, /已内置并校验/);
});

test('原生IPC不可用时返回无法确认，且不泄露原始错误', async () => {
  const notice = await checkScriptRuntime('python');
  assert.match(notice.text, /未能确认/);
  assert.doesNotMatch(notice.text, /__TAURI|TypeError/);
});
