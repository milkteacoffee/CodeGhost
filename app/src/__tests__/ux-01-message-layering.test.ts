import assert from 'node:assert/strict';
import { classifyMessageContent } from '../lib/conversationBlocks';
import type { Message } from '../data/types';

// 测试思考摘要分类
const thinkingMessage: Message = { t: 'text', text: '回复内容', thinking: '这是思考过程' };
assert.equal(classifyMessageContent(thinkingMessage), 'conclusion', '摘要与正文共存时不得隐藏正文');
assert.equal(classifyMessageContent({ t: 'thinking' }), 'thinking', '独立思考占位仍保持原类型');

// 测试过程分类
const activityMessage: Message = { t: 'activity' };
const toolsMessage: Message = { t: 'tools', rows: [] };
const planMessage: Message = { t: 'plan' };
const stepsMessage: Message = { t: 'steps', intro: '步骤', steps: [] };
assert.equal(classifyMessageContent(activityMessage), 'process', '开发活动应分类为 process');
assert.equal(classifyMessageContent(toolsMessage), 'process', '工具调用应分类为 process');
assert.equal(classifyMessageContent(planMessage), 'process', '计划应分类为 process');
assert.equal(classifyMessageContent(stepsMessage), 'process', '步骤应分类为 process');

// 测试结论分类
const textMessage: Message = { t: 'text', text: '这是回复' };
const doneMessage: Message = { t: 'done', text: '完成' };
const agentMessage: Message = { t: 'agent', text: 'Agent 回复' };
const errorMessage: Message = { t: 'error', text: '错误信息' };
assert.equal(classifyMessageContent(textMessage), 'conclusion', '文本消息应分类为 conclusion');
assert.equal(classifyMessageContent(doneMessage), 'conclusion', '完成消息应分类为 conclusion');
assert.equal(classifyMessageContent(agentMessage), 'conclusion', 'Agent 消息应分类为 conclusion');
assert.equal(classifyMessageContent(errorMessage), 'conclusion', '错误消息应分类为 conclusion');

// 测试用户消息默认分类
const userMessage: Message = { t: 'user', text: '用户输入' };
assert.equal(classifyMessageContent(userMessage), 'conclusion', '用户消息默认分类为 conclusion');

// 验证样式类存在
import { readFileSync } from 'node:fs';
const css = readFileSync('src/design.css', 'utf8');
assert(css.includes('.assistant-process-section'), '应包含开发过程样式');
assert(css.includes('.assistant-process-summary'), '应包含过程摘要样式');
assert(css.includes('.assistant-process-content'), '应包含过程内容样式');
assert(css.includes('.assistant-conclusion'), '应包含结论样式');

// 验证 Chat 组件使用了分层逻辑
const chat = readFileSync('src/components/Chat.tsx', 'utf8');
assert(chat.includes('classifyMessageContent'), 'Chat 组件应使用 classifyMessageContent 函数');
assert(chat.includes('assistant-process-section'), 'Chat 组件应包含过程区块');
assert(chat.includes('assistant-conclusion'), 'Chat 组件应包含结论样式');
assert(chat.includes('开发过程'), 'Chat 组件应显示"开发过程"标签');

console.log('UX-01: 同轮区分思考摘要、阅读/操作、最终结论 - 测试通过 ✓');
