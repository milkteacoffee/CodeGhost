import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installNodeRuntime} from './node-command-bridge.mjs';
import {realpath} from 'node:fs/promises';

test('Node 兼容运行时拒绝缺失、跨运行、过期前撤回及改参后的命令凭据', async () => {
  const root = await realpath(import.meta.dirname);
  const {invoke} = installNodeRuntime(root, true);
  const request = {cmd:'must-not-launch',args:[],workspacePath:root,cwd:root,trackWorkspaceChanges:true};
  const prepare = () => invoke('prepare_command', {request});
  const refused = async (commandTicket, update = {}, run = invoke) =>
    assert.equal((await run('exec_command', {...request,commandTicket,...update})).not_started, true);
  await refused(undefined);
  await assert.rejects(installNodeRuntime(root,false).invoke('prepare_command',{request}),/allow-write/);
  await assert.rejects(invoke('prepare_command',{request:{...request,executionMode:'plan'}}),/allow-write/);
  for (const update of [{args:['new']},{cmd:'other'},{timeoutSecs:3},{env:{A:'b'}},{executionMode:'plan'}]) {
    const {ticket} = await prepare();
    await refused(ticket,update);
    await refused(ticket);
  }
  const {ticket} = await prepare();
  await refused(ticket,{},installNodeRuntime(root,true).invoke);
  await invoke('discard_command',{ticket});
  await refused(ticket);
});
