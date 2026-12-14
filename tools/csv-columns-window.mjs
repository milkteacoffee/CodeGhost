import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepareConversion, revisionPlan, inspectRevision } from './csv-columns.mjs';

const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
$item = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($item.kind -in 'mode','confirm','probe-form') {
  $form = [Windows.Forms.Form]::new()
  try {
    $form.Text = $item.title
    $form.StartPosition = 'CenterScreen'
    $form.AutoScaleMode = 'Dpi'
    $form.ClientSize = [Drawing.Size]::new(720,360)
    $form.MinimumSize = [Drawing.Size]::new(710,260)
    $bar = [Windows.Forms.FlowLayoutPanel]::new()
    $bar.Dock = 'Bottom'
    $bar.Height = 54
    $bar.Padding = [Windows.Forms.Padding]::new(8)
    $bar.FlowDirection = 'RightToLeft'
    $bar.WrapContents = $false
    $preview = [Windows.Forms.TextBox]::new()
    $preview.Multiline = $true
    $preview.ReadOnly = $true
    $preview.ScrollBars = 'Vertical'
    $preview.Dock = 'Fill'
    $preview.Text = $item.text.Replace([string][char]10, [Environment]::NewLine)
    $form.Controls.Add($preview)
    $form.Controls.Add($bar)
    foreach ($choice in $item.choices) {
      $button = [Windows.Forms.Button]::new()
      $button.Text = $choice.label
      $button.Width = 104
      $button.Height = 30
      $button.DialogResult = $choice.result
      $bar.Controls.Add($button)
      if ($choice.result -eq 'Cancel') {
        $form.CancelButton = $button
        $form.ActiveControl = $button
      }
    }
    if ($item.probe) { [Console]::Write($bar.Controls.Count); return }
    [Console]::Write($form.ShowDialog().ToString())
  } finally { $form.Dispose() }
} elseif ($item.kind -in 'open','save','probe') {
  $d = if ($item.kind -eq 'open') { [Windows.Forms.OpenFileDialog]::new() } else { [Windows.Forms.SaveFileDialog]::new() }
  try {
    $d.Title = $item.title
    $d.Filter = $item.ext.ToUpperInvariant() + '|*.' + $item.ext
    $d.DefaultExt = $item.ext
    $d.RestoreDirectory = $true
    if ($item.kind -eq 'probe') { [Console]::Write($d.Title); return }
    if ($item.kind -eq 'save') {
      $d.OverwritePrompt = $false
      $d.FileName = $item.name
    }
    if ($d.ShowDialog() -eq 'OK') { [Console]::Write($d.FileName) }
  } finally { $d.Dispose() }
} else {
  [void][Windows.Forms.MessageBox]::Show($item.text,$item.title,'OK',$item.icon)
}`;

export function dialog(item) {
  if (item.kind === 'saved' || item.kind === 'undo') item = { ...item,kind:'confirm' };
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const reply = execFileSync(shell, ['-NoProfile','-NonInteractive','-STA','-Command',script],
    { input: JSON.stringify(item), encoding: 'utf8', windowsHide: true, stdio: ['pipe','pipe','pipe'] });
  if (item.kind === 'mode' || item.kind === 'confirm') {
    return item.choices.find(choice => choice.result === reply)?.value;
  }
  return reply;
}

const cancel = { label:'取消', result:'Cancel' };
export const direction = { kind:'mode', title:'CodeGhost · CSV 列整理',
  text:'处理新批次  ·  复验包内样本\n核对新批次  ·  复验包内样本和本批预期\n\n修订列规则  ·  另存新版本\n导入列规则  ·  生成含样本的工具包\n导出列规则  ·  仅保留列名和顺序',
  choices:[cancel,{label:'导出列规则',result:'No',value:'export'},{label:'导入列规则',result:'Yes',value:'import'},
    {label:'修订列规则',result:'Retry',value:'revise'},{label:'核对新批次',result:'Ignore',value:'check'},
    {label:'处理新批次',result:'OK',value:'run'}] };

export function wizard(mode, ask = dialog) {
  if (mode === undefined) {
    mode = ask(direction);
    if (!mode) return;
  }
  if (!['import','export','run','check','revise'].includes(mode)) throw Error('使用 import、export、revise、check 或 run');
  const importing = mode === 'import';
  const labels = importing ? ['列规则','首批输入','首批预期结果','第二批输入','第二批预期结果'] : ['内含样本的工具包'];
  if (mode === 'run' || mode === 'check') labels.push('新批次输入');
  if (mode === 'check') labels.push('本批独立预期结果');
  const sources = [];
  let expectedHash, expectedRuleHash, revisionPackage;
  for (const [index,label] of labels.entries()) {
    const file = ask({kind:'open',title:'CodeGhost · ' + (index+1) + '/' + labels.length + '  ' + label,
      ext:importing || index > 0 ? 'csv' : 'json'});
    if (!file) return;
    sources.push(file);
    if (mode === 'revise' && index === 0) {
      const {pkg,hash} = revisionPlan(file);
      expectedHash = hash;
      revisionPackage = pkg;
      labels.push('新版列规则');
    }
    if (mode === 'revise' && index === 1) {
      const change = inspectRevision(revisionPackage.contract,file);
      expectedRuleHash = change.ruleHash;
      if (change.changedOutput) labels.push(...revisionPackage.cases.map((c,i)=>'历史输入 '+(i+1)+' 的新预期 · '+JSON.stringify(c.label)));
      labels.push('新批次输入','新批次预期');
    }
  }
  const prepared = prepareConversion([mode,...sources],expectedHash,expectedRuleHash);
  const ext = importing || prepared.revision ? 'json' : 'csv';
  const mappings = prepared.output.map((name,index) =>
    '输出第 '+(index+1)+' 列 ← 输入第 '+(prepared.input.indexOf(name)+1)+' 列  '+JSON.stringify(name));
  const omitted = prepared.input.filter(name => !prepared.output.includes(name));
  while (true) {
    const filename = ask({kind:'save',title:'另存为新文件',ext,name:prepared.revision ? 'tool-v'+prepared.revision.version+'.json' : importing ? 'tool.json' : prepared.batch ? 'result.csv' : 'columns.csv'});
    if (!filename) return;
    const name = path.basename(filename);
    if (path.extname(filename).toLowerCase() !== '.'+ext || !/^[a-zA-Z0-9_.-]+$/.test(name) || name.includes('..')) {
      ask({kind:'notice',title:'请更换文件名',icon:'Warning',
        text:'请使用英文字母、数字、点、下划线或短横线，避免连续的点。扩展名为 .'+ext});
      continue;
    }
    const text = ['样本复验通过',filename,
      prepared.batch ? ['输入文件  '+sources[1], '复验样本 '+prepared.batch.verifiedCases+' 组，输出 '+prepared.batch.counts.accepted+' 行',
        prepared.batch.expectedSha256 ? '本批预期一致  '+sources[2] : '未核对本批独立预期'].join('\n')
        : prepared.revision ? '版本 '+prepared.revision.version+'，复验 '+prepared.revision.verifiedCases+' 组。含原始样本与历次预期。\n原输出列  '+JSON.stringify(prepared.revision.previous)
        : importing ? '工具包包含原始样本和预期结果。' : '仅导出列名和顺序，不含样本及验证策略。',
      ...(prepared.revision?.reordered ? ['原输入列  '+JSON.stringify(prepared.revision.previousInput),
        '新输入列  '+JSON.stringify(prepared.input), '新包内的历史输入已按列名重排，旧包保持不变。'] : []),
      '输出列  '+JSON.stringify(prepared.output),mappings.join('\n'),
      '未选列  '+JSON.stringify(omitted)].join('\n\n');
    if (ask({kind:'confirm',title:'确认保存 · CodeGhost',text,
      choices:[cancel,{label:'保存新文件',result:'OK',value:'ok'}]}) !== 'ok') return;
    let result;
    try { result = prepared.save(filename,true); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      ask({kind:'notice',title:'文件已存在',text:'原文件已保留，请选择新文件名。',icon:'Warning'});
      continue;
    }
    const {undo,...receipt} = result;
    const action = ask({kind:'saved',title:'保存成功',text:filename,
      choices:[{label:'完成',result:'Cancel'},{label:'撤销本次保存',result:'Retry',value:'undo'}]});
    if (action !== 'undo') return receipt;
    const confirmed = ask({kind:'undo',title:'撤销本次保存',
      text:'将本次输出移至同目录下的独立备份文件夹。\n\n'+filename,
      choices:[cancel,{label:'移至备份',result:'OK',value:'move'}]});
    if (confirmed !== 'move') return receipt;
    let backup;
    try { backup = undo(); }
    catch {
      ask({kind:'notice',title:'撤销未完成',text:'文件已变化或无法移动，请检查输出位置。\n\n'+filename,icon:'Warning'});
      return { ...receipt, undoStatus:'blocked' };
    }
    ask({kind:'notice',title:'已移至备份',text:backup,icon:'Information'});
    return { ...receipt, undoStatus:'moved',backup };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { wizard(process.argv[2]); }
  catch (error) {
    process.exitCode = 1;
    const text = error.message === 'Header mismatch' ? '表头名称或顺序与规则不符，请核对输入文件。'
      : error.message === 'Sample verification failed' ? '样本复验未通过，请核对工具包和预期结果。'
      : error.code === 'EEXIST' ? '文件已存在，请选择新文件名。'
      : error instanceof SyntaxError ? '工具包格式无效。' : error.code ? '文件或窗口操作失败。' : error.message;
    dialog({kind:'notice',title:'CSV 转换失败',text,icon:'Error'});
  }
}
