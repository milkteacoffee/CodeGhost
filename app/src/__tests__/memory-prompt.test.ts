import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compactMemoryText, memoryPromptEntry } from '../api/memoryPrompt';

test('本地去除排版且保留否定、代码、路径和链接目标', () => {
  const text = '## **项目约定**\n\n- 不要删除 `src/api.ts`。\n1. 使用 **中文** 和 _短句_。\n> 参考 [手册](https://example.test/docs)。\n- [x] 已验证\n- [ ] 待运行\n```py\n# 保留代码注释\nprint("**literal**")\n```';
  const result = compactMemoryText(text);
  assert.match(result, /项目约定\n\n不要删除 src\/api.ts/);
  assert.match(result, /使用 中文 和 短句/);
  assert.match(result, /手册 \(https:\/\/example.test\/docs\)/);
  assert.match(result, /已完成：已验证\n待办：待运行/);
  assert.match(result, /# 保留代码注释\nprint\("\*\*literal\*\*"\)/);
  assert.ok(result.length < text.length);
  assert.equal(compactMemoryText(''), '');
  assert.equal(compactMemoryText('~~~ts\n// code\n~~~'), '// code');
  assert.equal(compactMemoryText('`**/*.ts` [url](url) ![预览](image.png)'), '**/*.ts url 预览 (image.png)');
});
test('条目只使用极简列表，正文缩进不伪造另一条记忆', () => {
  assert.equal(memoryPromptEntry('规则', '# 标题\r\n\r\n**不要**自动提交'), '- 规则\n  标题\n  \n  不要自动提交');
  assert.equal(memoryPromptEntry('规则', '  '), '- 规则\n  ');
});
