import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { verificationDigest } from '../api/verificationIdentity';

const samples = ['', 'abc', '中文🚲', '\uD800a\uDC00', 'a'.repeat(63), 'b'.repeat(64), 'c'.repeat(65), '前缀'.repeat(2048)];
test('浏览器算法保留标准SHA-256与UTF-8替换语义，块边界身份一致', () => {
  for (const text of samples) assert.equal(verificationDigest(text), createHash('sha256').update(text).digest('hex'));
});

test('原生摘要入口与纯JS身份相同；畸形或失败回执不能静默替换证据', () => {
  for (const mode of ['valid', 'invalid', 'throw']) {
    const script = `import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
      const mode=${JSON.stringify(mode)},samples=${JSON.stringify(samples)};
      globalThis.__codeghostSha256Text=text=>{if(mode==='invalid')return 'bad';if(mode==='throw')throw Error('native-unavailable');return createHash('sha256').update(text).digest('hex');};
      const {verificationDigest}=await import('./src/api/verificationIdentity.ts');
      for(const text of samples){if(mode==='valid')assert.equal(verificationDigest(text),createHash('sha256').update(text).digest('hex'));
        else assert.throws(()=>verificationDigest(text),mode==='throw'?/native-unavailable/:/SHA-256/);}`;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: process.cwd(), encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
  }
});
