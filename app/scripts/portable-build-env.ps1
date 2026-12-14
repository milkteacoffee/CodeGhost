function Suspend-SensitiveBuildEnvironment {
  $taskSensitiveEnvironmentPattern = '(?i)(^VITE_|API[_-]?KEY|(^|[_-])KEY($|[_-])|ACCESS[_-]?TOKEN|TOKEN|SECRET|PASSWORD|PASSWD|AUTH|CREDENTIAL|PRIVATE[_-]?KEY|CLIENT[_-]?CERT|COOKIE|SIGNING|PROXY|^TAURI_|^NPM_CONFIG_|^CARGO_|^(?:RUSTFLAGS|RUSTDOCFLAGS|RUSTUP_TOOLCHAIN|RUSTC(?:_WRAPPER|_WORKSPACE_WRAPPER|_LINKER|_BOOTSTRAP)?|RUSTDOC|NODE_OPTIONS|NODE_PATH|LINK|CC|CXX|AR|CFLAGS|CXXFLAGS|LDFLAGS|PKG_CONFIG(?:_.*)?|GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|CEILING_DIRECTORIES|CONFIG(?:_.*)?))$)'
  $taskSavedVariables = @{}
  try {
    foreach ($taskEntry in [Environment]::GetEnvironmentVariables([EnvironmentVariableTarget]::Process).GetEnumerator()) {
      $taskName = [string]$taskEntry.Key
      if ($taskName -match $taskSensitiveEnvironmentPattern -and $taskName -notmatch '(?i)^(CARGO_HOME|RUSTUP_HOME|CARGO_NET_OFFLINE|CARGO_TARGET_DIR)$') {
        $taskSavedVariables[$taskName] = [Environment]::GetEnvironmentVariable($taskName, [EnvironmentVariableTarget]::Process)
        [Environment]::SetEnvironmentVariable($taskName, $null, [EnvironmentVariableTarget]::Process)
      }
    }
  } catch {
    Restore-SensitiveBuildEnvironment $taskSavedVariables
    throw
  }
  return $taskSavedVariables
}

function Restore-SensitiveBuildEnvironment {
  param([Parameter(Mandatory=$true)][hashtable]$SavedVariables)
  foreach ($taskName in $SavedVariables.Keys) {
    [Environment]::SetEnvironmentVariable($taskName, [string]$SavedVariables[$taskName], [EnvironmentVariableTarget]::Process)
  }
}

function New-IsolatedCargoHome {
  param([Parameter(Mandatory=$true)][string]$CandidateDirectory)
  $taskSharedCargoHome = $env:CARGO_HOME
  if (-not $taskSharedCargoHome) { $taskSharedCargoHome = Join-Path $env:USERPROFILE '.cargo' }
  $taskSharedCargoHome = [System.IO.Path]::GetFullPath($taskSharedCargoHome)
  $taskIsolatedCargoHome = Join-Path ([System.IO.Path]::GetFullPath($CandidateDirectory)) 'cargo-home'
  if (Test-Path -LiteralPath $taskIsolatedCargoHome) { throw 'Isolated Cargo home already exists; refusing reuse' }
  New-Item -ItemType Directory -Path $taskIsolatedCargoHome | Out-Null
  foreach ($taskCacheName in @('registry', 'git')) {
    $taskSharedCache = Join-Path $taskSharedCargoHome $taskCacheName
    if (-not (Test-Path -LiteralPath $taskSharedCache -PathType Container)) { continue }
    $taskCacheInfo = Get-Item -LiteralPath $taskSharedCache -Force
    if ($taskCacheInfo.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
      throw "Shared Cargo cache must be a regular directory: $taskCacheName"
    }
    New-Item -ItemType Junction -Path (Join-Path $taskIsolatedCargoHome $taskCacheName) -Target $taskSharedCache | Out-Null
  }
  return $taskIsolatedCargoHome
}
