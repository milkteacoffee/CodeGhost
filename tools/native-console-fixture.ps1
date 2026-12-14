param(
    [Parameter(Mandatory = $true)][string]$Binary,
    [Parameter(Mandatory = $true)][string]$Fixture,
    [Parameter(Mandatory = $true)][ValidateSet('com.codeghost.app', 'com.codeghost.dev')][string]$Identifier,
    [Parameter(Mandatory = $true)][ValidateSet('run', 'chat', 'break')][string]$Scenario,
    [switch]$Worker
)
$ErrorActionPreference = 'Stop'
if (-not [IO.Path]::IsPathRooted($Binary) -or -not (Test-Path -LiteralPath $Binary -PathType Leaf)) {
    throw '必须显式选择存在的候选EXE'
}
if (-not [IO.Path]::IsPathRooted($Fixture) -or -not (Test-Path -LiteralPath $Fixture -PathType Container)) {
    throw '必须提供新建的隔离验收目录'
}
$config = Get-Content -LiteralPath (Join-Path $Fixture 'fixture-config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
function Stop-FixtureChild([int]$OwnerPid) {
    $ownedPath = Join-Path $Fixture 'owned-child.json'
    if (-not (Test-Path -LiteralPath $ownedPath)) { return }
    $owned = Get-Content -LiteralPath $ownedPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($owned.workerPid -ne $OwnerPid -or $owned.pid -eq $OwnerPid) { throw '拒绝清理身份不明的子进程' }
    $running = Get-Process -Id $owned.pid -ErrorAction SilentlyContinue
    if (-not $running) { return }
    try {
        if ($running.HasExited) { return }
        if ([string]$running.StartTime.ToUniversalTime().Ticks -ne $owned.startTicks -or
            -not [string]::Equals($running.MainModule.FileName, $Binary, [StringComparison]::OrdinalIgnoreCase)) {
            throw '子进程PID已被重用，拒绝清理'
        }
        $running.Kill()
        if (-not $running.WaitForExit(3000)) { throw '隔离子进程清理超时' }
    } finally { $running.Dispose() }
}

if (-not $Worker) {
    $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'),
        '-Worker', '-Binary', ('"' + $Binary + '"'), '-Fixture', ('"' + $Fixture + '"'),
        '-Identifier', $Identifier, '-Scenario', $Scenario)
    $startOptions = @{ FilePath = (Join-Path $PSHOME 'powershell.exe'); ArgumentList = $arguments;
        WindowStyle = 'Hidden'; PassThru = $true; RedirectStandardError = (Join-Path $Fixture 'controller-error.txt');
        RedirectStandardOutput = (Join-Path $Fixture 'controller-output.txt') }
    $workerProcess = Start-Process @startOptions
    $workerHandle = $workerProcess.Handle
    try {
        if (-not $workerProcess.WaitForExit(75000)) { throw '隔离控制台验证超时' }
        if ($workerProcess.ExitCode -ne 0) { throw "隔离控制台验证失败：退出码 [$($workerProcess.ExitCode)]" }
    } finally {
        if (-not $workerProcess.HasExited) {
            $workerProcess.Kill()
            if (-not $workerProcess.WaitForExit(3000)) { throw '隔离控制器清理超时' }
        }
        Stop-FixtureChild $workerProcess.Id
        $workerProcess.Dispose()
    }
    exit 0
}
Add-Type @'
using System;
using System.Linq;
using System.Runtime.InteropServices;
public static class ConsoleFixture {
    private delegate bool ControlHandler(uint kind);
    private static readonly ControlHandler Handler = kind => kind == 0 || kind == 1;
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint GetConsoleProcessList([Out] uint[] processes, uint count);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetConsoleCtrlHandler(ControlHandler handler, bool add);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GenerateConsoleCtrlEvent(uint kind, uint group);
    public static uint[] RequireProcesses(uint[] expected) {
        var processes = new uint[16];
        uint count = GetConsoleProcessList(processes, (uint)processes.Length);
        if (count == 0 || count > processes.Length) {
            throw new InvalidOperationException("Cannot inventory isolated console");
        }
        var actual = processes.Take((int)count).OrderBy(value => value).ToArray();
        if (!actual.SequenceEqual(expected.OrderBy(value => value))) {
            throw new InvalidOperationException("Unknown or missing console process; refusing signal");
        }
        return actual;
    }
    public static void ProtectController() {
        if (!SetConsoleCtrlHandler(Handler, true)) {
            throw new InvalidOperationException("Cannot protect isolated controller");
        }
    }
}
'@
$report = @{ workerPid = $PID; signals = @(); survivedFirst = $false; recovered = $false; survivedReset = $false }
$report.initialProcesses = @([ConsoleFixture]::RequireProcesses(@([uint32]$PID)))
$rejectedMismatch = $false
try { [void][ConsoleFixture]::RequireProcesses(@([uint32]$PID, [uint32]0)) }
catch [System.Management.Automation.MethodInvocationException] { $rejectedMismatch = $true }
if (-not $rejectedMismatch) { throw '控制台PID护栏没有拒绝未知进程清单' }
$report.guardRejectedMismatch = $rejectedMismatch
$sessionPath = Join-Path $config.environment.LOCALAPPDATA ($Identifier + '\persistent-kv\codeghost__sessions.json')

function Wait-FixtureCondition([scriptblock]$Condition, [string]$Message) {
    $deadline = [DateTime]::UtcNow.AddSeconds(8)
    while (-not (& $Condition)) {
        if ($child.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw $Message }
        Start-Sleep -Milliseconds 25
    }
}

function Get-FixtureMessages {
    if (-not (Test-Path -LiteralPath $sessionPath)) { return @() }
    $saved = Get-Content -LiteralPath $sessionPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if (@($saved.work).Count -ne 1) { throw '中断和恢复没有使用同一个会话' }
    if ($saved.PSObject.Properties['historyFormat']) {
        if ($saved.historyFormat -ne 1) { throw '未知会话历史格式' }
        $pages = Join-Path $config.environment.LOCALAPPDATA ($Identifier + '\history-v1\pages')
        foreach ($page in $saved.work[0].pages) {
            if ($page.hash -cnotmatch '^[a-f0-9]{64}$') { throw '会话历史页标识无效' }
            $file = Join-Path $pages ($page.hash + '.json')
            $bytes = [IO.File]::ReadAllBytes($file)
            $sha = [Security.Cryptography.SHA256]::Create()
            try { $hash = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '') }
            finally { $sha.Dispose() }
            if ($hash -ne $page.hash) { throw '会话历史页摘要不匹配' }
            $items = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
            if (@($items).Count -ne @($page.messages).Count) { throw '会话历史页数量不匹配' }
            foreach ($item in $items) { $item }
        }
        return
    }
    return @($saved.work[0].messages)
}

function Send-FixtureInput([string]$Text) {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Text + [Environment]::NewLine)
    $child.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $child.StandardInput.BaseStream.Flush()
}

function Send-FixtureSignal([uint32]$Kind) {
    $processes = @([ConsoleFixture]::RequireProcesses(@([uint32]$PID, [uint32]$child.Id)))
    $signal = @{ kind = $Kind; processes = $processes; sentAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
    $report.signals += $signal
    $signalPath = Join-Path $Fixture 'console-signals.json'
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $signalPath -Encoding UTF8
    if (-not [ConsoleFixture]::GenerateConsoleCtrlEvent($Kind, 0)) { throw '发送真实控制台信号失败' }
}

function Wait-FixtureCancellation([int]$Count, [int]$RequestId) {
    Wait-FixtureCondition {
        $messages = @(Get-FixtureMessages)
        $stopped = @($messages | Where-Object { $_.t -ne 'user' -and $_.text -match '中断' }).Count
        return $stopped -eq $Count -and (Test-Path -LiteralPath (Join-Path $Fixture "request-$RequestId-closed.json"))
    } 'chat中断后没有保存会话并关闭连接'
    Start-Sleep -Milliseconds 100
    if ($child.HasExited) { throw '停止当前任务却退出了chat' }
}

$info = New-Object System.Diagnostics.ProcessStartInfo
$info.FileName = $Binary
$info.Arguments = 'run -p "' + $config.firstPrompt + '" -o stream-json'
if ($Scenario -eq 'chat') { $info.Arguments = 'chat'; $info.RedirectStandardInput = $true }
$info.WorkingDirectory = Join-Path $Fixture 'workspace'
$info.UseShellExecute = $false
$info.RedirectStandardOutput = $true
$info.RedirectStandardError = $true
$info.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$info.StandardErrorEncoding = [System.Text.Encoding]::UTF8
$info.EnvironmentVariables.Clear()
foreach ($property in $config.environment.PSObject.Properties) {
    $info.EnvironmentVariables[$property.Name] = [string]$property.Value
}
$child = New-Object System.Diagnostics.Process
$child.StartInfo = $info
$started = $false
try {
    [void]$child.Start()
    $started = $true
    $report.pid = $child.Id
    @{ pid = $child.Id; workerPid = $PID; startTicks = [string]$child.StartTime.ToUniversalTime().Ticks } |
        ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Fixture 'owned-child.json') -Encoding UTF8
    $stdout = $child.StandardOutput.ReadToEndAsync()
    $stderr = $child.StandardError.ReadToEndAsync()
    [ConsoleFixture]::ProtectController()
    if ($Scenario -eq 'chat') { Send-FixtureInput $config.firstPrompt }
    Wait-FixtureCondition { Test-Path -LiteralPath (Join-Path $Fixture 'request-1-ready') } 'CLI没有进入流式请求等待'
    $kind = 0
    if ($Scenario -eq 'break') { $kind = 1 }
    Send-FixtureSignal $kind
    if ($Scenario -eq 'chat') {
        Wait-FixtureCancellation 1 1
        $report.survivedFirst = $true
        Send-FixtureInput $config.recoveryPrompt
        Wait-FixtureCondition {
            $matches = @(Get-FixtureMessages | Where-Object {
                $_.t -ne 'user' -and $_.text.Contains($config.recoveryText)
            })
            return $matches.Count -eq 1
        } 'chat没有完成恢复任务或丢失原会话'
        $report.recovered = -not $child.HasExited
        Send-FixtureInput $config.finalPrompt
        Wait-FixtureCondition { Test-Path -LiteralPath (Join-Path $Fixture 'request-3-ready') } 'chat没有进入再次停止任务'
        Send-FixtureSignal 0
        Wait-FixtureCancellation 2 3
        $report.survivedReset = $true
        Send-FixtureSignal 0
    }
    if (-not $child.WaitForExit(5000)) { throw 'CLI没有在中断后退出' }
    $report.exitCode = $child.ExitCode
} catch {
    $report.error = $_.Exception.Message
    throw
} finally {
    if ($started -and -not $child.HasExited) {
        $report.forcedCleanup = $true
        $child.Kill()
        if (-not $child.WaitForExit(3000)) { throw '隔离CLI清理超时' }
    }
    foreach ($item in @(@{ task = $stdout; name = 'stdout'; file = 'child-output.txt' },
        @{ task = $stderr; name = 'stderr'; file = 'child-error.txt' })) {
        if ($item.task) {
            if (-not $item.task.Wait(3000)) { throw '隔离CLI输出收集超时' }
            $report[$item.name] = $item.task.Result
            $item.task.Result | Set-Content -LiteralPath (Join-Path $Fixture $item.file) -Encoding UTF8
        }
    }
    $resultPath = Join-Path $Fixture 'console-result.json'
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $resultPath -Encoding UTF8
    $child.Dispose()
}
exit 0
