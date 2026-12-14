function Get-PortableFileHash {
  param([Parameter(Mandatory=$true)][string]$Path)
  $taskStream = [System.IO.File]::OpenRead([System.IO.Path]::GetFullPath($Path))
  $taskHasher = [System.Security.Cryptography.SHA256]::Create()
  try { return [System.BitConverter]::ToString($taskHasher.ComputeHash($taskStream)).Replace('-', '') }
  finally { $taskHasher.Dispose(); $taskStream.Dispose() }
}

function Publish-PortableExecutable {
  param([Parameter(Mandatory=$true)][string]$Source,
        [Parameter(Mandatory=$true)][string]$Destination)
  $taskSource = [System.IO.Path]::GetFullPath($Source)
  $taskDestination = [System.IO.Path]::GetFullPath($Destination)
  if ($taskSource -eq $taskDestination) { throw '构建文件与发布文件不能相同' }
  # 映射中的 EXE 在 Windows 上可能允许重命名替换，并留下 ~RF 临时映像。
  # 保守阻止同名运行进程；不尝试终止进程或绕过文件占用。
  $taskProcesses = [System.Diagnostics.Process]::GetProcessesByName([System.IO.Path]::GetFileNameWithoutExtension($taskDestination))
  try {
    if ($taskProcesses.Length -gt 0) { throw '目标程序仍在运行，请正常退出后重新发布' }
  } finally {
    foreach ($taskProcess in $taskProcesses) { $taskProcess.Dispose() }
  }
  $taskStage = Join-Path ([System.IO.Path]::GetDirectoryName($taskDestination)) ('.portable-' + [guid]::NewGuid().ToString() + '.tmp')
  try {
    [System.IO.File]::Copy($taskSource, $taskStage, $false)
    if ((Get-PortableFileHash $taskSource) -ne (Get-PortableFileHash $taskStage)) {
      throw '发布文件校验失败，保留现有版本'
    }
    if ([System.IO.File]::Exists($taskDestination)) {
      # 同卷原子替换；占用或权限错误时不预先删除现有版本。
      [System.IO.File]::Replace($taskStage, $taskDestination, [NullString]::Value)
    } else {
      [System.IO.File]::Move($taskStage, $taskDestination)
    }
  } finally {
    if ([System.IO.File]::Exists($taskStage)) { [System.IO.File]::Delete($taskStage) }
  }
}
