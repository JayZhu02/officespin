[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$ReleasePath,
    [string]$ReleaseId,
    [ValidateRange(5, 180)][int]$HealthTimeoutSeconds = 45
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
Import-Module (Join-Path $PSScriptRoot "lib\Runtime.psm1") -Force

$paths = Get-JukeboxRuntimePaths
$endpoint = Get-AppEndpoint
$operationLock = $null
if (-not $WhatIfPreference) {
    $operationLock = Enter-JukeboxOperationLock
}
try {
$state = Read-RuntimeState

if ([string]::IsNullOrWhiteSpace($ReleasePath)) {
    if ($null -eq $state) {
        throw "No active release exists. Run deploy.ps1 first."
    }
    $ReleasePath = [string]$state.releasePath
    $ReleaseId = [string]$state.releaseId
} else {
    $ReleasePath = Assert-ReleasePath -Path $ReleasePath
    if ([string]::IsNullOrWhiteSpace($ReleaseId)) {
        $ReleaseId = Split-Path -Leaf $ReleasePath
    }
}

$descriptor = New-ReleaseDescriptor `
    -ReleasePath $ReleasePath `
    -ReleaseId $ReleaseId `
    -HostName $endpoint.Host `
    -Port $endpoint.Port

if ($null -ne $state) {
    $allowLegacy = [string]::Equals(
        (Get-NormalizedPath ([string]$state.releasePath)),
        (Get-NormalizedPath $paths.RepoRoot),
        [System.StringComparison]::OrdinalIgnoreCase
    )
    $check = Test-ManagedProcess `
        -ProcessId ([int]$state.pid) `
        -Port ([int]$state.port) `
        -ReleasePath ([string]$state.releasePath) `
        -AllowLegacyRelativeCommand:$allowLegacy
    if ($check.SafeToManage) {
        [pscustomobject]@{ started = $false; alreadyRunning = $true; pid = [int]$state.pid } | ConvertTo-Json
        return
    }
    if ($check.Exists) {
        throw "State PID exists but cannot be verified; refusing to start a second process."
    }
}

$owners = @(Get-PortOwnerProcessIds -Port $endpoint.Port)
if ($owners.Count -gt 0) {
    throw "Port $($endpoint.Port) is owned by an unmanaged process; refusing to start."
}

if ($WhatIfPreference) {
    [pscustomobject]@{
        action       = "start"
        releasePath  = $descriptor.releasePath
        releaseId    = $descriptor.releaseId
        healthUrl    = $endpoint.HealthUrl
        willMutate   = $false
    } | ConvertTo-Json
    return
}
if (-not $PSCmdlet.ShouldProcess($descriptor.releasePath, "start hidden process and require HTTP 200 health")) {
    return
}

$result = Start-ReleaseAndWait -Descriptor $descriptor -HealthTimeoutSeconds $HealthTimeoutSeconds
if (-not $result.Health.Healthy) {
    Stop-NewlyStartedProcess -Process $result.Started.Process
    throw "Started process did not pass its health gate."
}
$previous = if ($null -eq $state) { $null } else { $state.previous }
$nextState = New-RuntimeState `
    -Descriptor $descriptor `
    -ProcessId $result.Started.Pid `
    -StdoutLog $result.Started.StdoutLog `
    -StderrLog $result.Started.StderrLog `
    -Previous $previous
Write-JsonAtomic -Path $paths.CurrentFile -Value $nextState
[pscustomobject]@{ started = $true; pid = $result.Started.Pid; health = $result.Health.Status } | ConvertTo-Json
} finally {
    if ($null -ne $operationLock) {
        $operationLock.Dispose()
    }
}
