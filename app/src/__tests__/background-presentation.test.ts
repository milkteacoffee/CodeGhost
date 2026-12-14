import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backgroundProcessLabel, backgroundWorkspaceLabel } from '../lib/backgroundPresentation';

const cases: Array<[string, string, string]> = [
  [
    "C:\\Projects\\Python\\python.exe -m http.server 8765 --bind 127.0.0.1",
    "http.server",
    "Python"
  ],
  [
    "C:\\Program Files\\Python\\python.exe scripts/verify-scroll-collect.py --base-url http://127.0.0.1:8765",
    "verify-scroll-collect.py",
    "Python"
  ],
  [
    "\"C:/Program Files/Python/python.exe\" -m unittest.test_web_tools",
    "unittest.test_web_tools",
    "Python"
  ],
  [
    "python3.12 \"scripts/my test.py\" --token secret",
    "my test.py",
    "Python"
  ],
  [
    "python --version",
    "Python 进程",
    "Python"
  ],
  [
    "node D:/project/server.mjs --port 3000",
    "server.mjs",
    "node"
  ],
  [
    "node --version",
    "node 进程",
    "node"
  ],
  [
    "bun scripts/dev.ts",
    "dev.ts",
    "bun"
  ],
  [
    "deno run src/main.ts",
    "main.ts",
    "deno"
  ],
  [
    "npm.cmd run dev -- --host",
    "npm · dev",
    "npm"
  ],
  [
    "pnpm run build",
    "pnpm · build",
    "pnpm"
  ],
  [
    "yarn test",
    "yarn · test",
    "yarn"
  ],
  [
    "npx --yes vite --host",
    "npx · vite",
    "npx"
  ],
  [
    "npm",
    "npm",
    "npm"
  ],
  [
    "pwsh.exe -Command \"some long command\"",
    "pwsh",
    "pwsh"
  ],
  [
    "",
    "后台进程",
    "进程"
  ]
];
for (const [command, title, runtime] of cases) test('进程短名称：' + title + ' / ' + runtime, () => {
  const original = command;
  assert.deepEqual(backgroundProcessLabel(command), { title, runtime });
  assert.equal(command, original);
});

test('缺失可执行名称时使用安全短标签', () => {
  assert.deepEqual(backgroundProcessLabel('.exe'), { title: '后台进程', runtime: '进程' });
});

test('工作区名称支持扩展路径、空格、UNC与盘符根目录，不改原路径', () => {
  for (const [path, label] of [
  [
    "\\\\?\\D:\\Workspaces\\My-projects\\ModelTest",
    "ModelTest"
  ],
  [
    "D:/My Projects/Example/",
    "Example"
  ],
  [
    "\\\\server\\share\\project",
    "project"
  ],
  [
    "D:/",
    "D:"
  ],
  [
    "",
    "工作区未指定"
  ]
]) assert.equal(backgroundWorkspaceLabel(path), label);
});
