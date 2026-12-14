$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'portable-build-env.ps1')

$taskSensitiveName = 'CODEGHOST_API_KEY_TEST'
$taskSafeName = 'CODEGHOST_BUILD_TARGET_TEST'
$taskSensitiveValue = 'TEST_ONLY_CREDENTIAL_MARKER_DO_NOT_USE'
$taskOverrideNames = @('VITE_BUILD_MARKER_TEST', 'TAURI_CONFIG_TEST', 'RUSTFLAGS', 'CARGO_BUILD_TARGET_TEST', 'NODE_OPTIONS', 'GIT_DIR')
$taskOriginalOverrides = @{}
$taskOriginalSensitiveValue = [Environment]::GetEnvironmentVariable($taskSensitiveName, 'Process')
$taskOriginalSafeValue = [Environment]::GetEnvironmentVariable($taskSafeName, 'Process')
[Environment]::SetEnvironmentVariable($taskSensitiveName, $taskSensitiveValue, 'Process')
[Environment]::SetEnvironmentVariable($taskSafeName, 'isolated-test', 'Process')
foreach ($taskName in $taskOverrideNames) {
  $taskOriginalOverrides[$taskName] = [Environment]::GetEnvironmentVariable($taskName, 'Process')
  [Environment]::SetEnvironmentVariable($taskName, 'TEST_ONLY_BUILD_OVERRIDE', 'Process')
}
$taskChildFile = Join-Path $env:TEMP ('codeghost-env-filter-' + [guid]::NewGuid().ToString() + '.json')
try {
  $taskSensitiveBefore = Suspend-SensitiveBuildEnvironment
  try {
    & node -e "const fs=require('node:fs');const names=['VITE_BUILD_MARKER_TEST','TAURI_CONFIG_TEST','RUSTFLAGS','CARGO_BUILD_TARGET_TEST','NODE_OPTIONS','GIT_DIR'];fs.writeFileSync(process.argv[1],JSON.stringify({hasSensitive:Object.hasOwn(process.env,'CODEGHOST_API_KEY_TEST'),safe:process.env.CODEGHOST_BUILD_TARGET_TEST??null,overrides:names.filter(name=>Object.hasOwn(process.env,name))}))" $taskChildFile
    if ($LASTEXITCODE -ne 0) { throw 'environment child probe failed' }
    $taskObserved = Get-Content -LiteralPath $taskChildFile -Raw | ConvertFrom-Json
    if ($taskObserved.hasSensitive) { throw 'sensitive environment variable reached the build child process' }
    if ($taskObserved.safe -ne 'isolated-test') { throw 'safe build environment variable was not preserved' }
    if ($taskObserved.overrides.Count -ne 0) { throw 'ambient build override reached the build child process' }
  } finally {
    Restore-SensitiveBuildEnvironment $taskSensitiveBefore
  }
  if ([Environment]::GetEnvironmentVariable($taskSensitiveName, 'Process') -ne $taskSensitiveValue) {
    throw 'sensitive environment variable was not restored after the child process'
  }
} finally {
  if ($taskSensitiveBefore) { Restore-SensitiveBuildEnvironment $taskSensitiveBefore }
  [Environment]::SetEnvironmentVariable($taskSensitiveName, $taskOriginalSensitiveValue, 'Process')
  [Environment]::SetEnvironmentVariable($taskSafeName, $taskOriginalSafeValue, 'Process')
  foreach ($taskName in $taskOverrideNames) {
    [Environment]::SetEnvironmentVariable($taskName, $taskOriginalOverrides[$taskName], 'Process')
  }
  if (Test-Path -LiteralPath $taskChildFile) { Remove-Item -LiteralPath $taskChildFile -Force }
}
Write-Output 'PASS build child inherits safe variables only; parent environment restored'
