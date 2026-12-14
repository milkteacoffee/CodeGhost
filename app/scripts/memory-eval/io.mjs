import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';

export function readConnection(stream = process.stdin, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const input = createInterface({ input: stream, terminal: false });
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) reject(error); else resolve(value);
      input.close();
    };
    const timer = setTimeout(() => finish(Error('CONNECTION_INPUT_TIMEOUT')), timeoutMs);
    input.once('line', line => {
      try { finish(null, JSON.parse(line)); } catch { finish(Error('CONNECTION_INPUT_INVALID')); }
    });
    input.once('close', () => finish(Error('CONNECTION_INPUT_CLOSED')));
    input.once('error', () => finish(Error('CONNECTION_INPUT_FAILED')));
  });
}

export function safeJson(value, secrets = []) {
  const text = JSON.stringify(value, null, 2) + '\n';
  for (const secret of secrets) {
    if (!secret) continue;
    assert.ok(!text.includes(secret) && !text.includes(JSON.stringify(secret).slice(1, -1)), 'SECRET_IN_OUTPUT_REFUSED');
  }
  return text;
}
export function writeEvidence(file, value, secrets = []) {
  const serialized = safeJson(value, secrets);
  writeFileSync(file, serialized, { flag: 'wx' });
}
