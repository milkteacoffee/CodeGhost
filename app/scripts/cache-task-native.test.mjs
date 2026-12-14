import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,readFile,realpath,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';

for(const outcome of ['passed','failed'])test('准确新包关联平台独立验证，不采信模型自报 '+outcome,async()=>{
  const executable=process.env.CODEGHOST_NATIVE_EXE,expected=process.env.CODEGHOST_NATIVE_EXPECTED_SHA;
  assert(executable&&path.isAbsolute(executable));assert.match(expected??'',/^[a-f0-9]{64}$/);
  assert.equal(createHash('sha256').update(await readFile(executable)).digest('hex'),expected);
  const evidence=path.resolve(import.meta.dirname,'../../.dgb-local/cache-quality-native-runtime');await mkdir(evidence,{recursive:true});
  const root=await mkdtemp(path.join(evidence,'case-'));assert.equal(path.dirname(await realpath(root)),await realpath(evidence));
  const identifier=process.env.CODEGHOST_TEST_DEBUG==='1'?'com.codeghost.dev':'com.codeghost.app';
  const workspace=path.join(root,'workspace'),local=path.join(root,'local'),storage=path.join(local,identifier,'persistent-kv');
  await mkdir(workspace);await mkdir(storage,{recursive:true});
  await writeFile(path.join(workspace,'package.json'),JSON.stringify({private:true,scripts:{test:'node check.cjs'}}));
  const required=outcome==='passed'?'NATIVE_QUALITY_OK':'DIFFERENT_EXPECTED_OUTPUT';
  await writeFile(path.join(workspace,'check.cjs'),`const fs=require('node:fs');if(fs.readFileSync('result.txt','utf8')!=='${required}')process.exit(1);console.log('independent fixture validation passed');`);
  const requests=[],failures=[];let passed=false,wrote=false;
  const server=createServer(async(request,response)=>{
    try{
      assert.equal(request.url,'/v1/chat/completions');assert.equal(request.headers.authorization,'Bearer synthetic-native-quality-key');
      let raw='';for await(const chunk of request){raw+=chunk;assert(raw.length<2097152);}
      const body=JSON.parse(raw);requests.push(body);let delta,finish='stop';
      if(body.max_tokens===1||body.max_completion_tokens===1)delta={content:'OK'};
      else if(!wrote){wrote=true;finish='tool_calls';delta={tool_calls:[{index:0,id:'quality-write-1',type:'function',
        function:{name:'write_file',arguments:JSON.stringify({path:'result.txt',content:'NATIVE_QUALITY_OK'})}}]};}
      else delta={content:'已完成文件写入与平台验证。'};
      response.writeHead(200,{'content-type':'text/event-stream'});
      response.end('data: '+JSON.stringify({choices:[{delta,finish_reason:finish}],usage:{prompt_tokens:200,completion_tokens:20,prompt_tokens_details:{cached_tokens:100}}})+'\n\ndata: [DONE]\n\n');
    }catch(error){failures.push(String(error));response.writeHead(500);response.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const save=(key,value)=>writeFile(path.join(storage,key.replaceAll('.','__')+'.json'),JSON.stringify(value));
    await save('codeghost.prefs.v1',{providerId:'oneapi',model:'quality-fixture',executionAccess:{accessScope:'project',computerEnabled:false}});
    await save('codeghost.provider-config.v1',{providers:{oneapi:{enabled:true,baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',
      protocol:'openai',models:['quality-fixture'],modelCapabilities:{'quality-fixture':{tools:true}}}}});
    await save('codeghost.model-routing.v1',{strategy:'standard',failoverEnabled:false});
    await save('codeghost.agent-settings.v1',{hooksEnabled:false,skillsEnabled:false,projectRulesEnabled:false,webSearchEnabled:false,mcpServers:[]});
    const environment={};for(const key of ['SYSTEMROOT','WINDIR','PATH','TEMP','TMP','COMSPEC','PATHEXT','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS'])
      if(process.env[key]!==undefined)environment[key]=process.env[key];
    Object.assign(environment,{LOCALAPPDATA:local,APPDATA:path.join(root,'roaming'),USERPROFILE:path.join(root,'profile'),
      CODEGHOST_API_KEY_ONEAPI:'synthetic-native-quality-key',NO_PROXY:'127.0.0.1,localhost'});
    const output=await promisify(execFile)(executable,['run','--prompt','Create result.txt containing NATIVE_QUALITY_OK, validate the project, then summarize.',
      '--workspace',workspace,'--max-rounds','4','--output-format','json','--allow-write'],
      {cwd:workspace,env:environment,windowsHide:true,timeout:90000,maxBuffer:2097152}).catch(error=>{
        if(outcome==='failed'&&error.code===1&&!error.killed)return error;
        throw error;
      });
    const result=JSON.parse(output.stdout);
    assert.equal(result.verification?.status,outcome,JSON.stringify(result.verification));
    assert.equal(result.success,outcome==='passed');
    assert.equal(result.exitCode,outcome==='passed'?0:1);
    assert(result.verification.checks.some(check=>check.status===outcome&&check.exitCode===(outcome==='passed'?0:1)));
    assert.equal(await readFile(path.join(workspace,'result.txt'),'utf8'),'NATIVE_QUALITY_OK');
    const quality=JSON.parse(await readFile(path.join(storage,'codeghost__cache-task-quality__v1.json'),'utf8'));
    const row=quality.receipts.at(-1);assert.equal(row.outcome,outcome);assert(row.requests>0);assert.match(row.contractDigest,/^[a-f0-9]{64}$/);
    assert(!JSON.stringify(quality).includes('check.cjs'));assert(!JSON.stringify(quality).includes(workspace));assert.deepEqual(failures,[]);
    const prefix=identifier==='com.codeghost.dev'?'debug-':'';
    await writeFile(path.join(evidence,prefix+(outcome==='passed'?'last-result.json':'last-failure-control.json')),JSON.stringify({status:'passed',identifier,expected,requests:requests.length,
      fileWritten:true,platformValidation:row.outcome,contractDigest:row.contractDigest,realProvider:'not_run',personalConfigurationRead:false},null,2));passed=true;
  }finally{
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    if(passed){assert.equal(path.dirname(await realpath(root)),await realpath(evidence));await rm(root,{recursive:true});}
  }
});
