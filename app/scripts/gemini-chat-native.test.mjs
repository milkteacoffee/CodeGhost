import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,readFile,realpath,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';

test('准确新包原生Agent完成Gemini两轮函数与签名回传，使用独立本机合成上游',async()=>{
  const executable=process.env.CODEGHOST_NATIVE_EXE,expected=process.env.CODEGHOST_NATIVE_EXPECTED_SHA;
  assert.ok(executable&&path.isAbsolute(executable));assert.match(expected??'',/^[a-f0-9]{64}$/);
  assert.equal(createHash('sha256').update(await readFile(executable)).digest('hex'),expected);
  const evidence=path.resolve(import.meta.dirname,'../../.dgb-local/gemini-native-runtime');await mkdir(evidence,{recursive:true});
  const root=await mkdtemp(path.join(evidence,'case-'));assert.equal(path.dirname(await realpath(root)),await realpath(evidence));
  const workspace=path.join(root,'workspace'),local=path.join(root,'local'),storage=path.join(local,'com.codeghost.app/persistent-kv');
  await mkdir(workspace);await mkdir(storage,{recursive:true});await writeFile(path.join(workspace,'fixture.txt'),'native-gemini-fixture-content');
  const requests=[],failures=[];let passed=false;
  const server=createServer(async(request,response)=>{
    try{
      assert.equal(request.url,'/v1beta/models/gemini-fixture:streamGenerateContent?alt=sse');
      assert.equal(request.headers['x-goog-api-key'],'synthetic-native-gemini-key');assert.equal(request.headers.authorization,undefined);
      let raw='';for await(const chunk of request){raw+=chunk;assert(raw.length<2097152);}
      const body=JSON.parse(raw);requests.push(body);
      assert.equal(body.messages,undefined);assert(Array.isArray(body.contents));
      const previous=body.contents.flatMap(content=>content.parts??[]),result=previous.find(part=>part.functionResponse);
      let parts;
      if(result){
        const call=previous.find(part=>part.functionCall);assert.equal(call.thoughtSignature,'opaque-native-fixture-signature');
        assert.equal(call.functionCall.id,'fixture-read-1');assert.equal(result.functionResponse.id,'fixture-read-1');
        assert.equal(result.functionResponse.name,'read_file');assert(JSON.stringify(result.functionResponse.response).includes('native-gemini-fixture-content'));
        parts=[{text:'NATIVE_GEMINI_OK'}];
      }else if(body.generationConfig.maxOutputTokens===1){parts=[{text:'OK'}];}
      else{
        assert(body.tools[0].functionDeclarations.some(tool=>tool.name==='read_file'&&tool.parametersJsonSchema));
        parts=[{functionCall:{id:'fixture-read-1',name:'read_file',args:{path:'fixture.txt'}},thoughtSignature:'opaque-native-fixture-signature'}];
      }
      response.writeHead(200,{'content-type':'text/event-stream'});
      response.end('data: '+JSON.stringify({responseId:'fixture-'+requests.length,modelVersion:'gemini-fixture',
        candidates:[{index:0,content:{role:'model',parts},finishReason:'STOP'}],
        usageMetadata:{promptTokenCount:100,candidatesTokenCount:10,cachedContentTokenCount:80}})+'\n\n');
    }catch(error){failures.push(String(error));response.writeHead(500);response.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const save=(key,value)=>writeFile(path.join(storage,key.replaceAll('.','__')+'.json'),JSON.stringify(value));
    await save('codeghost.prefs.v1',{providerId:'oneapi',model:'gemini-fixture',executionAccess:{accessScope:'project',computerEnabled:false}});
    await save('codeghost.provider-config.v1',{providers:{oneapi:{enabled:true,baseUrl:'http://127.0.0.1:'+server.address().port+'/v1beta',
      protocol:'gemini',models:['gemini-fixture'],modelCapabilities:{'gemini-fixture':{tools:true}}}}});
    await save('codeghost.model-routing.v1',{strategy:'standard',failoverEnabled:false});
    await save('codeghost.agent-settings.v1',{hooksEnabled:false,skillsEnabled:false,projectRulesEnabled:false,webSearchEnabled:false,mcpServers:[]});
    const environment={};
    for(const key of ['SYSTEMROOT','WINDIR','PATH','TEMP','TMP','COMSPEC','PATHEXT','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS'])if(process.env[key]!==undefined)environment[key]=process.env[key];
    Object.assign(environment,{LOCALAPPDATA:local,APPDATA:path.join(root,'roaming'),USERPROFILE:path.join(root,'profile'),
      CODEGHOST_API_KEY_ONEAPI:'synthetic-native-gemini-key',NO_PROXY:'127.0.0.1,localhost'});
    const output=await promisify(execFile)(executable,['run','--prompt','Read fixture.txt then reply NATIVE_GEMINI_OK.','--workspace',workspace,
      '--max-rounds','2','--output-format','json','--allow-write'],{cwd:workspace,env:environment,windowsHide:true,timeout:90000,maxBuffer:2097152});
    const result=JSON.parse(output.stdout);assert.equal(result.success,true,result.error);assert.match(result.text??result.result??'',/NATIVE_GEMINI_OK/);
    assert.equal(requests.filter(body=>body.generationConfig.maxOutputTokens!==1).length,2);assert.deepEqual(failures,[]);
    await writeFile(path.join(evidence,'last-result.json'),JSON.stringify({status:'passed',expected,requests:requests.length,
      nativeFunctionRoundTrip:true,realProvider:'not_run',personalConfigurationRead:false},null,2));passed=true;
  }finally{
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    if(passed){assert.equal(path.dirname(await realpath(root)),await realpath(evidence));await rm(root,{recursive:true});}
  }
});
