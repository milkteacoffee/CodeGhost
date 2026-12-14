/** SEP-2663: completed task embeds result; never issue a legacy tasks/result request. */
export async function settleMcpTask(initial: unknown, rpc: (method:string,params:object,signal?:AbortSignal)=>Promise<unknown>, signal?:AbortSignal,
  options: { now?:()=>number; wait?:(ms:number,signal?:AbortSignal)=>Promise<void>; budgetMs?:number }={}) {
  if(!initial||typeof initial!=='object'||(initial as any).resultType!=='task')return initial;
  const taskId=(initial as any).taskId;
  if(typeof taskId!=='string'||!taskId||taskId.length>256)throw Error('MCP任务标识无效');
  const now=options.now??Date.now,started=now(),budget=options.budgetMs??60000;
  const wait=options.wait??((ms:number,signal?:AbortSignal)=>new Promise<void>((resolve,reject)=>{
    const finish=()=>{signal?.removeEventListener('abort',abort);resolve();};
    const timer=setTimeout(finish,ms),abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(signal?.reason??new Error('MCP任务已取消'));};
    if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
  }));
  let task:any=initial,terminal=false;
  try {
    for(let polls=0;polls<120;polls++){
      signal?.throwIfAborted();
      if(task.taskId!==taskId)throw Error('MCP任务响应身份已变化');
      if(task.status==='completed') { if(!('result' in task))throw Error('MCP完成任务缺少结果');return task.result; }
      if(task.status==='failed'||task.status==='cancelled'){terminal=true;throw Error(`MCP任务${task.status}，未报告成功`);}
      if(task.status==='input_required')throw Error('MCP任务需要额外交互；本版不自动批准服务端请求');
      if(task.status!=='working')throw Error('MCP任务状态未知');
      const interval=Number.isSafeInteger(task.pollIntervalMs)&&task.pollIntervalMs>=0?Math.max(250,task.pollIntervalMs):1000;
      if(now()-started+interval>=budget)throw Error('MCP任务达到本地等待预算，服务端状态需核对');
      await wait(interval,signal);task=await rpc('tasks/get',{taskId},signal);
    }
    throw Error('MCP任务轮询达到上限');
  }catch(error){
    if(terminal)throw error;
    try{await rpc('tasks/cancel',{taskId});}catch{throw new Error('MCP任务停止未确认，请到服务端核对；不会重放工具调用',{cause:error});}
    throw new Error(`${error instanceof Error?error.message:'MCP任务未完成'}；已请求取消，服务端停止未确认，请核对原任务，不会重放工具调用`,{cause:error});
  }
}
