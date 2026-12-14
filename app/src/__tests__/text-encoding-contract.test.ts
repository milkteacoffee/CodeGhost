import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readAgentFile } from '../api/agentFileRead';
import { parseBatchReadFiles, readFilesTool } from '../api/batchFileRead';
import { fileEncoding, FILE_ENCODINGS } from '../api/fileEncoding';
import { readFileIdentity } from '../api/fs';

const revision='a'.repeat(64),context={workspacePath:'D:/synthetic-encoding'};

test('编码白名单统一，批量按文件传递明确编码，非法编码在读取前失败',async()=>{
  for (const label of FILE_ENCODINGS) assert.equal(fileEncoding(label.toLowerCase()),label);
  for (const label of ['','utf-32','iso-2022-jp',null,4,{},'x'.repeat(100)]) assert.throws(()=>fileEncoding(label));
  assert.equal(fileEncoding(undefined),undefined);assert.equal(fileEncoding('auto'),'auto');
  assert.deepEqual(parseBatchReadFiles({files:[{path:'legacy.ts',encoding:'shift_jis'}]}),[{path:'legacy.ts',encoding:'Shift_JIS'}]);
  let reads=0;
  await assert.rejects(readFilesTool({files:[{path:'legacy.ts',encoding:'utf-32'}]},context,async()=>{reads++;return 'wrong';}));
  assert.equal(reads,0);
  await readFilesTool({files:[{path:'legacy.ts',encoding:'GBK'}]},context,async(path,root,mode,encoding)=>{
    assert.equal(path,'legacy.ts');assert.equal(root,context.workspacePath);assert.equal(encoding,'GBK');return '合成';
  });
});

test('小文件读取保留原始编码与SHA身份，错误身份回执被拒绝',async()=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,'window');
  let malformed=false;
  Object.defineProperty(globalThis,'window',{configurable:true,value:{__TAURI_INTERNALS__:{invoke:async(command:string,args:any)=>{
    assert.equal(command,'read_file');assert.equal(args.encoding,'gb18030');
    return {success:true,data:'中文=合成\r\n',text_identity:{encoding:'gb18030',bomBytes:0,guessed:false,roundtrip:true,rawSha256:malformed?'bad':revision,sourceBytes:11}};
  }}}});
  try {
    const value:any=await readAgentFile({path:'legacy.txt',encoding:'gb18030'},context);
    assert.equal(value.text,'中文=合成\r\n');assert.equal(value.text_identity.rawSha256,revision);
    malformed=true;await assert.rejects(readFileIdentity('legacy.txt',context.workspacePath,undefined,'gb18030'),/身份回执无效/);
  } finally { if(saved) Object.defineProperty(globalThis,'window',saved);else Reflect.deleteProperty(globalThis,'window'); }
});

test('转码页使用宿主原字节end续读，Unicode长度不能充当字节偏移',async()=>{
  for (const encoding of ['UTF-16LE','UTF-16BE','gb18030','Shift_JIS']) {
    const first:any=await readAgentFile({path:'large.txt',byte_offset:0,encoding},context,undefined,async request=>{
      assert.equal(request.encoding,encoding);assert.equal(request.maxCharacters,10000);assert.equal(request.maxLines,200);
      return {text:'合成🙂\r\n',offset:0,end:14,next:14,totalBytes:28,revision,encoding,windowApplied:true,encodingGuessed:false};
    });
    assert.equal(first.next_read.byte_offset,14);assert.equal(first.next_read.encoding,encoding);
    const second:any=await readAgentFile(first.next_read,context,undefined,async request=>{
      assert.equal(request.offset,14);assert.equal(request.revision,revision);
      return {text:'后页',offset:14,end:28,next:null,totalBytes:28,revision,encoding,windowApplied:true};
    });
    assert.equal(second.next_read,null);assert.equal(second.truncated,false);
  }
});

test('伪造窗口标记不能放大字符或行数预算，旧编码缺少窗口回执明确失败',async()=>{
  for (const text of ['x'.repeat(10001),'x\n'.repeat(201)]) {
    await assert.rejects(readAgentFile({path:'large',byte_offset:0},context,undefined,async()=>({text,offset:0,end:20002,next:null,totalBytes:20002,revision,encoding:'UTF-16LE',windowApplied:true})),/预算/);
  }
  await assert.rejects(readAgentFile({path:'large',byte_offset:0},context,undefined,async()=>({text:'合成',offset:0,end:4,next:null,totalBytes:4,revision,encoding:'GBK'})),/仅支持 UTF-8/);
});
