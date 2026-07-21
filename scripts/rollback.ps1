[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = "High")]
param([ValidateRange(5, 180)][int]$HealthTimeoutSeconds = 45)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
Import-Module (Join-Path $PSScriptRoot "lib\Runtime.psm1") -Force

$paths = Get-JukeboxRuntimePaths
$operationLock = $null
if (-not $WhatIfPreference) {
    $operationLock = Enter-JukeboxOperationLock
}
try {
$current = Read-RuntimeState
if ($null -eq $current) {
    throw "No active release exists."
}
if ($null -eq $current.previous) {
    throw "No previous release is recorded."
}

$previous = New-ReleaseDescriptor `
    -ReleasePath ([string]$current.previous.releasePath) `
    -ReleaseId ([string]$current.previous.releaseId) `
    -HostName ([string]$current.previous.host) `
    -Port ([int]$current.previous.port)
$active = New-ReleaseDescriptor `
    -ReleasePath ([string]$current.releasePath) `
    -ReleaseId ([string]$current.releaseId) `
    -HostName ([string]$current.host) `
    -Port ([int]$current.port)

$allowLegacy = [string]::Equals(
    (Get-NormalizedPath ([string]$current.releasePath)),
    (Get-NormalizedPath $paths.RepoRoot),
    [System.StringComparison]::OrdinalIgnoreCase
)
$check = Test-ManagedProcess `
    -ProcessId ([int]$current.pid) `
    -Port ([int]$current.port) `
    -ReleasePath ([string]$current.releasePath) `
    -AllowLegacyRelativeCommand:$allowLegacy
if ($check.Exists -and -not $check.SafeToManage) {
    throw "Current PID cannot be verified by both command line and port; refusing rollback."
}
$owners = @(Get-PortOwnerProcessIds -Port ([int]$previous.port))
if (-not $check.Exists -and $owners.Count -gt 0) {
    throw "Rollback port is owned by an unmanaged process."
}

if ($WhatIfPreference) {
    [pscustomobject]@{
        action          = "rollback"
        fromReleaseId   = $active.releaseId
        toReleaseId     = $previous.releaseId
        toReleasePath   = $previous.releasePath
        willMutate      = $false
    } | ConvertTo-Json
    return
}
if (-not $PSCmdlet.ShouldProcess($previous.releasePath, "stop current release, health-check previous release, and atomically switch current.json")) {
    return
}

if ($check.Exists) {
    Stop-ManagedProcess `
        -ProcessId ([int]$current.pid) `
        -Port ([int]$current.port) `
        -ReleasePath ([string]$current.releasePath) `
        -AllowLegacyRelativeCommand:$allowLegacy
}

$previousResult = $null
try {
    $allowMissingPreviousReleaseId = ([string]$previous.releaseId).StartsWith(
        "legacy-fallback-",
        [System.StringComparison]::OrdinalIgnoreCase
    )
    $previousResult = Start-ReleaseAndWait `
        -Descriptor $previous `
        -HealthTimeoutSeconds $HealthTimeoutSeconds `
        -AllowMissingReleaseId:$allowMissingPreviousReleaseId
    if (-not $previousResult.Health.Healthy) {
        throw "Previous release did not pass the rollback health gate."
    }
    $nextState = New-RuntimeState `
        -Descriptor $previous `
        -ProcessId $previousResult.Started.Pid `
        -StdoutLog $previousResult.Started.StdoutLog `
        -StderrLog $previousResult.Started.StderrLog `
        -Previous $active
    Write-JsonAtomic -Path $paths.CurrentFile -Value $nextState
    [pscustomobject]@{ rolledBack = $true; releaseId = $previous.releaseId; pid = $previousResult.Started.Pid } | ConvertTo-Json
} catch {
    if ($null -ne $previousResult) {
        Stop-NewlyStartedProcess -Process $previousResult.Started.Process
    }
    $restore = Start-ReleaseAndWait -Descriptor $active -HealthTimeoutSeconds $HealthTimeoutSeconds
    if ($restore.Health.Healthy) {
        $restoreState = New-RuntimeState `
            -Descriptor $active `
            -ProcessId $restore.Started.Pid `
            -StdoutLog $restore.Started.StdoutLog `
            -StderrLog $restore.Started.StderrLog `
            -Previous $previous
        Write-JsonAtomic -Path $paths.CurrentFile -Value $restoreState
    } else {
        Stop-NewlyStartedProcess -Process $restore.Started.Process
    }
    throw "Rollback failed; active release recovery health result: $($restore.Health.Healthy)."
}
} finally {
    if ($null -ne $operationLock) {
        $operationLock.Dispose()
    }
}
