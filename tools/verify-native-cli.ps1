param(
    [string]$Executable = "$PSScriptRoot/../app/src-tauri/target/debug/codeghost.exe"
)
$ErrorActionPreference = 'Stop'
$binary = (Resolve-Path -LiteralPath $Executable).Path
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('codeghost-native-cli-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixture | Out-Null
# 保留隔离夹具供故障排查，不删除用户目录，不改父进程环境。
function Invoke-Fixture([string[]]$Arguments, [string]$InputLine = '') {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $binary
    $start.WorkingDirectory = $fixture
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.RedirectStandardInput = $true
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    $start.Environment['LOCALAPPDATA'] = $fixture
    $start.Environment['PATH'] = ''
    $start.Environment['CODEGHOST_HOME'] = $fixture
    $start.Environment['CODEGHOST_NODE'] = (Join-Path $fixture 'missing-node.exe')
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $start
    if (-not $process.Start()) { throw '无法启动原生 CLI' }
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    if ($InputLine) { $process.StandardInput.WriteLine($InputLine) }
    $process.StandardInput.Close()
    if (-not $process.WaitForExit(15000)) {
        $process.Kill($true)
        $process.WaitForExit()
        throw '原生 CLI 验证超时'
    }
    $result = [pscustomobject]@{ Code = $process.ExitCode; Out = $stdout.GetAwaiter().GetResult(); Error = $stderr.GetAwaiter().GetResult() }
    $process.Dispose()
    return $result
}
$help = Invoke-Fixture @('run', '--help')
if ($help.Code -ne 0 -or $help.Out -notmatch '--allow-write') { throw "帮助失败：$($help | ConvertTo-Json -Compress)" }
$invalid = Invoke-Fixture @('run', '--unknown')
if ($invalid.Code -ne 2) { throw "未知参数退出码错误：$($invalid.Code)" }
foreach ($format in @('json', 'stream-json', 'text')) {
    $result = Invoke-Fixture @('run', '-p', '检查隔离配置', '-o', $format)
    if ($result.Code -ne 3) { throw "缺配置退出码错误：$($result | ConvertTo-Json -Compress)" }
    if ($format -ne 'text') {
        $parsed = $result.Out | ConvertFrom-Json
        if ($parsed.exitCode -ne 3 -or $parsed.success -ne $false) { throw '结构化输出与退出码不一致' }
        if ($format -eq 'stream-json' -and $parsed.type -ne 'result') { throw '缺少最终事件' }
    } elseif ($result.Out -notmatch '未配置') { throw '缺配置说明缺失' }
}
$short = Invoke-Fixture @('-p', '检查简写入口', '-o', 'json')
if ($short.Code -ne 3 -or ($short.Out | ConvertFrom-Json).exitCode -ne 3) { throw '无子命令的 -p 入口未正确执行' }
$checkpoints = Invoke-Fixture @('checkpoint', 'list')
if ($checkpoints.Code -ne 0 -or ($checkpoints.Out | ConvertFrom-Json).data.Count -ne 0) { throw '空工作区检查点列表错误' }
$unauthorized = Invoke-Fixture @('checkpoint', 'restore', 'missing')
if ($unauthorized.Code -ne 2) { throw '检查点恢复未要求显式授权' }
$missing = Invoke-Fixture @('checkpoint', 'restore', 'missing', '--allow-write')
if ($missing.Code -ne 1 -or ($missing.Out | ConvertFrom-Json).success -ne $false) { throw '缺失检查点未报告失败' }
$sample = Join-Path $fixture 'checkpoint.txt'
[IO.File]::WriteAllText($sample, '检查点原始内容')
# 通过旧内部桥创建，以确认新旧入口使用同一份检查点，不手造存储结构。
$created = Invoke-Fixture -Arguments @('checkpoint', '--workspace', $fixture, '--allow-write') -InputLine '{"operation":"create","run_id":"cli-fixture","paths":["checkpoint.txt"]}'
if ($created.Code -ne 0 -or ($created.Out | ConvertFrom-Json).success -ne $true) { throw '旧内部桥创建检查点失败' }
[IO.File]::WriteAllText($sample, '等待恢复的修改')
$listed = Invoke-Fixture @('checkpoint', 'list')
if ($listed.Code -ne 0 -or ($listed.Out | ConvertFrom-Json).data[0].runId -ne 'cli-fixture') { throw '新入口未读取旧桥检查点' }
$denied = Invoke-Fixture @('checkpoint', 'restore', 'cli-fixture')
if ($denied.Code -ne 2 -or [IO.File]::ReadAllText($sample) -ne '等待恢复的修改') { throw '未授权恢复改变了文件' }
$restored = Invoke-Fixture @('checkpoint', 'restore', 'cli-fixture', '--allow-write')
if ($restored.Code -ne 0 -or [IO.File]::ReadAllText($sample) -ne '检查点原始内容') { throw '恢复未还原真实文件' }
$source = Join-Path $fixture 'main.rs'
[IO.File]::WriteAllText($source, 'pub fn pelican_cycle() {}')
$indexed = Invoke-Fixture @('index')
$status = $indexed.Out | ConvertFrom-Json
if ($indexed.Code -ne 0 -or $status.data.files -lt 1 -or $status.data.symbols -lt 1 -or $null -eq $status.data.scan) { throw '建立索引或扫描统计失败' }
[IO.File]::WriteAllText($source, 'pub fn pelican_refreshed() {}')
$refreshed = Invoke-Fixture @('index', '--refresh')
if ($refreshed.Code -ne 0) { throw '刷新索引失败' }
$symbols = Invoke-Fixture -Arguments @('inspect', '--workspace', $fixture) -InputLine '{"operation":"search_symbols","query":"pelican_refreshed","max_results":10}'
if ($symbols.Code -ne 0 -or ($symbols.Out | ConvertFrom-Json).data.items.Count -ne 1) { throw '共享索引未反映刷新后的源文件' }
if ([IO.File]::ReadAllText($source) -ne 'pub fn pelican_refreshed() {}') { throw '索引改变了源文件' }
$invalidIndex = Invoke-Fixture @('index', '--refresh', '--refresh')
if ($invalidIndex.Code -ne 2) { throw '重复索引参数未拒绝' }
foreach ($mode in @('--code', '--symbols', '--content')) {
    $searched = Invoke-Fixture @('search', 'pelican_refreshed', $mode, '--limit', '1')
    $report = $searched.Out | ConvertFrom-Json
    if ($searched.Code -ne 0 -or $report.data.items.Count -ne 1) { throw "检索模式失败：$mode" }
    if ($mode -eq '--content' -and $null -eq $report.data.summary) { throw '内容检索缺少省略统计' }
}
$invalidSearch = Invoke-Fixture @('search', '[', '--content')
if ($invalidSearch.Code -ne 2) { throw '非法正则未按用法错误拒绝' }
foreach ($flags in @(@('doctor'), @('doctor', '--allow-write'))) {
    $doctor = Invoke-Fixture $flags
    $report = $doctor.Out | ConvertFrom-Json
    if ($doctor.Code -ne 3 -or $report.data.networkRequests -ne 0 -or $report.data.readiness.provider.configured -ne $false) { throw '自检缺配置或网络声明错误' }
    if ($flags.Count -eq 1 -and $report.data.readiness.tools.writeTools -ne 0) { throw '只读自检错误声明写入工具' }
    if ($flags.Count -gt 1 -and $report.data.readiness.tools.writeTools -lt 1) { throw '写模式自检未投影白名单' }
}
$invalidDoctor = Invoke-Fixture @('doctor', '--unknown')
if ($invalidDoctor.Code -ne 2) { throw '自检非法参数未拒绝' }
$unsetConfig = Invoke-Fixture @('config', 'get', 'power')
if ($unsetConfig.Code -ne 3) { throw '未保存偏好未返回配置缺失' }
$setConfig = Invoke-Fixture @('config', 'set', 'power', '极限')
if ($setConfig.Code -ne 0) { throw '保存普通偏好失败' }
$getConfig = Invoke-Fixture @('config', 'get', 'power')
if ($getConfig.Code -ne 0 -or ($getConfig.Out | ConvertFrom-Json).value -ne '极限') { throw '跨进程偏好读取失败' }
$badConfig = Invoke-Fixture @('config', 'set', 'thinking', 'yes')
if ($badConfig.Code -ne 2) { throw '非法类型未拒绝' }
$secretConfig = Invoke-Fixture @('config', 'set', 'apiKey', 'fixture-secret')
if ($secretConfig.Code -ne 2 -or $secretConfig.Out.Contains('fixture-secret')) { throw '敏感配置拒绝或脱敏失败' }
$reviewMissing = Invoke-Fixture @('review', '--staged')
if ($reviewMissing.Code -ne 3) { throw '审查缺配置未返回 3' }
$reviewInvalid = Invoke-Fixture @('review', '--allow-write')
if ($reviewInvalid.Code -ne 2) { throw '审查意外接受写授权参数' }
$reviewHelp = Invoke-Fixture @('review', '--help')
if ($reviewHelp.Code -ne 0 -or !$reviewHelp.Out.Contains('只读')) { throw '审查帮助失败' }
[pscustomobject]@{ Status = 'passed'; Cases = 32; Executable = $binary; Fixture = $fixture; ExternalNodePath = 'unavailable'; Scope = '启动、帮助、错误输出、简写、检查点恢复、索引刷新、三种检索、本地自检、配置读写、审查参数；不含模型任务和跨机验收' } | ConvertTo-Json
