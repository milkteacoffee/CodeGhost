import { ensure, integer, spec, validateContract, sha } from './schema.mjs';
import { parseCsv, encodeCsv, delimiterOf, rowText } from './csv.mjs';
const whitespace = new Set([9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288]);
export function formula(value) { let index = 0; while (index < value.length && whitespace.has(value.charCodeAt(index))) index += 1; return /^[\t\r\n]/.test(value) || /^[=+@-]/.test(value.slice(index)); }
export function execute(contract, inputs, check = () => {}) {
  validateContract(contract); ensure(inputs.length >= 1 && inputs.length <= spec.inputFiles,'Input count');
  const delimiter = delimiterOf(contract); const headers = contract.fields.map(field => field.name); const output = [contract.output.map(item => item.to)];
  ensure(output[0].every(value => !formula(value)),'Output formula'); let encoded = 3 + Buffer.byteLength(rowText(output[0],delimiter));
  const counts = {processed:0,accepted:0,rejected:0,skipped:0}; const seen = new Set();
  for (const input of inputs) {
    check(); ensure(input.length <= spec.fileBytes,'Input size'); const rows = parseCsv(input,delimiter); ensure(JSON.stringify(rows[0]) === JSON.stringify(headers),'Header mismatch');
    for (const row of rows.slice(1)) {
      check(); counts.processed += 1; ensure(counts.processed <= spec.rows,'Rows limit');
      if (row.length !== headers.length || row.some((value,index) => formula(value) || contract.fields[index].required && !value || contract.fields[index].kind === 'nonNegativeInteger' && (value || contract.fields[index].required) && !integer(value))) { counts.rejected += 1; continue; }
      if (contract.uniqueKey.length) {
        const key = contract.uniqueKey.map(name => row[headers.indexOf(name)]); const signature = JSON.stringify(key);
        if (key.some(value => !value) || seen.has(signature)) { counts.rejected += 1; continue; } seen.add(signature);
      }
      let keep = true;
      for (const filter of contract.filters) {
        const position = headers.indexOf(filter.field); const numeric = contract.fields[position].kind === 'nonNegativeInteger'; const value = row[position];
        if (numeric && !integer(value)) { keep = false; break; }
        const left = numeric ? BigInt(value) : value; const right = numeric ? BigInt(filter.value) : filter.value;
        const comparison = numeric ? (left === right ? 0 : left < right ? -1 : 1) : Buffer.compare(Buffer.from(left),Buffer.from(right));
        keep = {eq:comparison === 0,ne:comparison !== 0,gt:comparison > 0,ge:comparison >= 0,lt:comparison < 0,le:comparison <= 0}[filter.op]; if (!keep) break;
      }
      if (!keep) { counts.skipped += 1; continue; }
      const projected = contract.output.map(item => row[headers.indexOf(item.from)]); encoded += Buffer.byteLength(rowText(projected,delimiter)); ensure(encoded <= spec.outputBytes,'Output limit');
      output.push(projected); counts.accepted += 1;
    }
  }
  check(); return {rows:output,counts,output:counts.rejected ? null : encodeCsv(output,delimiter)};
}
export function verifyPackage(packageItem, bytes, check = () => {}) {
  return packageItem.cases.map(item => {
    check(); let result;
    try { result = execute(packageItem.contract,item.inputs.map(source => { ensure(bytes.has(source.sha256),'Missing input'); return bytes.get(source.sha256); }),check); }
    catch (error) { check(); if (item.expected.kind === 'reject') return {caseId:item.id,passed:true,rejected:true,outputSha256:null,differenceCount:0}; throw error; }
    if (item.expected.kind === 'reject') return {caseId:item.id,passed:!result.output,rejected:!result.output,outputSha256:result.output ? sha(result.output) : null,differenceCount:0};
    ensure(bytes.has(item.expected.blob.sha256),'Missing independent expected'); const expected = parseCsv(bytes.get(item.expected.blob.sha256),delimiterOf(packageItem.contract)); let differenceCount = 0;
    for (let rowIndex = 0; rowIndex < Math.max(result.rows.length,expected.length); rowIndex += 1) {
      for (let column = 0; column < Math.max(result.rows[rowIndex]?.length || 0,expected[rowIndex]?.length || 0); column += 1) if (result.rows[rowIndex]?.[column] !== expected[rowIndex]?.[column]) differenceCount += 1;
    }
    return {caseId:item.id,passed:!!result.output && !differenceCount,rejected:!result.output,outputSha256:result.output ? sha(result.output) : null,differenceCount};
  });
}
