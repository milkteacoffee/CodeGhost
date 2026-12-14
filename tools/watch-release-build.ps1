param(
  [Parameter(Mandatory=$true)][string]$WorkerScript,
  [Parameter(Mandatory=$true)][string]$EvidenceDirectory,
  [Parameter(Mandatory=$true)][string]$WorkDirectory,
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{40}$')][string]$SourceCommit,
  [ValidateRange(0,86400)][double]$CarriedSeconds = 0,
  [ValidateRange(0,3600)][double]$PreparationSeconds = 0,
  [ValidateRange(60,86400)][int]$InitialBudgetSeconds = 1800,
  [ValidateRange(1,3600)][int]$ExtensionSeconds = 600,
  [ValidateRange(60,86400)][int]$MaximumBudgetSeconds = 7200,
  [ValidateRange(30,3600)][int]$InactivitySeconds = 600,
  [ValidateRange(1,30)][int]$PollSeconds = 5
)
$ErrorActionPreference = 'Stop'
if ($InitialBudgetSeconds -gt $MaximumBudgetSeconds) { throw 'Initial budget exceeds maximum' }
$evidence = (Resolve-Path -LiteralPath $EvidenceDirectory).ProviderPath
$worker = (Resolve-Path -LiteralPath $WorkerScript).ProviderPath
$workspace = (Resolve-Path -LiteralPath $WorkDirectory).ProviderPath
$lock = [IO.File]::Open((Join-Path $evidence 'build-watch.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
$approvalPath = Join-Path $evidence 'build-authorization.json'
$approval = Get-Content -LiteralPath $approvalPath -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $approval.approved -or $approval.kind -ne 'user-explicit' -or -not $approval.automaticExtensions -or $approval.sourceCommit -ne $SourceCommit) { throw 'Standing build authorization required' }
$resultPath = Join-Path $evidence 'windows-result.json'
if (Test-Path -LiteralPath $resultPath) {
  $prior = Get-Content -LiteralPath $resultPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($prior.sourceCommit -ne $SourceCommit -or $CarriedSeconds -lt [double]$prior.seconds) { throw 'Retries must carry all prior elapsed time for the same source' }
  $attempt = [DateTimeOffset]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')
  foreach ($name in @('windows-result.json','windows.stdout.log','windows.stderr.log','resume-timing.json','build-authorization.json')) {
    $file = Join-Path $evidence $name
    if (Test-Path -LiteralPath $file) { Copy-Item -LiteralPath $file -Destination (Join-Path $evidence ($attempt+'-'+$name)) -ErrorAction Stop }
  }
}
$carried = $CarriedSeconds + $PreparationSeconds
if ($carried -ge $MaximumBudgetSeconds - 5) { throw 'Cumulative build allowance exhausted' }
function Write-Report($Path, $Value) {
  [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
}
$stdout = Join-Path $evidence 'windows.stdout.log'
$stderr = Join-Path $evidence 'windows.stderr.log'
$startedAt = [DateTimeOffset]::UtcNow
$stopwatch = [Diagnostics.Stopwatch]::StartNew()
$budget = $InitialBudgetSeconds
while ($budget -le $carried + 5 -and $budget -lt $MaximumBudgetSeconds) { $budget = [Math]::Min($MaximumBudgetSeconds,$budget+$ExtensionSeconds) }
$approval.cumulativeBudgetMs = $budget * 1000
Write-Report $approvalPath $approval
$timing = [ordered]@{ carriedSeconds=$CarriedSeconds; preparationAllowanceSeconds=$PreparationSeconds; resumedAt=$startedAt.ToString('o'); cumulativeBudgetMs=$budget*1000; pausedForAuthorization=$true }
Write-Report (Join-Path $evidence 'resume-timing.json') $timing
$process = $null
$exitCode = 1
$reason = 'worker-error'
$extensions = @()
$lastActivity = 0.0
$previous = @{}
$previousLogSignature = ''
$watchError = $null
try {
  $arguments = @('-NoProfile','-ExecutionPolicy','Bypass','-File',('"' + $worker + '"'))
  $process = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $arguments -WorkingDirectory $workspace -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
  $null = $process.Handle
  while (-not $process.WaitForExit($PollSeconds * 1000)) {
    $now = $stopwatch.Elapsed.TotalSeconds
    $elapsed = $carried + $now
    $all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,KernelModeTime,UserModeTime,ReadTransferCount,WriteTransferCount,WorkingSetSize)
    $ids = @{}; $ids[[int]$process.Id] = $true
    do {
      $count = $ids.Count
      foreach ($item in $all) { if ($ids.ContainsKey([int]$item.ParentProcessId)) { $ids[[int]$item.ProcessId] = $true } }
    } while ($ids.Count -gt $count)
    $owned = @($all | Where-Object { $ids.ContainsKey([int]$_.ProcessId) })
    $current = @{}; $cpuDelta = 0.0; $ioDelta = 0.0
    foreach ($item in $owned) {
      $key = [int]$item.ProcessId
      $cpu = ([double]$item.KernelModeTime + [double]$item.UserModeTime) / 10000000
      $io = [double]$item.ReadTransferCount + [double]$item.WriteTransferCount
      $current[$key] = @{ cpu=$cpu; io=$io }
      if ($previous.ContainsKey($key)) { $cpuDelta += [Math]::Max(0,$cpu-$previous[$key].cpu); $ioDelta += [Math]::Max(0,$io-$previous[$key].io) }
      else { $cpuDelta += $cpu; $ioDelta += $io }
    }
    $previous = $current
    $signature = (@($stdout,$stderr) | ForEach-Object { $file=Get-Item -LiteralPath $_; "$($file.Length):$($file.LastWriteTimeUtc.Ticks)" }) -join '|'
    if ($signature -ne $previousLogSignature -or $cpuDelta -ge 0.1 -or $ioDelta -ge 1048576) { $lastActivity = $now }
    $previousLogSignature = $signature
    $idle = $now - $lastActivity
    Write-Report (Join-Path $evidence 'windows-progress.json') ([ordered]@{ at=[DateTimeOffset]::UtcNow.ToString('o'); cumulativeSeconds=$elapsed; budgetSeconds=$budget; idleSeconds=$idle; cpuSecondsSincePoll=$cpuDelta; ioBytesSincePoll=$ioDelta; processCount=$owned.Count; extensions=$extensions })
    if ($elapsed -ge $MaximumBudgetSeconds - 5) { $reason='maximum-cumulative-time'; $exitCode=124; break }
    if ($idle -ge $InactivitySeconds) { $reason='inactive-process-tree'; $exitCode=124; break }
    if ($elapsed -ge $budget - 5) {
      $next = [Math]::Min($MaximumBudgetSeconds,$budget+$ExtensionSeconds)
      $extensions += @{ at=[DateTimeOffset]::UtcNow.ToString('o'); previousSeconds=$budget; nextSeconds=$next; idleSeconds=$idle; reason='worker active within inactivity threshold' }
      $budget = $next; $approval.cumulativeBudgetMs = $budget*1000; $timing.cumulativeBudgetMs = $budget*1000
      Write-Report $approvalPath $approval
      Write-Report (Join-Path $evidence 'resume-timing.json') $timing
    }
  }
  if ($process.HasExited) { $process.WaitForExit(); $exitCode=$process.ExitCode; $reason=if ($exitCode -eq 0) {'completed'} else {'worker-error'} }
} catch {
  $reason = 'watchdog-error'; $exitCode = 1; $watchError = $_.Exception.Message
} finally {
  if ($process -and -not $process.HasExited) {
    & taskkill.exe /PID $process.Id /T /F
    if ($LASTEXITCODE -ne 0) { throw 'Owned build process tree termination failed' }
    $process.WaitForExit(5000) | Out-Null
  }
  $seconds = $carried + $stopwatch.Elapsed.TotalSeconds
  $report = [ordered]@{ exitCode=$exitCode; completedInBudget=($exitCode -eq 0 -and $seconds -le $budget); budgetMs=$budget*1000; carriedSeconds=$CarriedSeconds; preparationAllowanceSeconds=$PreparationSeconds; resumedAt=$startedAt.ToString('o'); sourceCommit=$SourceCommit; authorization=$approval.message; terminationReserveMs=5000; seconds=$seconds; reason=$reason; automaticExtensions=$extensions; inactivitySeconds=$InactivitySeconds; maximumBudgetSeconds=$MaximumBudgetSeconds; error=$watchError }
  Write-Report $resultPath $report
  $report | ConvertTo-Json -Depth 10
  $lock.Dispose()
}
exit $exitCode
