import assert from 'node:assert/strict';
import fs from 'node:fs';
import { formatResourceBytes, formatResourcePercent, MIN_AGENT_MEMORY_MIB } from '../api/systemResources';

const topBar = fs.readFileSync(new URL('../components/TopBar.tsx', import.meta.url), 'utf8');
const settings = fs.readFileSync(new URL('../components/Modals.tsx', import.meta.url), 'utf8');
const resources = fs.readFileSync(new URL('../../src-tauri/src/system_resources.rs', import.meta.url), 'utf8');
const terminal = fs.readFileSync(new URL('../../src-tauri/src/terminal.rs', import.meta.url), 'utf8');
const processes = fs.readFileSync(new URL('../../src-tauri/src/processes.rs', import.meta.url), 'utf8');
const mcp = fs.readFileSync(new URL('../../src-tauri/src/mcp.rs', import.meta.url), 'utf8');

assert.equal(formatResourceBytes(null), '不可用');
assert.equal(formatResourceBytes(0), '0 MiB');
assert.equal(formatResourceBytes(1536 * 1024 * 1024), '1.5 GiB');
assert.equal(formatResourcePercent(null), '不可用');
assert.equal(formatResourcePercent(101), '100%');
assert.equal(MIN_AGENT_MEMORY_MIB, 512);

assert.match(resources, /GetSystemTimes/);
assert.match(resources, /GlobalMemoryStatusEx/);
assert.match(resources, /GetProcessMemoryInfo/);
assert.match(resources, /GPU Engine\(\*\)/);
assert.match(resources, /AssignProcessToJobObject/);
assert.match(resources, /JOB_OBJECT_LIMIT_JOB_MEMORY/);
assert.match(terminal, /resources\.attach_child\(&child\)/);
assert.match(processes, /resources\.attach_child\(&child\)/);
assert.match(processes, /command\.set_start_suspended\(true\)/);
assert.match(processes, /attach_suspended_pty\(child\.as_mut\(\), \|pid\| resources\.attach_pid\(pid\)\)/);
const commandJob = fs.readFileSync(new URL('../../src-tauri/src/command_job.rs', import.meta.url), 'utf8');
const ptySetup = commandJob.slice(commandJob.indexOf('pub fn attach_suspended_pty'), commandJob.indexOf('pub fn spawn'));
assert.ok(ptySetup.indexOf('attach(pid)?') < ptySetup.indexOf('resume_primary_thread(pid)?'), '恢复前必须绑定共享资源预算');
assert.match(ptySetup, /AssignProcessToJobObject/);
assert.match(ptySetup, /setup\.is_err\(\).*child\.kill\(\)/);
assert.match(mcp, /resources\.attach_child\(&child\)/);
assert.match(topBar, /resource-strip/);
assert.match(topBar, /formatResourcePercent/);
assert.match(settings, /Agent 执行内存上限/);
assert.match(settings, /setAgentMemoryLimit/);

console.log('system resources smoke: passed');
