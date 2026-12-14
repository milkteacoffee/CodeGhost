// 复用隔离桌面浏览器，禁止读取用户会话或调用付费模型。
process.env.CODEGHOST_CHAT_BROWSER_SCENARIO = 'review-aside';
await import('./chat-navigation-browser.test.mjs');
