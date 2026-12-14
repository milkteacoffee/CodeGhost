import { useState } from 'react';
import { X, Copy, Terminal } from 'lucide-react';
import { ActionButton } from '../components/ActionTooltip';
import { SegmentedControl } from '../components/SegmentedControl';
import { ResponseMarkdown } from '../components/ResponseMarkdown';
import { PanelState } from './PanelState';
import { post, type Turn, type ExecutionEvent } from './protocol';

/** 任务详情只使用已收到的执行记录，不发模型请求或重复执行工具。 */
export function ExecutionDetails({turns,progress,onClose}:{turns:Turn[];progress?:ExecutionEvent['plan'];onClose:()=>void}) {
  const [tab,setTab]=useState('activity');
  const [query,setQuery]=useState('');
  const tools=turns.flatMap((turn,index)=>turn.tools.map(tool=>({...tool,turn:index+1})))
    .filter(tool=>(tab!=='agents'||tool.id.startsWith('subagent:'))&&`${tool.name} ${tool.summary} ${tool.preview}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return <section className="ide-execution-details"><div className="settings-title"><h2>任务与执行记录</h2>
    <ActionButton aria-label="关闭执行记录" onClick={onClose}><X size={14}/></ActionButton></div>
    <SegmentedControl label="执行记录分类" value={tab} options={[{value:'activity',label:'执行轨迹'},{value:'plan',label:'任务计划'},{value:'agents',label:'子 Agent'}]} onChange={setTab}/>
    {tab==='plan' ? progress ? <><ResponseMarkdown text={progress.summary}/><ol>{progress.steps.map((step,index)=><li key={index}>{step.s==='done'?'✓':step.s==='doing'?'◌':'·'} {step.text}</li>)}</ol></>
      : <PanelState title="尚无任务计划" description="先看计划模式的进度会显示在这里。"/> : <>
      <input type="search" aria-label="筛选执行记录" placeholder="搜索工具或日志" value={query} onChange={event=>setQuery(event.target.value)}/>
      {!tools.length && <PanelState title="暂无匹配的执行记录" description="执行后可查看工具结果与子任务报告。"/>}
      {tools.map(tool=><details key={tool.turn+':'+tool.id} className="ide-execution-entry"><summary><Terminal size={14}/><strong>{tool.name}</strong>
        <small>第{tool.turn}轮 · {tool.success===undefined?'执行中':tool.success?'完成':'失败'}</small></summary>
        <ActionButton aria-label={'复制工具记录 '+tool.id} onClick={()=>post('copy',{text:[tool.preview,tool.summary].filter(Boolean).join('\n')})}><Copy size={13}/></ActionButton>
        <pre>{[tool.preview,tool.summary].filter(Boolean).join('\n')||'等待执行回执'}</pre>
      </details>)}
    </>}
  </section>;
}
