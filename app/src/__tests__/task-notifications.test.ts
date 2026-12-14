import assert from 'node:assert/strict';
import fs from 'node:fs';

const api = fs.readFileSync('src/api/taskNotifications.ts', 'utf8');
const chat = fs.readFileSync('src/components/Chat.tsx', 'utf8');
const settings = fs.readFileSync('src/components/Modals.tsx', 'utf8');
const rust = fs.readFileSync('src-tauri/src/lib.rs', 'utf8');
const cargo = fs.readFileSync('src-tauri/Cargo.toml', 'utf8');

assert(api.includes("persistentStorage.getItem(TASK_ATTENTION_KEY) === 'true'"), '桌面提醒必须由用户主动开启');
assert(api.includes("invoke('notify_task_attention')"), '必须调用原生任务栏注意命令');
assert(!api.includes('title') && !api.includes('streamText'), '桌面提醒不得向系统传递任务正文或标题');
assert(chat.includes('if (completedInBackground) void notifyBackgroundTask'));
assert(chat.includes('if (failedInBackground) void notifyBackgroundTask'));
assert(settings.includes('后台任务桌面提醒') && settings.includes('setTaskAttentionEnabled'));
assert(rust.includes('fn notify_task_attention') && rust.includes('request_user_attention'));
assert(rust.includes('notify_task_attention,') && !rust.includes('tauri_plugin_notification'));
assert(!cargo.includes('tauri-plugin-notification'), '免安装包不能依赖只支持安装版的通知插件');

console.log('免安装版后台任务桌面提醒测试通过');
