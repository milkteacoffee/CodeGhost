import assert from 'node:assert/strict';
import test from 'node:test';
import { applyColumnRecipe, exportColumnRecipe, readColumnRecipe } from '../api/columnRecipe';
import { initialLocalToolContract } from '../api/localToolTypes';

test('带 BOM、引号和逗号的列规则往返，保留工具身份而不沿用旧过滤', () => {
  const text = 'id,"品,名","尺""寸"\r\n"尺""寸",id\r\n';
  const old = initialLocalToolContract();
  old.uniqueKey = ['sku'];
  const next = applyColumnRecipe(old, '\uFEFF' + text);
  assert.equal(next.toolId, old.toolId);
  assert.deepEqual(next.uniqueKey, []);
  assert.deepEqual(old.uniqueKey, ['sku']);
  assert.equal(exportColumnRecipe(next), text);
  assert.deepEqual(next.output.map(m => m.to), ['尺"寸','id']);
  assert.throws(() => exportColumnRecipe(old));
  assert.throws(() => exportColumnRecipe({...next, filters:[{field:'id', op:'eq', value:'test'}]}));
  assert.throws(() => exportColumnRecipe({...next, output:[{from:'id', to:'new'}]}));
});

test('拒绝缺列、空列、重复、公式、异常引号、额外记录和超限规则', () => {
  for (const text of ['a,b\nc','a,\na','a,a\na','a,b\na,a',' =1,b\nb','"a"b\nb','a\na\nrow',
    'a,b\n','x'.repeat(65537), Array.from({length:65},(_,i)=>'c'+i).join(',')+'\nc1']) {
    assert.throws(()=>readColumnRecipe(text));
  }
});
