import { Select } from './ui/Select';
import { describeLocalTool, type LocalToolContract, type FieldKind, type LocalToolFilter } from '../api/localToolTypes';

export function LocalToolRules({ contract, disabled, onChange, lockToolId = false, editableFields = false }: {
  contract: LocalToolContract; disabled: boolean; onChange: (contract: LocalToolContract) => void; lockToolId?: boolean; editableFields?: boolean;
}) {
  const patch = (change: Partial<LocalToolContract>) => onChange({ ...contract, ...change });
  const mapping = (index: number, change: Partial<LocalToolContract['output'][number]>) =>
    patch({ output: contract.output.map((item, position) => position === index ? { ...item, ...change } : item) });
  const filter = (index: number, change: Partial<LocalToolFilter>) =>
    patch({ filters: contract.filters.map((item, position) => position === index ? { ...item, ...change } : item) });

  return <div className="local-tool-rules">
    <div className="local-tool-grid">
      <label>工具名称<input value={contract.name} maxLength={80} disabled={disabled}
        onChange={event => patch({ name: event.target.value })} /></label>
      <label>工具标识<input value={contract.toolId} maxLength={48} disabled={disabled || lockToolId}
        onChange={event => patch({ toolId: event.target.value })} aria-describedby="local-tool-id-help" /></label>
    </div>
    <p id="local-tool-id-help" className="local-tool-hint">标识为 3～48 位小写字母、数字、下划线或短横线，以字母开头。</p>
    <h3>输入字段与校验</h3>
    <p className="local-tool-hint">{editableFields ? '列结构变化须明确授权并回归旧样本；按实际 CSV 顺序编辑字段。' : '先点击“本地预览”，再“采用输入列名”。'}列顺序必须一致；类型仅校验，不转换原值。</p>
    <div className="local-tool-table"><table><thead><tr><th>字段</th><th>类型</th><th>必填</th><th>重复键</th></tr></thead>
      <tbody>{contract.fields.map((field, index) => <tr key={index}>
        <td>{editableFields ? <input aria-label={'输入字段 ' + (index + 1)} value={field.name} disabled={disabled} onChange={event => patch({
          fields: contract.fields.map((item, position) => position === index ? { ...item, name: event.target.value } : item),
          output: contract.output.map(item => item.from === field.name ? { ...item, from: event.target.value } : item),
          filters: contract.filters.map(item => item.field === field.name ? { ...item, field: event.target.value } : item),
          uniqueKey: contract.uniqueKey.map(name => name === field.name ? event.target.value : name),
        })} /> : <span className="local-tool-cell">{field.name}</span>}</td>
        <td><Select value={field.kind} disabled={disabled} aria-label={field.name + ' 类型'} onChange={event => patch({
          fields: contract.fields.map((item, position) => position === index ? { ...item, kind: event.target.value as FieldKind } : item),
        })}><option value="string">原样文本</option><option value="nonNegativeInteger">非负整数（0 有效）</option></Select></td>
        <td><input type="checkbox" checked={field.required} disabled={disabled} aria-label={field.name + ' 必填'}
          onChange={event => patch({ fields: contract.fields.map((item, position) => position === index ? { ...item, required: event.target.checked } : item) })} /></td>
        <td><input type="checkbox" checked={contract.uniqueKey.includes(field.name)} disabled={disabled} aria-label={field.name + ' 加入重复键'}
          onChange={event => patch({ uniqueKey: event.target.checked ? [...contract.uniqueKey, field.name]
            : contract.uniqueKey.filter(name => name !== field.name) })} /></td>
      </tr>)}</tbody></table></div>
    {editableFields && <div className="local-tool-rule-row"><button disabled={disabled || contract.fields.length >= 64} onClick={() => {
      const name = 'field_' + (contract.fields.length + 1); patch({ fields: [...contract.fields, { name, kind: 'string', required: true }] });
    }}>添加末尾输入字段</button><button disabled={disabled || contract.fields.length <= 1} onClick={() => {
      const name = contract.fields.at(-1)!.name; patch({ fields: contract.fields.slice(0, -1), output: contract.output.filter(item => item.from !== name),
        filters: contract.filters.filter(item => item.field !== name), uniqueKey: contract.uniqueKey.filter(item => item !== name) });
    }}>移除末尾输入字段</button></div>}
    <h3>选择输出字段 / 重命名</h3>
    {contract.output.map((item, index) => <div key={index} className="local-tool-rule-row">
      <label className="sr-only" htmlFor={'tool-map-from-' + index}>输出 {index + 1} 来源字段</label>
      <Select id={'tool-map-from-' + index} value={item.from} disabled={disabled} onChange={event => mapping(index, { from: event.target.value })}>
        {contract.fields.map(field => <option key={field.name}>{field.name}</option>)}
      </Select><span aria-hidden="true">→</span>
      <input aria-label={'输出 ' + (index + 1) + ' 列名'} value={item.to} disabled={disabled}
        onChange={event => mapping(index, { to: event.target.value })} />
      <button type="button" disabled={disabled || contract.output.length <= 1} aria-label={'移除输出 ' + item.to}
        onClick={() => patch({ output: contract.output.filter((_, position) => position !== index) })}>移除</button>
    </div>)}
    <button type="button" disabled={disabled || contract.output.length >= 64} onClick={() => patch({
      output: [...contract.output, { from: contract.fields[0]?.name || '', to: '新列' }],
    })}>添加输出字段</button>
    <h3>明确条件过滤（全部满足才保留）</h3>
    {!contract.filters.length && <p className="local-tool-hint">当前不筛除任何有效记录，不会自动删除零库存。</p>}
    {contract.filters.map((item, index) => <div key={index} className="local-tool-rule-row local-tool-filter">
      <Select aria-label={'过滤 ' + (index + 1) + ' 字段'} value={item.field} disabled={disabled} onChange={event => filter(index, { field: event.target.value })}>
        {contract.fields.map(field => <option key={field.name}>{field.name}</option>)}
      </Select>
      <Select aria-label={'过滤 ' + (index + 1) + ' 比较'} value={item.op} disabled={disabled} onChange={event => filter(index, { op: event.target.value as LocalToolFilter['op'] })}>
        <option value="eq">等于</option><option value="ne">不等于</option><option value="gt">大于</option>
        <option value="ge">大于等于</option><option value="lt">小于</option><option value="le">小于等于</option>
      </Select>
      <input aria-label={'过滤 ' + (index + 1) + ' 字面值'} value={item.value} disabled={disabled} onChange={event => filter(index, { value: event.target.value })} />
      <button type="button" disabled={disabled} onClick={() => patch({ filters: contract.filters.filter((_, position) => position !== index) })}>移除</button>
    </div>)}
    <button type="button" disabled={disabled || contract.filters.length >= 16} onClick={() => patch({
      filters: [...contract.filters, { field: contract.fields[0]?.name || '', op: 'eq', value: '' }],
    })}>添加过滤条件</button>
    <details className="local-tool-details" open><summary>确认这些白话规则</summary>
      <ul>{describeLocalTool(contract).map((line, index) => <li key={index}>{line}</li>)}</ul>
    </details>
  </div>;
}
