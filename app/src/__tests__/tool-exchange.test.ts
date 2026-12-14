import assert from 'node:assert/strict';
import { openAIMessageHistory, anthropicMessageHistory, type ChatMessage } from '../api/chat';
import { prepareContextWindow, estimateMessageTokens } from '../api/agent';
import { planningHandoff } from '../api/planningHandoff';

const exchange: ChatMessage = { role: 'assistant', content: '', toolExchange: [
  { call: { id: 'call-read', name: 'read_file', arguments: { path: 'index.html' } }, content: 'file absent', isError: true },
  { call: { id: 'call-cwd', name: 'get_cwd', arguments: {} }, content: 'D:/fixture', isError: false },
] };
const openai = openAIMessageHistory([exchange]);
assert.equal(openai[0].role, 'assistant');
assert.deepEqual((openai[0].tool_calls as any[]).map(call => call.id), ['call-read', 'call-cwd']);
assert.deepEqual(openai.slice(1).map(message => [message.role, message.tool_call_id]), [['tool', 'call-read'], ['tool', 'call-cwd']]);
assert.equal(openai[1].content, 'file absent');
const anthropic = anthropicMessageHistory([exchange]);
assert.equal((anthropic[0].content as any[])[0].type, 'tool_use');
assert.equal((anthropic[1].content as any[])[0].tool_use_id, 'call-read');
assert.equal((anthropic[1].content as any[])[0].is_error, true);
assert.ok(estimateMessageTokens(exchange) > 30);
const compacted = prepareContextWindow([{ role: 'user', content: 'old'.repeat(5000) }, exchange], 1000);
assert.equal(compacted.messages.at(-1), exchange, '压缩保留完整调用和结果，不产生孤立 tool 消息');
assert.match(planningHandoff([exchange]), /file absent/);
console.log('原生工具回传、双协议映射和上下文压缩测试通过');
