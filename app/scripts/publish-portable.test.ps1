$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../publish-portable.ps1')
$taskFixture = Join-Path $env:TEMP ('portable-publish-test-' + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $taskFixture | Out-Null
$taskSource = Join-Path $taskFixture 'built.exe'
$taskTarget = Join-Path $taskFixture ('fixture-' + [guid]::NewGuid().ToString() + '.exe')
# 仅生成测试字节，不执行这些文件。
[System.IO.File]::WriteAllBytes($taskSource, [byte[]](1,2,3))
$taskSelf = [System.Diagnostics.Process]::GetCurrentProcess()
try { $taskRunningTarget = Join-Path $taskFixture ($taskSelf.ProcessName + '.exe') } finally { $taskSelf.Dispose() }
$taskRunningRejected = $false
try { Publish-PortableExecutable $taskSource $taskRunningTarget } catch { $taskRunningRejected = $_.Exception.Message.Contains('仍在运行') }
if (-not $taskRunningRejected -or [System.IO.File]::Exists($taskRunningTarget)) { throw '运行进程未阻止发布' }
Publish-PortableExecutable $taskSource $taskTarget
$taskOriginalHash = Get-PortableFileHash $taskTarget
if ($taskOriginalHash -ne '039058C6F2C0CB492C533B0A4D14EF77CC0F78ABCCCED5287D84A1A2011CFB81') { throw 'SHA-256 标准结果不一致' }
[System.IO.File]::WriteAllBytes($taskSource, [byte[]](4,5,6))
$taskLock = [System.IO.File]::Open($taskTarget, 'Open', 'Read', 'None')
$taskRejected = $false
try {
  try { Publish-PortableExecutable $taskSource $taskTarget } catch { $taskRejected = $true }
} finally { $taskLock.Dispose() }
if (-not $taskRejected) { throw '占用文件未阻止替换' }
if ((Get-PortableFileHash $taskTarget) -ne $taskOriginalHash) { throw '失败时破坏旧包' }
# Windows 某些文件系统/安全软件组合会让已关闭的句柄短暂保持映像状态；
# 先确认目标可独占打开，再验证正常替换，避免把环境瞬态误判为发布逻辑失败。
$taskProbe = [System.IO.File]::Open($taskTarget, 'Open', 'ReadWrite', 'None')
$taskProbe.Dispose()
Publish-PortableExecutable $taskSource $taskTarget
if ((Get-PortableFileHash $taskTarget) -ne (Get-PortableFileHash $taskSource)) { throw '新包内容不一致' }
if (@(Get-ChildItem $taskFixture -Force -Filter '.portable-*.tmp').Count -ne 0) { throw '临时发布文件泄漏' }
Write-Output "免安装发布测试通过：首次发布、占用保护、替换和临时文件清理。测试目录保留：$taskFixture"
