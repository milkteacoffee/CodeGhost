import assert from 'node:assert/strict';
import { approvalDecisionAllows, mandatoryApprovalReason } from '../api/agentCommandPolicy';
import type { ToolCall } from '../api/tools';

const call = (name: string, arguments_: Record<string, unknown>): ToolCall => ({ name, arguments: arguments_ });

assert.match(mandatoryApprovalReason(call('git_push', { repo_path: 'D:/project' })) || '', /D:\/project/);
assert.match(mandatoryApprovalReason(call('remove_empty_dir', { path: 'output' })) || '', /output/);
assert.match(mandatoryApprovalReason(call('delete_file', { path: 'src/old.ts' })) || '', /src\/old\.ts/);
assert.match(mandatoryApprovalReason(call('git_discard_file', { file_path: 'src/app.ts' })) || '', /src\/app\.ts/);
assert.match(mandatoryApprovalReason(call('mcp_call_tool', { server_id: 'files', tool_name: 'deleteRecord' })) || '', /files\/delete_record/);
assert.match(mandatoryApprovalReason(call('mcp_call_tool', { server_id: 'shell', tool_name: 'run_shell' })) || '', /shell\/run_shell/);
assert.match(mandatoryApprovalReason(call('mcp_call_tool', { server_id: 'mail', tool_name: 'sendEmail' })) || '', /mail\/send_email/);
assert.equal(mandatoryApprovalReason(call('mcp_call_tool', { server_id: 'search', tool_name: 'search_documents' })), undefined);

for (const shell of [
  call('exec_command', { cmd: 'git', args: ['push', 'origin', 'main'] }),
  call('exec_command', { cmd: 'cmd', args: ['/c', 'git push origin main'] }),
  call('exec_command', { cmd: 'rm', args: ['-rf', 'build'] }),
  call('exec_command', { cmd: 'rm', args: ['-fr', 'build'] }),
  call('exec_command', { cmd: 'rm', args: ['--recursive', 'build'] }),
  call('exec_command', { cmd: 'rmdir', args: ['/s', '/q', 'build'] }),
  call('exec_command', { cmd: 'rd', args: ['-Recurse', 'build'] }),
  call('exec_command', { cmd: 'powershell', args: ['-Command', 'Remove-Item build -Recurse -Force'] }),
  call('exec_command', { cmd: 'find', args: ['build', '-delete'] }),
  call('exec_command', { cmd: 'git', args: ['clean', '-fd'] }),
  call('exec_command', { cmd: 'git', args: ['clean', '--force', '-d'] }),
  call('exec_command', { cmd: 'git', args: ['reset', '--hard'] }),
]) {
  assert.ok(mandatoryApprovalReason(shell), JSON.stringify(shell));
}

assert.equal(mandatoryApprovalReason(call('exec_command', { cmd: 'npm', args: ['test'] })), undefined);
assert.equal(mandatoryApprovalReason(call('exec_command', { cmd: 'git', args: ['status'] })), undefined);
assert.equal(approvalDecisionAllows('approve', true), true);
assert.equal(approvalDecisionAllows('approve-all', true), false);
assert.equal(approvalDecisionAllows('approve-all', false), true);
assert.equal(approvalDecisionAllows('reject', true), false);
console.log('Mandatory approval test passed: push, recursive delete, discard, and single-use approval');
