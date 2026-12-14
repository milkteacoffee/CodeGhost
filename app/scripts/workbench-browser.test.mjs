// 复用已有离线 Chrome 执行器，保持独立工作台证据目录可由环境指定。
process.env.CODEGHOST_CHAT_BROWSER_SCENARIO = 'workbench';
await import('./chat-navigation-browser.test.mjs');
