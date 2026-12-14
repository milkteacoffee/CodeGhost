param(
  [Parameter(Mandatory=$true)][string]$CompleteCandidate,
  [Parameter(Mandatory=$true)][string]$ProductIcon
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scripts\portable-build-env.ps1')
$taskAppRoot = [IO.Path]::GetFullPath($PSScriptRoot)
$taskRepository = [IO.Path]::GetFullPath((Join-Path $taskAppRoot '..'))
$taskOriginalNames = @('CARGO_HOME', 'CARGO_TARGET_DIR', 'CARGO_NET_OFFLINE', 'CODEGHOST_SFX_ARCHIVE', 'CODEGHOST_SFX_MANIFEST', 'CODEGHOST_SFX_ICON', 'NPM_CONFIG_USERCONFIG', 'NPM_CONFIG_GLOBALCONFIG', 'NPM_CONFIG_CACHE', 'RUSTFLAGS')
$taskOriginal = @{}
foreach ($taskName in $taskOriginalNames) { $taskOriginal[$taskName] = [Environment]::GetEnvironmentVariable($taskName, 'Process') }
$taskSensitive = Suspend-SensitiveBuildEnvironment
try {
  $taskSourceScript = Join-Path $taskAppRoot 'scripts\portable-build-source.mjs'
  & node $taskSourceScript config-check $taskAppRoot $taskRepository
  if ($LASTEXITCODE -ne 0) { throw 'Single-file build configuration refused' }
  $taskStateText = & node $taskSourceScript state $taskRepository $taskAppRoot
  if ($LASTEXITCODE -ne 0) { throw 'Single-file source identity failed' }
  $taskState = $taskStateText | ConvertFrom-Json
  $taskCandidateText = & node $taskSourceScript candidate $taskRepository
  if ($LASTEXITCODE -ne 0) { throw 'Single-file isolated candidate creation failed' }
  $taskCandidate = $taskCandidateText | ConvertFrom-Json
  $taskStateText | Set-Content -LiteralPath (Join-Path $taskCandidate.directory 'launcher-source.json') -Encoding UTF8
  & node $taskSourceScript snapshot $taskAppRoot $taskCandidate.sourceDirectory
  if ($LASTEXITCODE -ne 0) { throw 'Single-file source snapshot failed' }
  $taskSnapshotApp = Join-Path $taskCandidate.sourceDirectory 'app'
  $taskSourceVerification = @($taskRepository, $taskAppRoot, $taskSnapshotApp, $taskState.commit, $taskState.sha256, $taskState.files)
  & node $taskSourceScript config-check $taskSnapshotApp $taskCandidate.sourceDirectory
  if ($LASTEXITCODE -ne 0) { throw 'Single-file source snapshot contains local build configuration' }
  & node $taskSourceScript verify @taskSourceVerification
  if ($LASTEXITCODE -ne 0) { throw 'Single-file source changed while preparing snapshot' }
  $taskNpmCache = Join-Path $env:LOCALAPPDATA 'npm-cache'
  if (-not (Test-Path -LiteralPath $taskNpmCache -PathType Container)) { $taskNpmCache = Join-Path $env:USERPROFILE '.npm' }
  if (-not (Test-Path -LiteralPath $taskNpmCache -PathType Container)) { throw 'Single-file offline npm cache is unavailable' }
  $env:NPM_CONFIG_USERCONFIG = Join-Path $taskCandidate.directory 'npmrc.user.empty'
  $env:NPM_CONFIG_GLOBALCONFIG = Join-Path $taskCandidate.directory 'npmrc.global.empty'
  $env:NPM_CONFIG_CACHE = $taskNpmCache
  [IO.File]::WriteAllText($env:NPM_CONFIG_USERCONFIG, '')
  [IO.File]::WriteAllText($env:NPM_CONFIG_GLOBALCONFIG, '')
  & npm.cmd --offline --prefix $taskSnapshotApp ci --cache $taskNpmCache --userconfig $env:NPM_CONFIG_USERCONFIG --globalconfig $env:NPM_CONFIG_GLOBALCONFIG --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'Single-file locked offline npm dependency preparation failed' }
  & node (Join-Path $taskSnapshotApp 'scripts\portable-security.mjs') scan-production $taskSnapshotApp
  if ($LASTEXITCODE -ne 0) { throw 'Single-file production source credential scan failed' }
  & npm.cmd --offline --prefix $taskSnapshotApp run test:portable-safety
  if ($LASTEXITCODE -ne 0) { throw 'Single-file packaging safety tests failed' }
  $taskPayload = Join-Path $taskCandidate.directory 'single-file-payload'
  $taskAssembly = Join-Path $taskSnapshotApp 'scripts\portable-single-file.mjs'
  & node $taskAssembly prepare ([IO.Path]::GetFullPath($CompleteCandidate)) $taskPayload
  if ($LASTEXITCODE -ne 0) { throw 'Single-file embedded ZIP identity preparation failed' }
  $env:CARGO_HOME = New-IsolatedCargoHome $taskCandidate.directory
  [IO.File]::WriteAllText((Join-Path $env:CARGO_HOME 'config.toml'), '')
  $env:CARGO_TARGET_DIR = Join-Path $taskCandidate.directory 'launcher-target'
  $env:CARGO_NET_OFFLINE = 'true'
  $env:RUSTFLAGS = '-C target-feature=+crt-static'
  $env:CODEGHOST_SFX_ARCHIVE = Join-Path $taskPayload 'payload.zip'
  $env:CODEGHOST_SFX_MANIFEST = Join-Path $taskPayload 'payload.json'
  $env:CODEGHOST_SFX_ICON = [IO.Path]::GetFullPath($ProductIcon)
  $taskLauncherManifest = Join-Path $taskSnapshotApp 'portable-launcher\Cargo.toml'
  & cargo test --offline --locked --manifest-path $taskLauncherManifest
  if ($LASTEXITCODE -ne 0) { throw 'Single-file native safety regression failed' }
  & cargo build --offline --locked --release --manifest-path $taskLauncherManifest
  if ($LASTEXITCODE -ne 0) { throw 'Single-file native release build failed' }
  $taskIconVerification = & node (Join-Path $taskSnapshotApp 'scripts\windows-icon.mjs') (Join-Path $env:CARGO_TARGET_DIR 'release\codeghost-portable.exe') $env:CODEGHOST_SFX_ICON 1
  if ($LASTEXITCODE -ne 0) { throw 'Launcher Windows icon verification failed' }
  $taskIconVerification | Set-Content -LiteralPath (Join-Path $taskCandidate.directory 'launcher-icon-verification.json') -Encoding UTF8
  & node $taskSourceScript verify @taskSourceVerification
  if ($LASTEXITCODE -ne 0) { throw 'Single-file source changed during build' }
  $taskOutput = Join-Path $taskCandidate.directory 'single-file'
  $taskFinishArguments = @('finish', (Join-Path $env:CARGO_TARGET_DIR 'release\codeghost-portable.exe'), $env:CODEGHOST_SFX_MANIFEST, $taskOutput, $taskState.commit, $taskState.sha256, $taskState.files)
  & node $taskAssembly @taskFinishArguments
  if ($LASTEXITCODE -ne 0) { throw 'Single-file candidate assembly or native payload anchor failed' }
  & node $taskSourceScript verify @taskSourceVerification
  if ($LASTEXITCODE -ne 0) { throw 'Single-file source changed during assembly' }
  Write-Host "Single-file candidate: $taskOutput; no release replacement or website deployment; releaseAccepted=false."
} finally {
  foreach ($taskName in $taskOriginalNames) { [Environment]::SetEnvironmentVariable($taskName, $taskOriginal[$taskName], 'Process') }
  Restore-SensitiveBuildEnvironment $taskSensitive
}
