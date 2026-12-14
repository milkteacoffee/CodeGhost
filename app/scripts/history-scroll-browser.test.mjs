// 仅使用现有隔离浏览器及合成历史IPC，不读取用户会话或请求模型。
process.env.CODEGHOST_CHAT_BROWSER_SCENARIO = 'history-scroll';
await import('./chat-navigation-browser.test.mjs');
