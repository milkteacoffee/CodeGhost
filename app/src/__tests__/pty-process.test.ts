import { readFileSync } from 'node:fs';
import { AGENT_TOOL_DEFINITIONS } from '../api/toolSchemas';

interface Check { name: string; pass: boolean; detail?: string }
const checks: Check[] = [];
const check = (name: string, pass: boolean, detail?: string) => checks.push({ name, pass, detail });

const start = AGENT_TOOL_DEFINITIONS.find((tool) => tool.name === 'start_process');
const resize = AGENT_TOOL_DEFINITIONS.find((tool) => tool.name === 'resize_process');
const rows = resize?.inputSchema.properties.rows;
const cols = resize?.inputSchema.properties.cols;
const rust = readFileSync(new URL('../../src-tauri/src/processes.rs', import.meta.url), 'utf8');
const lib = readFileSync(new URL('../../src-tauri/src/lib.rs', import.meta.url), 'utf8');

check('托管进程可显式启用 PTY', start?.inputSchema.properties.pty?.type === 'boolean');
check('PTY 尺寸 Schema 与后端边界一致', rows?.minimum === 2 && rows?.maximum === 500 && cols?.minimum === 10 && cols?.maximum === 1000);
check('PTY resize 工具已注册', Boolean(resize) && lib.includes('processes::resize_process'));
check('Rust 后端使用系统 PTY 并支持 resize', rust.includes('native_pty_system()') && rust.includes('.openpty(') && rust.includes('.resize(PtySize'));
check('ConPTY 无界面握手已处理', rust.includes('write_all(b"\\x1b[1;1R")'));
check('交互输入使用终端回车', rust.includes('write_all(b"\\r")'));
check('ConPTY 集成测试具有有界等待与失败清理', rust.includes('for _ in 0..500') && rust.includes('let _ = process.child.kill()'));

const failed = checks.filter((item) => !item.pass);
for (const item of checks) console.log(`${item.pass ? '✓' : '✗'} ${item.name}${item.detail ? `: ${item.detail}` : ''}`);
if (failed.length) process.exit(1);
