import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withModelCredential } from '../api/keyring';

test('模型每次发送重新绑定正文，取消和发送异常都撤销凭据', async () => {
  const url='https://api.openai.com/v1/responses';
  const calls:string[]=[];
  const ticket='cg-ticket-'+'a'.repeat(64);
  let abort:AbortController|undefined;
  Object.assign(globalThis,{window:{__TAURI_INTERNALS__:{invoke:async (command:string,args:Record<string,unknown>)=>{
    calls.push(command);
    if(command==='prepare_model_credential'){
      assert.deepEqual(args,{providerId:'openai',url,method:'POST',body:'{}'});
      abort?.abort();
      return ticket;
    }
    assert.deepEqual(args,{ticket});
  }}}});
  const init={method:'POST',headers:{Authorization:'Bearer cg-model-ref:openai'},body:'{}'};
  await assert.rejects(withModelCredential(url,init,async (request,brokered)=>{
    assert.equal(brokered,true);
    assert.equal(new Headers(request.headers).get('authorization'),'Bearer '+ticket);
    assert.equal(request.redirect,'error');
    throw Error('fixture send failure');
  }),/fixture send failure/);
  abort=new AbortController();
  await assert.rejects(withModelCredential(url,{...init,signal:abort.signal},async()=>{assert.fail('取消后不得外发');}),/abort/i);
  assert.deepEqual(calls,['prepare_model_credential','discard_model_credential','prepare_model_credential','discard_model_credential']);
});
