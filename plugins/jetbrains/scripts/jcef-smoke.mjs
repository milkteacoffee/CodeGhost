import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { inventory } from '../../../app/scripts/portable-runtimes.mjs';
import { createZip } from '../../../app/scripts/portable-complete-package.mjs';
import { PROVIDERS } from '../../../app/src/data/providers.ts';

const flags = new Map();
for (let index = 2; index < process.argv.length; index += 2) flags.set(process.argv[index], process.argv[index + 1]);
assert.ok(['--idea-home', '--plugin-build', '--out'].every(key => flags.get(key)));
const sdk = path.resolve(flags.get('--idea-home'));
const build = path.resolve(flags.get('--plugin-build'));
const output = path.resolve(flags.get('--out'));
await mkdir(output, { recursive: Boolean(flags.get('--conversation')) });
await mkdir(path.join(output, 'system/plugins'), { recursive: true });
await writeFile(path.join(output, 'system/plugins/pluginsXMLIds.json'), '[]');
const plugins = path.join(output, 'plugins');
await mkdir(path.join(plugins, 'CodeGhost/lib'), { recursive: true });
await copyFile(path.join(build, 'distribution/CodeGhost/lib/codeghost-agent.jar'), path.join(plugins, 'CodeGhost/lib/codeghost-agent.jar'));
const panelMode = Boolean(flags.get('--runtime-fixture'));
const conversation=Boolean(flags.get('--conversation'));
const lifecycle=Boolean(flags.get('--lifecycle'));
const starter = conversation ? 'ConversationSmokeStarter' : lifecycle ? 'PanelLifecycleSmokeStarter' : panelMode ? 'PanelSmokeStarter' : 'JcefSmokeStarter';
const smoke = path.join(output, 'smoke-classes');
await mkdir(path.join(smoke, 'META-INF'), { recursive: true });
await mkdir(path.join(smoke, 'cn/modelghost/codeghost'), { recursive: true });
await copyFile(path.join(build, 'test-classes/cn/modelghost/codeghost/' + starter + '.class'), path.join(smoke, 'cn/modelghost/codeghost/' + starter + '.class'));
if (conversation) {
  const folder = path.join(build, 'test-classes/cn/modelghost/codeghost');
  for (const name of await (await import('node:fs/promises')).readdir(folder)) {
    if (name.startsWith(starter + '$') && name.endsWith('.class')) {
      await copyFile(path.join(folder, name), path.join(smoke, 'cn/modelghost/codeghost', name));
    }
  }
}

await writeFile(path.join(smoke, 'META-INF/plugin.xml'), '<idea-plugin><id>cn.modelghost.codeghost.smoke</id><name>CodeGhost Isolated Smoke</name><version>1</version><vendor>ModelGhost</vendor><depends>cn.modelghost.codeghost</depends><extensions defaultExtensionNs="com.intellij"><appStarter id="codeghost-jcef-smoke" implementation="cn.modelghost.codeghost.' + starter + '"/></extensions></idea-plugin>');
await mkdir(path.join(plugins, 'smoke/lib'), { recursive: true });
await createZip(smoke, path.join(plugins, 'smoke/lib/smoke.jar'), await inventory(smoke), 1024 * 1024);
const report = path.join(output, 'report.json');
const properties = path.join(output, 'idea.properties');
await mkdir(path.join(output, 'config/options'), { recursive: true });
await writeFile(path.join(output, 'config/options/ide.general.xml'), '<application><component name="GeneralSettings"><option name="showTipsOnStartup" value="false"/></component></application>');
await writeFile(path.join(output, 'config/options/updates.xml'), '<application><component name="UpdatesConfigurable"><option name="CHECK_NEEDED" value="false"/><option name="PLUGINS_CHECK_NEEDED" value="false"/></component></application>');
await writeFile(properties, ['config', 'system', 'log'].map(name => 'idea.' + name + '.path=' + path.join(output, name).replaceAll('\\', '/'))
  .concat('idea.plugins.path=' + plugins.replaceAll('\\', '/'), 'idea.initially.ask.config=false').join('\n'));
const options = path.join(output, 'idea.vmoptions');
await writeFile(options, await readFile(path.join(sdk, 'bin/idea64.exe.vmoptions'), 'utf8') + '\n'
  + ['-Dcodeghost.smoke.report=' + report.replaceAll('\\', '/'), '-Didea.initially.ask.config=false',
    '-Didea.suppress.statistics.report=true', '-Djb.consents.confirmation.enabled=false', '-Didea.config.import.enabled=false',
    '-Didea.load.plugins.id=cn.modelghost.codeghost.smoke,cn.modelghost.codeghost',
    '-Dide.browser.jcef.enabled=true', '-Didea.vendor.name=JetBrains',
    '-Dcodeghost.smoke.script=' + path.resolve('plugins/jetbrains/src/test/resources/conversation-flow.js').replaceAll('\\', '/'),
    '-Dcodeghost.smoke.workspace=' + path.resolve(flags.get('--workspace') || path.join(output, 'workspace')).replaceAll('\\', '/')].join('\n') + '\n');
const isolatedData=path.join(output,'isolated-app-data');await mkdir(isolatedData,{recursive:true});
const taskTemporary = path.join(output, 'temporary'); await mkdir(taskTemporary, { recursive: true });
const env = { ...process.env, TEMP: taskTemporary, TMP: taskTemporary, LOCALAPPDATA: isolatedData, APPDATA: isolatedData, IDEA_PROPERTIES: properties, IDEA_VM_OPTIONS: options };
for (const provider of PROVIDERS) env['CODEGHOST_API_KEY_' + provider.id.replaceAll('-', '_').toUpperCase()] = 'independent-local-fixture';
if (panelMode || lifecycle) env.CODEGHOST_EXECUTABLE = path.resolve(flags.get('--runtime-fixture') || flags.get('--lifecycle'));
// 明确路径和全新配置；不载入用户插件、凭据或个人 IDE 配置。
const launcher = path.join(output, 'launch.ps1');
await writeFile(launcher, "& '" + path.join(sdk, 'bin/idea.bat').replaceAll("'", "''") + "' 'codeghost-jcef-smoke'\nexit $LASTEXITCODE\n");
const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcher],
  { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let stdout = '', stderr = '';
child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
const timeout = setTimeout(() => { spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }); }, 180000);
const exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
clearTimeout(timeout);
// IDE退出后远程CEF可能仍继承管道；只关闭本测试的捕获流，不等待遗留句柄无限阻塞。
await new Promise(resolve => setTimeout(resolve, 100)); child.stdout.destroy(); child.stderr.destroy();
await writeFile(path.join(output, 'stdout.log'), stdout); await writeFile(path.join(output, 'stderr.log'), stderr);
const result = JSON.parse(await readFile(report, 'utf8'));
assert.equal(exitCode, 0, stderr.slice(-4000)); assert.equal(result.exitCode, 0);
if(conversation){assert.equal(result.realContentManager,true);assert.equal(result.phase,'delete');}
else if(lifecycle){assert.equal(result.realContentManager,true);assert.ok(result.checks>=13);}
else if (panelMode) { assert.equal(result.realPanel, true); assert.equal(result.success, true); assert.equal(result.pathFilled, true); assert.ok(!result.text.includes('请等待当前操作完成')); }
else { assert.equal(result.ready, 2); assert.equal(result.input, 1); assert.match(result.url, /^file:\/\/\/__codeghost_workbench__\//); assert.match(result.text, /\u8ba9\u9700\u6c42\u843d\u5730\uff0c\u8ba9\u4f60\u66f4\u7701\u5fc3/); }
console.log(JSON.stringify({success:result.success,pathFilled:result.pathFilled,realPanel:result.realPanel,realJcef:result.realJcef,preReadyQueued:result.preReadyQueued,exitCode:result.exitCode,isolatedAppData:isolatedData}));
