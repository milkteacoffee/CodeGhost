import { hookEnvironment, hasBlockingHookFailure, runHooks } from '../api/hooks';
import type { AgentSettings } from '../api/agentSettings';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
  console.log(`✓ ${message}`);
}

const settings: AgentSettings = {
  skillsEnabled: true,
  autoDiscoverSkills: true,
  projectRulesEnabled: true,
  userSkills: [],
  commandsEnabled: true,
  userCommands: [],
  customAgents: [],
  hooksEnabled: true,
  hooks: [
    { id: 'a', name: '格式检查', event: 'after_tool', command: 'npm run lint', timeoutSeconds: 15, failurePolicy: 'continue', enabled: true },
    { id: 'b', name: '质量门禁', event: 'after_tool', command: 'npm test', timeoutSeconds: 20, failurePolicy: 'block', enabled: true },
    { id: 'c', name: '不会执行', event: 'after_tool', command: 'echo late', timeoutSeconds: 20, failurePolicy: 'continue', enabled: true },
  ],
  mcpServers: [],
  languageServers: [],
};

const calls: string[] = [];
const results = await runHooks(settings, 'after_tool', { toolName: 'write_file', toolSuccess: true }, async (command, timeout, env) => {
  calls.push(`${command}:${timeout}:${env.CODEGHOST_TOOL_NAME}`);
  return { success: command !== 'npm test', stdout: command, stderr: command === 'npm test' ? 'failed' : '', exit_code: command === 'npm test' ? 1 : 0 };
});

assert(calls.length === 2 && calls[0] === 'npm run lint:15:write_file', 'Hook 按配置顺序运行并获得受限事件上下文');
assert(results.length === 2 && hasBlockingHookFailure(results), '阻止型 Hook 失败后停止剩余 Hook');
assert(results[0].stdout === 'npm run lint' && results[1].exitCode === 1, 'Hook 保存标准输出和退出码供界面审计');

const disabled = await runHooks({ ...settings, hooksEnabled: false }, 'after_tool', {}, async () => { throw new Error('不应执行'); });
assert(disabled.length === 0, 'Hooks 总开关默认可阻止全部自动命令');

const env = hookEnvironment('task_error', { error: 'x'.repeat(3_000), providerId: 'openai' });
assert(env.CODEGHOST_ERROR.length === 2_000 && env.CODEGHOST_PROVIDER === 'openai', '错误上下文限制长度且不暴露完整对话');
