import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,readFile,writeFile,realpath,rm} from 'node:fs/promises';
import path from 'node:path';

// Separate evidence even when several CLI suites run against the same build.
const parent=path.resolve(import.meta.dirname,'../../.dgb-local/push-approval-native');
await mkdir(parent,{recursive:true});
const evidence=await mkdtemp(path.join(parent,'run-'));

for(const scenario of ['approve','changed','reject','unattended','shell-approve','shell-change','shell-reject','remote-race','shell-remote-race'])test('准确新包推送审批 / '+scenario,{timeout:60000},async()=>{
  const shell=scenario.startsWith('shell-');
  const executable=process.env.CODEGHOST_NATIVE_EXE,expected=process.env.CODEGHOST_NATIVE_EXPECTED_SHA;
  assert(executable&&path.isAbsolute(executable));assert.match(expected??'',/^[a-f0-9]{64}$/);
  assert.equal(createHash('sha256').update(await readFile(executable)).digest('hex'),expected);
  const root=await mkdtemp(path.join(evidence,'case-')),workspace=path.join(root,'workspace'),repo=path.join(workspace,'repo'),remote=path.join(workspace,'remote.git');
  await mkdir(workspace);
  const env={};for(const key of ['SYSTEMROOT','WINDIR','PATH','TEMP','TMP','COMSPEC','PATHEXT','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS'])
    if(process.env[key]!==undefined)env[key]=process.env[key];
  const local=path.join(root,'profile','AppData','Local'),roaming=path.join(root,'profile','AppData','Roaming');
  await mkdir(local,{recursive:true});await mkdir(roaming,{recursive:true});
  Object.assign(env,{LOCALAPPDATA:local,APPDATA:roaming,USERPROFILE:path.join(root,'profile'),HOME:path.join(root,'profile'),
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
    CODEGHOST_API_KEY_ONEAPI:'synthetic-push-approval',NO_PROXY:'127.0.0.1,localhost'});
  const git=async(cwd,args)=>(await promisify(execFile)('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],
    {cwd,env,windowsHide:true,timeout:10000})).stdout.trim();
  await git(workspace,['init','--template=','-b','main',repo]);await git(workspace,['init','--template=','--bare',remote]);
  await writeFile(path.join(repo,'fixture.txt'),'first');await git(repo,['add','fixture.txt']);await git(repo,['commit','-m','first']);
  await git(repo,['remote','add','origin',remote]);await git(repo,['push','-u','origin','main']);
  const baseline=await git(remote,['rev-parse','refs/heads/main']);
  await writeFile(path.join(repo,'fixture.txt'),'second');await git(repo,['commit','-am','second']);
  const prepared=await git(repo,['rev-parse','HEAD']);
  const race=scenario.endsWith('remote-race');
  let competing,unknown=false,gitRejected=false,msysDenied=false;
  let requests=0,called=false,child,passed=false;
  const failures=[];
  const server=createServer(async(request,response)=>{
    try{
      assert.equal(request.url,'/v1/chat/completions');assert.equal(request.headers.authorization,'Bearer synthetic-push-approval');
      let raw='';for await(const chunk of request){raw+=chunk;assert(raw.length<2097152);}
      const body=JSON.parse(raw);assert(++requests<=5);
      // Record only diagnostic categories, never the model request.
      for(const message of body.messages??[]){
        if(message.role!=='tool')continue;
        const text=String(message.content);
        unknown ||= text.includes('"kind":"outcome-unknown"');
        gitRejected ||= /non-fast-forward|fetch first|\[rejected\]/i.test(text);
        msysDenied ||= /NtCreateDirectoryObject.*0xC0000022/i.test(text);
      }
      let delta,finish='stop';
      if(body.max_tokens===1||body.max_completion_tokens===1)delta={content:'OK'};
      else if(!called){called=true;finish='tool_calls';delta={tool_calls:[{index:0,id:'push-1',type:'function',
        function:shell?{name:'exec_command',arguments:JSON.stringify({cmd:'git',args:['push','origin','HEAD:refs/heads/main'],cwd:repo})}
          :{name:'git_push',arguments:JSON.stringify({repo_path:'repo'})}}]};}
      else delta={content:'合成审批流程结束，远端状态由独立测试核对。'};
      response.writeHead(200,{'content-type':'text/event-stream'});
      response.end('data: '+JSON.stringify({choices:[{delta,finish_reason:finish}],usage:{prompt_tokens:200,completion_tokens:20}})+'\n\ndata: [DONE]\n\n');
    }catch(error){failures.push(String(error));response.writeHead(500);response.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const identifier=process.env.CODEGHOST_TEST_DEBUG==='1'?'com.codeghost.dev':'com.codeghost.app';
    const storage=path.join(local,identifier,'persistent-kv');await mkdir(storage,{recursive:true});
    const save=(key,value)=>writeFile(path.join(storage,key.replaceAll('.','__')+'.json'),JSON.stringify(value));
    await save('codeghost.prefs.v1',{providerId:'oneapi',model:'push-fixture',executionAccess:{accessScope:'project',computerEnabled:false}});
    await save('codeghost.provider-config.v1',{providers:{oneapi:{enabled:true,baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',
      protocol:'openai',models:['push-fixture'],modelCapabilities:{'push-fixture':{tools:true}}}}});
    await save('codeghost.model-routing.v1',{strategy:'standard',failoverEnabled:false});
    await save('codeghost.agent-settings.v1',{hooksEnabled:false,skillsEnabled:false,projectRulesEnabled:false,webSearchEnabled:false,mcpServers:[]});
    const interactive=scenario!=='unattended';
    const args=interactive?['chat','-w',workspace,'--allow-write']:['run','--workspace',workspace,'--prompt','推送 repo 仓库当前提交',
      '--allow-write','--max-rounds','3','--output-format','json'];
    child=spawn(executable,args,{cwd:workspace,env,windowsHide:true,stdio:'pipe'});
    let stdout='',stderr='',answered=false,action;
    child.stdout.setEncoding('utf8');child.stdout.on('data',text=>{
      stdout+=text;
      if(!answered&&stdout.includes('[y 允许 / n 拒绝] >')){
        answered=true;
        action=(async()=>{
          if(shell){
            assert(stdout.includes('git push origin HEAD:refs/heads/main'),stdout);
            assert(stdout.includes('本机'),stdout);
            assert(stdout.includes(repo),stdout);
            if(scenario==='shell-change')await save('codeghost.shell-backend.native.v1',{
              backend:'container',engine:'docker',executable:path.join(root,'nonexistent-engine.exe'),
              endpoint:'npipe:////./pipe/docker_engine',image:'sha256:'+'a'.repeat(64),uid:1000,gid:1000,sha256:'a'.repeat(64)});
          }else{
            assert(stdout.includes(prepared));assert(stdout.includes('refs/heads/main'));assert(stdout.includes('remote.git'));
          }
          if(scenario==='changed'){await writeFile(path.join(repo,'fixture.txt'),'third');await git(repo,['commit','-am','third']);}
          if(race){
            // Another writer advances the same remote while the approval is open.
            const tree=await git(remote,['rev-parse',baseline+'^{tree}']);
            competing=await git(remote,['commit-tree',tree,'-p',baseline,'-m','competing writer']);
            assert.notEqual(competing,prepared);
            await git(remote,['update-ref','refs/heads/main',competing,baseline]);
          }
          child.stdin.end((scenario.endsWith('reject')?'n':'y')+'\n/exit\n');
        })().catch(error=>{failures.push(String(error));child.kill();});
      }
      if(interactive&&!answered&&stdout.includes('合成审批流程结束'))child.stdin.end('/exit\n');
    });
    child.stderr.setEncoding('utf8');child.stderr.on('data',text=>{stderr+=text;});
    const closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    child.stdin.on('error',error=>{if(error.code!=='EPIPE')failures.push(String(error));});
    if(interactive)child.stdin.write('推送 repo 仓库当前提交，等待本次确认。\n');
    let timer;
    const code=await Promise.race([closed,new Promise((_,reject)=>{timer=setTimeout(()=>{child.kill();reject(Error(stdout+stderr));},40000);})]).finally(()=>clearTimeout(timer));
    await action;
    await writeFile(path.join(evidence,scenario+'-attempt.json'),JSON.stringify({stdout,stderr,code,requests,unknown,gitRejected,msysDenied},null,2));
    if(interactive){assert.equal(code,0,stdout+stderr);assert.equal(answered,true);}
    else{assert(code>0&&code<=6,stdout+stderr);assert.equal(answered,false);assert.equal(JSON.parse(stdout).success,false);}
    assert.equal(called,true);assert.deepEqual(failures,[]);
    assert.ok(!stdout.includes('a 本轮全部允许'));
    assert.equal(stdout.split('[y 允许 / n 拒绝] >').length-1,interactive?1:0);
    const remoteCommit=await git(remote,['rev-parse','refs/heads/main']);
    const diagnostic=msysDenied?'Git for Windows MSYS startup denied (0xC0000022)':stdout+stderr;
    assert.equal(remoteCommit,scenario.endsWith('approve')?prepared:race?competing:baseline,diagnostic);
    if(race){
      const tool=shell?'exec_command':'git_push';
      assert.equal(stdout.split('工具 '+tool+'：失败').length-1,1,diagnostic);
      assert(!stdout.includes('工具 '+tool+'：成功'),diagnostic);
      assert.equal(gitRejected,true,diagnostic);
      if(!shell)assert.equal(unknown,true,diagnostic);
    }
    if(scenario==='shell-change')assert(stdout.includes('执行环境已变化'),stdout+stderr);
    if(scenario==='shell-approve')assert(stdout.includes('工具 exec_command：成功'),stdout+stderr);
    if(scenario==='changed')assert(stdout.includes('工具 git_push：失败'));
    if(scenario==='approve')assert(stdout.includes('工具 git_push：成功'));
    await writeFile(path.join(evidence,scenario+'-result.json'),JSON.stringify({status:'passed',scenario,expected,
      approvedCommit:prepared,remoteCommit,competing,unknown,gitRejected,requests,realProvider:'not_run',personalConfigurationRead:false},null,2));
    passed=true;
  }finally{
    if(child&&child.exitCode===null)child.kill();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    if(passed){assert.equal(path.dirname(await realpath(root)),await realpath(evidence));await rm(root,{recursive:true});}
  }
});
