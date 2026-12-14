import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
export const spec = JSON.parse(readFileSync(new URL('./format-spec.json', import.meta.url), 'utf8'));
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function ensure(value, message) { if (!value) throw new Error(message); }
export const size = value => Buffer.byteLength(value, 'utf8');
export const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function keys(value, names) {
  ensure(value && typeof value === 'object' && !Array.isArray(value), 'Expected object');
  ensure(Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name)), 'Unknown or missing field');
}
export function strictParse(text) {
  let position = 0;
  const whitespace = () => { while (/[ \t\r\n]/.test(text[position] || '!')) position += 1; };
  const string = () => { const start = position++; let escaped = false;
    while (position < text.length) { const char = text[position++]; if (char === '"' && !escaped) { const result = JSON.parse(text.slice(start, position)); ensure(result.isWellFormed(),'Invalid Unicode scalar'); return result; } escaped = char === String.fromCharCode(92) && !escaped; }
    throw Error('Unterminated JSON string'); };
  const value = depth => {
    ensure(depth < 64, 'JSON depth limit'); whitespace(); const char = text[position];
    if (char === '"') return string();
    if (char === '{' || char === '[') {
      position += 1; whitespace(); const object = char === '{'; const result = object ? Object.create(null) : []; const end = object ? '}' : ']';
      if (text[position] === end) { position += 1; return result; }
      while (position < text.length) {
        whitespace(); let name;
        if (object) { ensure(text[position] === '"', 'JSON key expected'); name = string(); ensure(!Object.hasOwn(result, name), 'Duplicate JSON key'); whitespace(); ensure(text[position++] === ':', 'JSON colon expected'); }
        const item = value(depth + 1); if (object) result[name] = item; else result.push(item);
        whitespace(); if (text[position] === end) { position += 1; return result; } ensure(text[position++] === ',', 'JSON comma expected');
      }
      throw Error('Unterminated JSON');
    }
    const token = text.slice(position).match(/^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/)?.[0];
    ensure(token, 'JSON value expected'); position += token.length; return JSON.parse(token);
  };
  const result = value(0); whitespace(); ensure(position === text.length, 'Trailing JSON'); return result;
}
const integer = value => typeof value === 'string' && /^[0-9]+$/.test(value) && BigInt(value) <= 18446744073709551615n;
const name = value => typeof value === 'string' && value.trim() && size(value) <= 160 && ![...value].some(char => { const code = char.codePointAt(0); return code < 32 || code >= 127 && code <= 159; });
const uniqueNames = values => values.every(name) && new Set(values).size === values.length;
export function validateContract(contract) {
  keys(contract, ['schemaVersion','toolId','name','delimiter','fields','output','filters','uniqueKey','policies']);
  ensure(contract.schemaVersion === 1 && typeof contract.toolId === 'string' && /^[a-z][a-z0-9_-]{2,47}$/.test(contract.toolId) && name(contract.name), 'Contract identity');
  ensure(['comma','semicolon','tab'].includes(contract.delimiter), 'Delimiter');
  ensure(Array.isArray(contract.fields) && contract.fields.length >= 1 && contract.fields.length <= spec.columns, 'Fields limit');
  for (const field of contract.fields) { keys(field,['name','kind','required']); ensure(['string','nonNegativeInteger'].includes(field.kind) && typeof field.required === 'boolean','Field type'); }
  const names = contract.fields.map(field => field.name); ensure(uniqueNames(names), 'Field names');
  ensure(Array.isArray(contract.output) && contract.output.length >= 1 && contract.output.length <= spec.columns,'Output limit');
  for (const mapping of contract.output) { keys(mapping,['from','to']); ensure(names.includes(mapping.from),'Mapping source'); }
  ensure(uniqueNames(contract.output.map(mapping => mapping.to)), 'Mapping names');
  ensure(Array.isArray(contract.uniqueKey) && uniqueNames(contract.uniqueKey) && contract.uniqueKey.every(key => names.includes(key)), 'Unique key');
  ensure(Array.isArray(contract.filters) && contract.filters.length <= 16,'Filters limit');
  for (const filter of contract.filters) {
    keys(filter,['field','op','value']); const field = contract.fields.find(field => field.name === filter.field);
    ensure(field && ['eq','ne','gt','ge','lt','le'].includes(filter.op) && typeof filter.value === 'string' && size(filter.value) <= spec.fieldBytes,'Filter');
    ensure(['eq','ne'].includes(filter.op) || field.kind === 'nonNegativeInteger','Numeric comparison');
    ensure(field.kind !== 'nonNegativeInteger' || integer(filter.value),'Numeric value');
  }
  keys(contract.policies,['unknownColumns','invalidRows','duplicateKeys','blankRows','formulaCells']);
  ensure(JSON.stringify(Object.values(contract.policies).sort()) === JSON.stringify(['fail','fail','reject','reject','reject']), 'Policies');
  ensure(contract.policies.unknownColumns === 'reject' && contract.policies.invalidRows === 'fail' && contract.policies.duplicateKeys === 'fail' && contract.policies.blankRows === 'reject' && contract.policies.formulaCells === 'reject','Policies');
  return contract;
}
export function references(caseItem) {
  return [...caseItem.inputs,...[caseItem.expected,...caseItem.revisions.map(item => item.previous)].filter(item => item.kind === 'output').map(item => item.blob)];
}
export function validatePackage(packageItem) {
  keys(packageItem,['schemaVersion','format','engine','runtime','license','sourceId','version','highWatermark','contract','lineage','cases','blobs']);
  ensure(packageItem.schemaVersion === spec.schemaVersion && packageItem.format === spec.format,
    'Unsupported package format. Re-export as codeghost-open-tool-v1 or upgrade the receiving runtime.');
  ensure(packageItem.engine === spec.engine && packageItem.contract?.schemaVersion === 1,
    'Unsupported rule engine or contract. Expected csv-rules-v1 and contract version 1.');
  ensure(packageItem.runtime === spec.runtime, 'Unsupported runtime declaration. Expected Node 22 or 24 built-ins v1.');
  ensure(spec.licenses.includes(packageItem.license) && digest(packageItem.sourceId) && Number.isInteger(packageItem.version) && packageItem.version >= 1 && packageItem.version <= packageItem.highWatermark && packageItem.highWatermark <= spec.versions && Number.isInteger(packageItem.highWatermark),'License/version');
  validateContract(packageItem.contract);
  ensure(Array.isArray(packageItem.blobs) && packageItem.blobs.length >= 1 && packageItem.blobs.length <= spec.blobs,'Blob limit');
  const blobs = new Map(); let total = 0;
  for (const blob of packageItem.blobs) {
    keys(blob,['name','sha256','bytes','content']); ensure(digest(blob.sha256) && blob.name === blob.sha256 + '.csv' && Number.isInteger(blob.bytes) && blob.bytes >= 0 && blob.bytes <= spec.fileBytes && !blobs.has(blob.sha256),'Blob path/size/duplicate');
    ensure(blob.content === null || typeof blob.content === 'string' && size(blob.content) === blob.bytes && sha(Buffer.from(blob.content)) === blob.sha256,'Blob digest');
    total += blob.bytes; blobs.set(blob.sha256,blob);
  }
  ensure(total <= spec.sourceBytes,'Source bytes');
  ensure(Array.isArray(packageItem.cases) && packageItem.cases.length >= 2 && packageItem.cases.length <= spec.cases,'Case limit');
  const ids = new Set(); const used = new Set(); const ordinary = new Set(); const holdout = []; let caseBytes = 0;
  const expected = item => { ensure(item?.kind === 'reject' || item?.kind === 'output','Expectation kind'); keys(item,item.kind === 'reject' ? ['kind'] : ['kind','blob']); };
  for (const item of packageItem.cases) {
    keys(item,['id','label','role','originVersion','inputs','expected','revisions']);
    ensure(typeof item.id === 'string' && size(item.id) >= 1 && size(item.id) <= 128 && !ids.has(item.id) && typeof item.label === 'string' && item.label.trim() && size(item.label) <= 160 && digest(item.originVersion),'Case identity'); ids.add(item.id);
    ensure(['protected','newRule','historyError','holdout'].includes(item.role) && Array.isArray(item.inputs) && item.inputs.length >= 1 && item.inputs.length <= spec.inputFiles && Array.isArray(item.revisions) && item.revisions.length <= spec.revisions,'Case role/count');
    expected(item.expected);
    for (const revision of item.revisions) { keys(revision,['previous','reason','at']); expected(revision.previous); ensure(typeof revision.reason === 'string' && revision.reason.trim() && size(revision.reason) <= 4000 && Number.isSafeInteger(revision.at) && revision.at >= 0,'Revision'); }
    for (const input of item.inputs) { if (item.role === 'holdout') holdout.push(input.sha256); else ordinary.add(input.sha256); }
    for (const reference of references(item)) { keys(reference,['sha256','bytes']); ensure(blobs.get(reference.sha256)?.bytes === reference.bytes,'Reference'); used.add(reference.sha256); caseBytes += reference.bytes; }
  }
  ensure(caseBytes <= spec.sourceBytes && used.size === blobs.size && holdout.length && ordinary.size && holdout.every(hash => !ordinary.has(hash)),'Case bytes/independence/unused blob');
  ensure(Array.isArray(packageItem.lineage) && packageItem.lineage.length >= 1 && packageItem.lineage.length <= spec.lineage,'Lineage limit'); const nodes = new Map();
  for (const node of packageItem.lineage) {
    keys(node,['sourceId','parentId','version','payloadIncluded']); ensure(digest(node.sourceId) && (node.parentId === null || digest(node.parentId) && node.parentId !== node.sourceId) && Number.isInteger(node.version) && node.version >= 1 && node.version <= packageItem.highWatermark && !nodes.has(node.sourceId) && node.payloadIncluded === (node.sourceId === packageItem.sourceId),'Lineage'); nodes.set(node.sourceId,node);
  }
  ensure(nodes.get(packageItem.sourceId)?.version === packageItem.version,'Current lineage');
  for (const node of nodes.values()) { const seen = new Set(); let current = node; while (current) { ensure(!seen.has(current.sourceId),'Lineage cycle'); seen.add(current.sourceId); current = nodes.get(current.parentId); } }
  return packageItem;
}
export { integer };
