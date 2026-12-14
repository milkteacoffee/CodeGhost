param(
  [ValidatePattern('^[A-Fa-f0-9]{64}$')]
  [string]$PublishValidatedSha256,
  [switch]$NativeCliRuntime = $true,
  [string]$RuntimeCache,
  [string]$NpmCache,
  [ValidateSet('windows-system', 'offline')]
  [string]$RuntimeProfile = 'windows-system',
  [ValidateSet('auto', 'single-exe', 'zip')]
  [string]$ArtifactFormat = 'auto',
  [string]$InstallerCompiler,
  [string]$InstallerToolchainArchive,
  [ValidateRange(1, 16)]
  [int]$BuildJobs = 4
)
$ErrorActionPreference = 'Stop'
if ([bool]$InstallerCompiler -ne [bool]$InstallerToolchainArchive) { throw 'Installer compiler and locked archive must be supplied together' }
if ($InstallerCompiler -and ($RuntimeProfile -ne 'windows-system' -or $ArtifactFormat -eq 'zip')) { throw 'Windows installer requires the single-file Windows profile' }
. (Join-Path $PSScriptRoot 'publish-portable.ps1')
. (Join-Path $PSScriptRoot 'scripts\portable-build-env.ps1')

$taskAppRoot = [System.IO.Path]::GetFullPath($PSScriptRoot)
$taskRepoRoot = [System.IO.Path]::GetFullPath((Join-Path $taskAppRoot '..'))
if (-not $RuntimeCache) { $RuntimeCache = Join-Path $taskRepoRoot '.dgb-local\runtime-cache' }
$RuntimeCache = [System.IO.Path]::GetFullPath($RuntimeCache)
if (-not $NativeCliRuntime) { throw 'Complete portable packages require the built-in native CLI runtime' }
$taskSecurityScanner = Join-Path $taskAppRoot 'scripts\portable-security.mjs'
$taskBuildSourceScript = Join-Path $taskAppRoot 'scripts\portable-build-source.mjs'

# Promotion is a separate release-contract operation, never a build side effect.
if ($PublishValidatedSha256) {
  throw 'Refusing EXE-only promotion: the executable and companion runtime require unified acceptance, preimage backup and rollback. Follow the active release contract; a binary hash alone is insufficient.'
}

$taskOriginalCargoHome = $env:CARGO_HOME
$taskOriginalCompleteManifest = $env:CODEGHOST_COMPLETE_RUNTIME_MANIFEST
$taskOriginalCargoTargetDir = $env:CARGO_TARGET_DIR
$taskOriginalCargoOffline = $env:CARGO_NET_OFFLINE
$taskOriginalPortableMarker = $env:CODEGHOST_PORTABLE_BUILD_CONTEXT
$taskOriginalFrontendDist = $env:CODEGHOST_PORTABLE_FRONTEND_DIST
$taskOriginalRepositoryRoot = $env:CODEGHOST_PORTABLE_REPOSITORY_ROOT
$taskOriginalVersionHistory = $env:CODEGHOST_VERSION_HISTORY_PATH
$taskOriginalNpmUserConfig = $env:NPM_CONFIG_USERCONFIG
$taskOriginalNpmGlobalConfig = $env:NPM_CONFIG_GLOBALCONFIG
$taskOriginalNpmCache = $env:NPM_CONFIG_CACHE
$taskSingleFile = $ArtifactFormat -eq 'single-exe' -or ($ArtifactFormat -eq 'auto' -and $RuntimeProfile -eq 'windows-system')
$taskBuildChecksProcess = $null
$taskSavedSensitiveEnvironment = Suspend-SensitiveBuildEnvironment
try {
& node $taskBuildSourceScript config-check $taskAppRoot $taskRepoRoot
if ($LASTEXITCODE -ne 0) { throw 'Portable build refuses project-local npm or Cargo configuration' }
$taskSourceStateJson = & node $taskBuildSourceScript state $taskRepoRoot $taskAppRoot
if ($LASTEXITCODE -ne 0) { throw 'Portable build source identity could not be captured' }
$taskSourceState = $taskSourceStateJson | ConvertFrom-Json
$taskSourceCommit = [string]$taskSourceState.commit
$taskSourceSha256 = [string]$taskSourceState.sha256
$taskSourceFiles = [int]$taskSourceState.files

$taskCandidateJson = & node $taskBuildSourceScript candidate $taskRepoRoot
if ($LASTEXITCODE -ne 0) { throw 'Portable candidate allocation failed' }
$taskCandidateAllocation = $taskCandidateJson | ConvertFrom-Json
$taskCandidateDirectory = [System.IO.Path]::GetFullPath($taskCandidateAllocation.directory)
$taskBuildSourceRoot = [System.IO.Path]::GetFullPath($taskCandidateAllocation.sourceDirectory)
$taskCandidateAppRoot = Join-Path $taskBuildSourceRoot 'app'
$taskSecurityScanner = Join-Path $taskCandidateAppRoot 'scripts\portable-security.mjs'
$taskSnapshotJson = & node $taskBuildSourceScript snapshot $taskAppRoot $taskBuildSourceRoot
if ($LASTEXITCODE -ne 0) { throw 'Portable build source snapshot failed' }
$taskSnapshot = $taskSnapshotJson | ConvertFrom-Json
if ($taskSnapshot.sha256 -ne $taskSourceSha256 -or [int]$taskSnapshot.files -ne $taskSourceFiles) {
  throw 'Portable build source changed while the snapshot was being prepared'
}
$taskBuildSourceScript = Join-Path $taskCandidateAppRoot 'scripts\portable-build-source.mjs'
& node $taskBuildSourceScript config-check $taskCandidateAppRoot $taskBuildSourceRoot
if ($LASTEXITCODE -ne 0) { throw 'Portable source snapshot contains project or Cargo configuration' }

$taskNpmCache = if ($NpmCache) { [System.IO.Path]::GetFullPath($NpmCache) } else { Join-Path $env:LOCALAPPDATA 'npm-cache' }
if (-not $NpmCache -and -not (Test-Path -LiteralPath $taskNpmCache -PathType Container)) {
  $taskNpmCache = Join-Path $env:USERPROFILE '.npm'
}
if (-not (Test-Path -LiteralPath $taskNpmCache -PathType Container)) {
  throw 'Portable offline npm cache is unavailable'
}

$taskEmptyNpmUserConfig = Join-Path $taskCandidateDirectory 'npmrc.user.empty'
$taskEmptyNpmGlobalConfig = Join-Path $taskCandidateDirectory 'npmrc.global.empty'
[System.IO.File]::WriteAllText($taskEmptyNpmUserConfig, '', [System.Text.Encoding]::ASCII)
[System.IO.File]::WriteAllText($taskEmptyNpmGlobalConfig, '', [System.Text.Encoding]::ASCII)
$taskVersionRoot = Join-Path $taskCandidateDirectory 'version-metadata'
New-Item -ItemType Directory -Path $taskVersionRoot | Out-Null
$taskVersionHistory = Join-Path $taskVersionRoot 'versionHistory.generated.ts'
$taskIconDirectory = Join-Path $taskCandidateDirectory 'icons'
New-Item -ItemType Directory -Path $taskIconDirectory | Out-Null
$taskCargoHome = New-IsolatedCargoHome $taskCandidateDirectory
$taskEmptyCargoConfig = Join-Path $taskCargoHome 'config.toml'
[System.IO.File]::WriteAllText($taskEmptyCargoConfig, '', [System.Text.Encoding]::ASCII)

  $env:NPM_CONFIG_USERCONFIG = $taskEmptyNpmUserConfig
  $env:NPM_CONFIG_GLOBALCONFIG = $taskEmptyNpmGlobalConfig
  $env:NPM_CONFIG_CACHE = $taskNpmCache
  $env:CARGO_HOME = $taskCargoHome
  $env:CARGO_TARGET_DIR = Join-Path $taskCandidateDirectory 'cargo-target'
  $env:CARGO_NET_OFFLINE = 'true'
  $env:CODEGHOST_PORTABLE_REPOSITORY_ROOT = $taskRepoRoot
  $env:CODEGHOST_PORTABLE_FRONTEND_DIST = Join-Path $taskCandidateDirectory 'frontend'
  $env:CODEGHOST_VERSION_HISTORY_PATH = $taskVersionHistory
  $env:CODEGHOST_PORTABLE_BUILD_CONTEXT = '1'

  & npm.cmd --offline --prefix $taskCandidateAppRoot ci --cache $taskNpmCache --userconfig $taskEmptyNpmUserConfig --globalconfig $taskEmptyNpmGlobalConfig --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'Clean portable dependency installation failed' }

  & node $taskSecurityScanner 'scan-production' $taskCandidateAppRoot
  if ($LASTEXITCODE -ne 0) { throw 'Portable source credential scan failed' }
  $taskNpmCli = Join-Path (Split-Path -Parent (Get-Command npm.cmd).Source) 'node_modules\npm\bin\npm-cli.js'
  if (-not (Test-Path -LiteralPath $taskNpmCli -PathType Leaf)) { throw 'Build npm entry is unavailable' }
  $taskChecksOutput = Join-Path $taskCandidateDirectory 'build-checks.stdout.log'
  $taskChecksError = Join-Path $taskCandidateDirectory 'build-checks.stderr.log'
  $taskChecksFormat = if ($taskSingleFile) { 'single-exe' } else { 'zip' }
  $taskChecksArguments = @(
    ('"' + (Join-Path $taskCandidateAppRoot 'scripts\portable-build-checks.mjs') + '"'),
    ('"' + $taskCandidateAppRoot + '"'), ('"' + $taskCandidateDirectory + '"'),
    ('"' + $taskNpmCli + '"'), $taskChecksFormat
  )
  $taskBuildChecksProcess = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList $taskChecksArguments `
    -WorkingDirectory $taskCandidateAppRoot -PassThru -WindowStyle Hidden `
    -RedirectStandardOutput $taskChecksOutput -RedirectStandardError $taskChecksError
  $null = $taskBuildChecksProcess.Handle
  $taskBuildChecksProcess.WaitForExit()
  Get-Content -LiteralPath $taskChecksOutput
  Get-Content -LiteralPath $taskChecksError
  if ($taskBuildChecksProcess.ExitCode -ne 0) { throw 'Portable source, runtime or native launcher safety checks failed' }

  $taskRuntimeRoot = Join-Path $taskCandidateDirectory 'complete-runtime'
  $taskStageCommand = if ($RuntimeProfile -eq 'offline') { 'stage' } else { 'stage-windows' }
  $taskRuntimeJson = & node (Join-Path $taskCandidateAppRoot 'scripts\portable-runtimes.mjs') $taskStageCommand $RuntimeCache $taskRuntimeRoot
  if ($LASTEXITCODE -ne 0) { throw 'Pinned complete runtime staging failed; download the approved runtime cache explicitly before building' }
  $taskRuntime = $taskRuntimeJson | ConvertFrom-Json
  & node (Join-Path $taskCandidateAppRoot 'scripts/portable-runtime-probe.mjs') $taskRuntimeRoot (Join-Path $taskCandidateDirectory 'runtime-probe')
  if ($LASTEXITCODE -ne 0) { throw 'Bundled Node, npm or npx probe failed' }
  $env:CODEGHOST_COMPLETE_RUNTIME_MANIFEST = [string]$taskRuntime.manifest

  & (Join-Path $taskCandidateAppRoot 'node_modules\.bin\tauri.cmd') icon `
    (Join-Path $taskCandidateAppRoot 'src-tauri\icons\icon.svg') `
    --output $taskIconDirectory
  if ($LASTEXITCODE -ne 0) { throw 'Fresh Tauri icon generation failed' }
  foreach ($taskIcon in @('icon.png', 'icon.ico')) {
    if (-not (Test-Path -LiteralPath (Join-Path $taskIconDirectory $taskIcon) -PathType Leaf)) {
      throw "Fresh Tauri icon output is missing: $taskIcon"
    }
  }
  & node $taskSecurityScanner 'scan-directory' $taskIconDirectory
  if ($LASTEXITCODE -ne 0) { throw 'Fresh Tauri icon credential scan failed' }

  $taskCandidateScript = Join-Path $taskCandidateAppRoot 'scripts\frontend-candidate.mjs'
  $taskFrontendCandidateJson = & node $taskCandidateScript $taskBuildSourceRoot $taskRepoRoot $taskCandidateDirectory
  if ($LASTEXITCODE -ne 0) { throw 'Frontend candidate configuration failed' }
  $taskCandidate = $taskFrontendCandidateJson | ConvertFrom-Json
  if ([System.IO.Path]::GetFullPath($taskCandidate.directory) -ne $taskCandidateDirectory) {
    throw 'Candidate output directory does not match this unique build'
  }
  if ([System.IO.Path]::GetFullPath($taskCandidate.iconDirectory) -ne $taskIconDirectory) {
    throw 'Candidate icon directory does not match this unique build'
  }

  & npm.cmd --offline --prefix $taskCandidateAppRoot run version:generate -- --output $taskVersionHistory
  if ($LASTEXITCODE -ne 0) { throw 'Isolated version metadata generation failed' }
  & node $taskSecurityScanner 'scan-directory' $taskVersionRoot
  if ($LASTEXITCODE -ne 0) { throw 'Generated version metadata credential scan failed' }

  $taskConfigRoot = Join-Path $taskCandidateAppRoot 'node_modules\.tmp\portable-build'
  New-Item -ItemType Directory -Path $taskConfigRoot | Out-Null
  $taskTsConfig = Join-Path $taskConfigRoot 'tsconfig.app.json'
  @{
    extends = (Join-Path $taskCandidateAppRoot 'tsconfig.app.json')
    compilerOptions = @{
      tsBuildInfoFile = (Join-Path $taskCandidateDirectory 'tsconfig.app.tsbuildinfo')
      paths = @{ '@generated/version-history' = @($taskVersionHistory) }
    }
  } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $taskTsConfig -Encoding UTF8
  $taskNodeTsConfig = Join-Path $taskConfigRoot 'tsconfig.node.json'
  @{
    extends = (Join-Path $taskCandidateAppRoot 'tsconfig.node.json')
    compilerOptions = @{ tsBuildInfoFile = (Join-Path $taskCandidateDirectory 'tsconfig.node.tsbuildinfo') }
  } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $taskNodeTsConfig -Encoding UTF8

  $env:CARGO_TARGET_DIR = $taskCandidate.cargoTargetDir
  $env:CODEGHOST_PORTABLE_FRONTEND_DIST = $taskCandidate.frontendDist

  $taskOriginalDirectory = Get-Location
  try {
    Set-Location -LiteralPath $taskCandidateAppRoot
    $taskRustcVersion = (& rustc --version).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Rust compiler version could not be recorded' }
    $taskCargoVersion = (& cargo --version).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Cargo version could not be recorded' }
    & (Join-Path $taskCandidateAppRoot 'node_modules\.bin\tsc.cmd') --project $taskTsConfig
    if ($LASTEXITCODE -ne 0) { throw 'Application TypeScript validation failed' }
    & (Join-Path $taskCandidateAppRoot 'node_modules\.bin\tsc.cmd') --project $taskNodeTsConfig
    if ($LASTEXITCODE -ne 0) { throw 'Build configuration TypeScript validation failed' }
    & (Join-Path $taskCandidateAppRoot 'node_modules\.bin\vite.cmd') build --outDir $taskCandidate.frontendDist --emptyOutDir
    if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed' }
    & node $taskSecurityScanner 'scan-directory' $taskCandidate.frontendDist
    if ($LASTEXITCODE -ne 0) { throw 'Frontend candidate credential scan failed' }

  $taskPreBuildVerificationJson = & node $taskBuildSourceScript verify `
    $taskRepoRoot $taskAppRoot $taskCandidateAppRoot $taskSourceCommit $taskSourceSha256 $taskSourceFiles
  if ($LASTEXITCODE -ne 0) { throw 'Portable source identity or content changed before compilation' }
  $taskPreBuildVerification = $taskPreBuildVerificationJson | ConvertFrom-Json
  if (-not $taskPreBuildVerification.ok) { throw 'Portable source identity or content changed before compilation' }
  & node $taskBuildSourceScript config-check $taskCandidateAppRoot $taskBuildSourceRoot
  if ($LASTEXITCODE -ne 0) { throw 'Portable build configuration changed before compilation' }

  $taskBuildArgs = @('build', '--no-bundle', '--config', $taskCandidate.config)
  if ($NativeCliRuntime) { $taskBuildArgs += @('--features', 'native-cli-runtime') }
    $taskBuildArgs += @('--', '--timings', '--offline', '--locked')
    $taskBuildArgs += @('--jobs', [string]$BuildJobs)
    & (Join-Path $taskCandidateAppRoot 'node_modules\.bin\tauri.cmd') @taskBuildArgs
    if ($LASTEXITCODE -ne 0) { throw 'Tauri portable build failed' }
  } finally {
    Set-Location -LiteralPath $taskOriginalDirectory
  }
$taskVerificationJson = & node $taskBuildSourceScript verify `
  $taskRepoRoot $taskAppRoot $taskCandidateAppRoot $taskSourceCommit $taskSourceSha256 $taskSourceFiles
if ($LASTEXITCODE -ne 0) { throw 'Portable source identity or content changed during build' }
$taskVerification = $taskVerificationJson | ConvertFrom-Json
if (-not $taskVerification.ok) { throw 'Portable source identity or content changed during build' }

$taskBuiltExe = Join-Path $taskCandidate.cargoTargetDir 'release\codeghost.exe'
if (-not (Test-Path -LiteralPath $taskBuiltExe -PathType Leaf)) { throw 'Fresh portable build output is missing' }
$taskIconVerification = & node (Join-Path $taskCandidateAppRoot 'scripts\windows-icon.mjs') $taskBuiltExe (Join-Path $taskIconDirectory 'icon.ico') 32512
if ($LASTEXITCODE -ne 0) { throw 'Inner Windows icon verification failed' }
$taskIconVerification | Set-Content -LiteralPath (Join-Path $taskCandidateDirectory 'inner-icon-verification.json') -Encoding UTF8
$taskHeadlessRoot = Join-Path $taskCandidate.packageRoot 'resources\app'
if (Test-Path -LiteralPath $taskCandidate.packageRoot) { throw 'Candidate package directory already exists; refusing reuse' }
New-Item -ItemType Directory -Path $taskCandidate.packageRoot | Out-Null
$taskManifestOutput = & node (Join-Path $taskCandidateAppRoot 'scripts\protected-runtime.mjs') $taskCandidateAppRoot $taskHeadlessRoot
if ($LASTEXITCODE -ne 0) { throw 'Protected portable runtime bundling failed' }
Write-Host $taskManifestOutput
@{ type = 'module' } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $taskHeadlessRoot 'package.json') -Encoding UTF8
$taskLauncher = Join-Path $taskHeadlessRoot 'scripts\headless-run.mjs'
if (-not (Test-Path -LiteralPath $taskLauncher -PathType Leaf)) { throw 'Staged headless launcher is missing' }
& node $taskLauncher --bridge-check
if ($LASTEXITCODE -ne 0) { throw 'Staged headless runtime bridge check failed' }

$taskCandidateExe = Join-Path $taskCandidate.packageRoot 'CodeGhost.exe'
$taskBuiltHash = Get-PortableFileHash $taskBuiltExe
Copy-Item -LiteralPath $taskBuiltExe -Destination $taskCandidateExe
if ((Get-PortableFileHash $taskCandidateExe) -ne $taskBuiltHash) { throw 'Candidate executable hash mismatch' }
$taskRuntimeManifestPath = Join-Path $taskHeadlessRoot 'portable-runtime-manifest.json'
$taskRuntimeManifest = Get-Content -LiteralPath $taskRuntimeManifestPath -Raw | ConvertFrom-Json
$taskRuntimeFileCount = @($taskRuntimeManifest.files).Count
$taskBuildInfo = @{
  status = 'partial'
  releaseAccepted = $false
  sourceCommit = $taskSourceCommit
  sourceSha256 = $taskSourceSha256
  sourceFiles = $taskSourceFiles
  buildProfile = 'release'
  nativeCliRuntime = [bool]$NativeCliRuntime
  rustc = $taskRustcVersion
  cargo = $taskCargoVersion
  npmLockfile = 'package-lock.json'
  freshDependencyInstall = $true
  executable = $taskCandidateExe
  bytes = (Get-Item -LiteralPath $taskCandidateExe).Length
  sha256 = $taskBuiltHash
  runtime = $taskHeadlessRoot
  runtimeFiles = $taskRuntimeFileCount
}
$taskFinalSourceVerificationJson = & node $taskBuildSourceScript verify `
  $taskRepoRoot $taskAppRoot $taskCandidateAppRoot $taskSourceCommit $taskSourceSha256 $taskSourceFiles
if ($LASTEXITCODE -ne 0) { throw 'Portable source identity or content changed during runtime staging' }
$taskFinalSourceVerification = $taskFinalSourceVerificationJson | ConvertFrom-Json
if (-not $taskFinalSourceVerification.ok) { throw 'Portable source identity or content changed during runtime staging' }
$taskBuildInfoPath = Join-Path $taskCandidate.packageRoot 'candidate.json'
$taskPendingInfoPath = Join-Path $taskCandidateDirectory 'candidate-pending.json'
$taskBuildInfo | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $taskPendingInfoPath -Encoding UTF8
Copy-Item -LiteralPath $taskPendingInfoPath -Destination $taskBuildInfoPath
& node $taskSecurityScanner 'scan-directory' $taskCandidate.packageRoot
if ($LASTEXITCODE -ne 0) { throw 'Portable package credential scan failed; candidate blocked' }
$taskBuildInfo.status = 'candidate-built'
$taskBuildInfo | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $taskBuildInfoPath -Encoding UTF8
& node $taskSecurityScanner 'scan-directory' $taskCandidate.packageRoot
if ($LASTEXITCODE -ne 0) {
  $taskBuildInfo.status = 'partial'
  $taskBuildInfo | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $taskBuildInfoPath -Encoding UTF8
  throw 'Portable final candidate credential scan failed; candidate blocked'
}
Remove-Item -LiteralPath $taskPendingInfoPath -Force
Write-Host "Isolated Windows candidate built from $taskSourceCommit; release was NOT replaced."
Write-Host "Candidate: $taskCandidateExe"
Write-Host "SHA-256: $taskBuiltHash"
Write-Host 'Independent desktop/runtime/security acceptance remains required; website downloads stay paused.'
$taskCompleteOutput = Join-Path $taskCandidateDirectory 'complete-package'
& node (Join-Path $taskCandidateAppRoot 'scripts\portable-complete-package.mjs') `
  $taskCandidate.packageRoot $taskRuntimeRoot $taskCompleteOutput $taskSourceCommit $taskSourceSha256 $taskSourceFiles
if ($LASTEXITCODE -ne 0) { throw 'Complete portable ZIP assembly failed; no candidate may be promoted' }
Write-Host "Windows portable ZIP candidate ($RuntimeProfile): $taskCompleteOutput; releaseAccepted remains false."
if ($taskSingleFile) {
  if ($RuntimeProfile -ne 'windows-system') { throw 'Single-file EXE currently requires the standard Windows system-WebView profile' }
  $taskSingleAssembly = Join-Path $taskCandidateAppRoot 'scripts\portable-single-file.mjs'
  $taskSinglePayload = Join-Path $taskCandidateDirectory 'single-file-payload'
  & node $taskSingleAssembly prepare $taskCompleteOutput $taskSinglePayload
  if ($LASTEXITCODE -ne 0) { throw 'Single-file embedded ZIP identity preparation failed' }
  $taskLauncherNames = @('CARGO_TARGET_DIR', 'RUSTFLAGS', 'CODEGHOST_SFX_ARCHIVE', 'CODEGHOST_SFX_MANIFEST', 'CODEGHOST_SFX_ICON')
  $taskLauncherEnvironment = @{}
  foreach ($taskName in $taskLauncherNames) {
    $taskLauncherEnvironment[$taskName] = [Environment]::GetEnvironmentVariable($taskName, 'Process')
  }
  try {
    $env:CARGO_TARGET_DIR = Join-Path $taskCandidateDirectory 'launcher-target'
    $env:RUSTFLAGS = '-C target-feature=+crt-static'
    $env:CODEGHOST_SFX_ARCHIVE = Join-Path $taskSinglePayload 'payload.zip'
    $env:CODEGHOST_SFX_MANIFEST = Join-Path $taskSinglePayload 'payload.json'
    $env:CODEGHOST_SFX_ICON = Join-Path $taskIconDirectory 'icon.ico'
    & cargo build --offline --locked --release --jobs $BuildJobs --manifest-path (Join-Path $taskCandidateAppRoot 'portable-launcher\Cargo.toml')
    if ($LASTEXITCODE -ne 0) { throw 'Single-file native release build failed; do not promote the inner executable' }
    $taskLauncherExe = Join-Path $env:CARGO_TARGET_DIR 'release\codeghost-portable.exe'
    $taskLauncherIcon = & node (Join-Path $taskCandidateAppRoot 'scripts\windows-icon.mjs') $taskLauncherExe $env:CODEGHOST_SFX_ICON 1
    if ($LASTEXITCODE -ne 0) { throw 'Launcher Windows icon verification failed' }
    $taskLauncherIcon | Set-Content -LiteralPath (Join-Path $taskCandidateDirectory 'launcher-icon-verification.json') -Encoding UTF8
    $taskSingleOutput = Join-Path $taskCandidateDirectory 'single-file'
    & node $taskSingleAssembly finish $taskLauncherExe $env:CODEGHOST_SFX_MANIFEST $taskSingleOutput $taskSourceCommit $taskSourceSha256 $taskSourceFiles
    if ($LASTEXITCODE -ne 0) { throw 'Single-file candidate assembly or native payload anchor failed' }
    Write-Host "Single-file candidate: $taskSingleOutput; releaseAccepted=false."
  } finally {
    foreach ($taskName in $taskLauncherNames) {
      [Environment]::SetEnvironmentVariable($taskName, $taskLauncherEnvironment[$taskName], 'Process')
    }
  }
  if ($InstallerCompiler) {
    $taskInstallerPayload = Join-Path $taskSingleOutput 'CodeGhost.exe'
    $taskInstallerVersion = & node (Join-Path $taskAppRoot 'scripts\build-windows-installer.mjs') --version-from-history $taskVersionHistory
    if ($LASTEXITCODE -ne 0) { throw 'Installer version must come from the verified generated product history' }
    & node (Join-Path $taskAppRoot 'scripts\build-windows-installer.mjs') $taskInstallerPayload `
      (Get-PortableFileHash $taskInstallerPayload).ToLowerInvariant() $taskInstallerVersion `
      ([IO.Path]::GetFullPath($InstallerCompiler)) (Join-Path $taskSingleOutput 'CodeGhost-Setup.exe') `
      ([IO.Path]::GetFullPath($InstallerToolchainArchive))
    if ($LASTEXITCODE -ne 0) { throw 'Windows installer assembly failed; candidate blocked' }
  }
  & node $taskBuildSourceScript verify $taskRepoRoot $taskAppRoot $taskCandidateAppRoot $taskSourceCommit $taskSourceSha256 $taskSourceFiles
  if ($LASTEXITCODE -ne 0) { throw 'Portable source changed during single-file assembly' }
}
} finally {
  if ($taskBuildChecksProcess -and -not $taskBuildChecksProcess.HasExited) {
    & taskkill.exe /PID $taskBuildChecksProcess.Id /T /F
  }
  Restore-SensitiveBuildEnvironment $taskSavedSensitiveEnvironment
  $env:CARGO_HOME = $taskOriginalCargoHome
  $env:CODEGHOST_COMPLETE_RUNTIME_MANIFEST = $taskOriginalCompleteManifest
  $env:CARGO_TARGET_DIR = $taskOriginalCargoTargetDir
  $env:CARGO_NET_OFFLINE = $taskOriginalCargoOffline
  $env:CODEGHOST_PORTABLE_BUILD_CONTEXT = $taskOriginalPortableMarker
  $env:CODEGHOST_PORTABLE_FRONTEND_DIST = $taskOriginalFrontendDist
  $env:CODEGHOST_PORTABLE_REPOSITORY_ROOT = $taskOriginalRepositoryRoot
  $env:CODEGHOST_VERSION_HISTORY_PATH = $taskOriginalVersionHistory
  $env:NPM_CONFIG_USERCONFIG = $taskOriginalNpmUserConfig
  $env:NPM_CONFIG_GLOBALCONFIG = $taskOriginalNpmGlobalConfig
  $env:NPM_CONFIG_CACHE = $taskOriginalNpmCache
}
