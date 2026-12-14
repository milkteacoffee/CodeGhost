import { ensure, spec, size } from './schema.mjs';
export const delimiterOf = contract => ({comma:',',semicolon:';',tab:'\t'})[contract.delimiter];
export function parseCsv(bytes, delimiter) {
  let text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes); if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  ensure(!text.includes('\0'),'CSV NUL'); const rows = []; let row = []; let field = ''; let state = 'start'; let fieldBytes = 0;
  const finishField = () => { row.push(field); field = ''; fieldBytes = 0; state = 'start'; ensure(row.length <= spec.columns,'CSV columns'); };
  const finishRow = () => { ensure(state !== 'start' || row.length || field,'Blank CSV row'); finishField(); rows.push(row); row = []; ensure(rows.length <= spec.rows + 1,'CSV rows'); };
  for (let position = 0; position < text.length; position += 1) {
    const char = text[position]; const quoted = state === 'quoted';
    if (!quoted && (char === '\n' || char === '\r')) { if (char === '\r') ensure(text[++position] === '\n','Bare CR'); finishRow(); }
    else if (!quoted && char === delimiter) finishField();
    else if (state === 'start' && char === '"') state = 'quoted';
    else if (state === 'quoted' && char === '"') state = 'closed';
    else {
      ensure(!(state === 'closed' && char !== '"') && !(state === 'bare' && char === '"'),'Quote position');
      if (state === 'closed' && char === '"') state = 'quoted'; else if (state === 'start') state = 'bare';
      const codepoint = text.codePointAt(position); const value = String.fromCodePoint(codepoint); field += value; fieldBytes += size(value); if (value.length === 2) position += 1;
      ensure(fieldBytes <= spec.fieldBytes,'CSV field bytes');
    }
  }
  ensure(state !== 'quoted','Unclosed CSV quote'); if (state !== 'start' || row.length || field) finishRow(); ensure(rows.length,'Empty CSV'); return rows;
}
export function rowText(row, delimiter) {
  return row.map(value => (row.length === 1 && value === '') || value.includes(delimiter) || /["\r\n]/.test(value)
    ? '"' + value.replaceAll('"', '""') + '"' : value).join(delimiter) + '\r\n';
}
export function encodeCsv(rows, delimiter) { const output = Buffer.from('\ufeff' + rows.map(row => rowText(row,delimiter)).join('')); ensure(output.length <= spec.outputBytes,'CSV output bytes'); return output; }
