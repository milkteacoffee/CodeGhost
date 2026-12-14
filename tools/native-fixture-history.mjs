import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// Read only the pages referenced by this isolated CLI fixture's catalog.
export async function readFixtureSessions(data) {
  const catalog = JSON.parse(await readFile(join(data, 'codeghost__sessions.json'), 'utf8'));
  if (catalog.historyFormat === undefined) return catalog;
  assert.equal(catalog.historyFormat, 1);
  for (const kind of ['work', 'code']) {
    for (const [i, session] of catalog[kind].entries()) {
      const messages = [];
      for (const page of session.pages) {
        assert.match(page.hash, /^[a-f0-9]{64}$/);
        const bytes = await readFile(join(data, '..', 'history-v1', 'pages', page.hash + '.json'));
        assert.equal(createHash('sha256').update(bytes).digest('hex'), page.hash, '历史页摘要不匹配');
        const items = JSON.parse(bytes.toString('utf8'));
        assert.ok(Array.isArray(items));
        assert.equal(items.length, page.messages.length);
        messages.push(...items);
      }
      catalog[kind][i] = { ...session.meta, messages };
    }
  }
  return catalog;
}
