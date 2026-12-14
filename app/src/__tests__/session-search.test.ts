import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const sidebar = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Sidebar.tsx'), 'utf8');

assert(sidebar.includes('sessionSearchText'), '会话搜索建立统一可检索文本');
assert(sidebar.includes('message.plan?.summary'), '计划摘要可被搜索');
assert(sidebar.includes('message.rows?.map'), '工具记录与路径可被搜索');
assert(sidebar.includes('session.workspacePath'), '工作区路径可被搜索');
assert(sidebar.includes('visibleArchivedSessions'), '历史归档会话使用同一搜索入口');
const toolbar = fs.readFileSync(path.resolve(process.cwd(), 'src/components/SessionListToolbar.tsx'), 'utf8');
assert(sidebar.includes('query={sessionQuery} onQueryChange={setSessionQuery}'), '搜索栏必须接入会话筛选状态');
const clearsSearchAccessibly = (source: string) => source.includes("const close = () => { setExpanded(false); onQueryChange(''); };")
  && source.includes("aria-label={expanded ? '收起会话搜索' : '搜索会话'}")
  && source.includes("onClick={() => expanded ? close() : setExpanded(true)}")
  && source.includes("event.key === 'Escape' && !event.nativeEvent.isComposing")
  && source.includes('close(); trigger.current?.focus();');
assert(clearsSearchAccessibly(toolbar), '搜索可由键盘和读屏收起、清除并恢复焦点');
assert.equal(clearsSearchAccessibly(toolbar.replace("onQueryChange('');", '')), false, '负控制：收起但保留隐藏筛选不得通过');
assert.equal(clearsSearchAccessibly(toolbar.replace('trigger.current?.focus();', '')), false, '负控制：Escape未归还焦点不得通过');
console.log('session search smoke: passed');
