[CmdletBinding()]
param([switch]$Json)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
Import-Module (Join-Path $PSScriptRoot "lib\Runtime.psm1") -Force

$paths = Get-JukeboxRuntimePaths
$state = Read-RuntimeState
if ($null -eq $state) {
    $result = [ordered]@{
        configured = $false
        running    = $false
        healthy    = $false
        reason     = "not_deployed"
    }
} else {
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
    $urlHost = if ($state.host -eq "::1") { "[::1]" } elseif ($state.host -eq "localhost") { "127.0.0.1" } else { [string]$state.host }
    $healthUrl = "http://${urlHost}:$($state.port)/health"
    $allowMissingReleaseId = ([string]$state.releaseId).StartsWith(
        "legacy-fallback-",
        [System.StringComparison]::OrdinalIgnoreCase
    )
    $health = if ($check.SafeToManage) {
        Wait-AppHealth `
            -HealthUrl $healthUrl `
            -TimeoutSeconds 1 `
            -ExpectedReleaseId ([string]$state.releaseId) `
            -ExpectedProcessId ([int]$state.pid) `
            -AllowMissingReleaseId:$allowMissingReleaseId
    } else { $null }
    $process = if ($check.Exists) { Get-Process -Id ([int]$state.pid) -ErrorAction SilentlyContinue } else { $null }
    $result = [ordered]@{
        configured    = $true
        releaseId     = [string]$state.releaseId
        releasePath   = [string]$state.releasePath
        pid           = [int]$state.pid
        startedAt     = [string]$state.startedAt
        running       = $check.Exists
        commandMatch  = $check.CommandMatches
        portMatch     = $check.PortMatches
        safeToManage  = $check.SafeToManage
        healthy       = if ($null -eq $health) { $false } else { $health.Healthy }
        healthStatus  = if ($null -eq $health) { $null } else { $health.Status }
        workingSetMiB = if ($null -eq $process) { $null } else { [Math]::Round($process.WorkingSet64 / 1MB, 1) }
        handles       = if ($null -eq $process) { $null } else { $process.HandleCount }
    }
}

if ($Json) {
    $result | ConvertTo-Json -Depth 5
} else {
    [pscustomobject]$result | Format-List
}
