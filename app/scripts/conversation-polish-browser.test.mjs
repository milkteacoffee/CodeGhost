// 复用既有隔离Chrome测试驱动；浏览器程序和证据目录由调用方明确指定。
process.env.CODEGHOST_CHAT_BROWSER_SCENARIO = 'conversation-polish';
await import('./chat-navigation-browser.test.mjs');
