[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = "High")]
param(
    [Nullable[int]]$AdoptPid,
    [string]$FallbackRef = "HEAD^",
    [ValidateRange(5, 180)][int]$HealthTimeoutSeconds = 45
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
Import-Module (Join-Path $PSScriptRoot "lib\Runtime.psm1") -Force

function Invoke-CheckedNative {
    param([string]$FilePath, [string[]]$Arguments)
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$([System.IO.Path]::GetFileName($FilePath)) failed with exit code $LASTEXITCODE."
    }
}

function Get-GitText {
    param([string]$GitPath, [string[]]$Arguments)
    $output = & $GitPath @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "git failed with exit code $LASTEXITCODE."
    }
    ($output -join [Environment]::NewLine).Trim()
}

function New-BuiltRelease {
    param(
        [Parameter(Mandatory = $true)][string]$Commit,
        [Parameter(Mandatory = $true)][string]$TargetPath,
        [Parameter(Mandatory = $true)][string]$StagingArchive,
        [switch]$LegacyFallback
    )

    $safeTarget = Assert-RuntimePath -Path $TargetPath
    $safeArchive = Assert-RuntimePath -Path $StagingArchive
    if ((Test-Path -LiteralPath $safeTarget) -or (Test-Path -LiteralPath $safeArchive)) {
        throw "Release or staging target already exists; refusing to overwrite it."
    }

    Push-Location $paths.RepoRoot
    try {
        Invoke-CheckedNative -FilePath $git -Arguments @(
            "archive",
            "--format=tar",
            "--output=$safeArchive",
            $Commit
        )
    } finally {
        Pop-Location
    }
    New-Item -ItemType Directory -Path $safeTarget -ErrorAction Stop | Out-Null
    Invoke-CheckedNative -FilePath $tar -Arguments @("-xf", $safeArchive, "-C", $safeTarget)
    Remove-Item -LiteralPath $safeArchive -Force -ErrorAction Stop

    Push-Location $safeTarget
    try {
        Invoke-CheckedNative -FilePath $npm -Arguments @("ci")
        Invoke-CheckedNative -FilePath $npm -Arguments @("run", "check")
        $verificationArguments = @(
            (Join-Path $paths.RepoRoot "scripts\verify-release.mjs"),
            "--release", $safeTarget,
            "--repo-root", $paths.RepoRoot
        )
        if ($LegacyFallback) {
            $verificationArguments += "--allow-legacy-fallback"
        }
        Invoke-CheckedNative -FilePath $node -Arguments $verificationArguments
    } finally {
        Pop-Location
    }
}

$paths = Get-JukeboxRuntimePaths
$endpoint = Get-AppEndpoint
$git = Get-RequiredCommand "git.exe"
$npm = Get-RequiredCommand "npm.cmd"
$tar = Get-RequiredCommand "tar.exe"
$node = Get-RequiredCommand "node.exe"

Push-Location $paths.RepoRoot
try {
    $dirty = Get-GitText -GitPath $git -Arguments @("status", "--porcelain", "--untracked-files=all")
    if (-not [string]::IsNullOrWhiteSpace($dirty)) {
        throw "Git worktree is not clean; commit or intentionally remove pending changes before deployment."
    }
    $sha = Get-GitText -GitPath $git -Arguments @("rev-parse", "HEAD")
} finally {
    Pop-Location
}

if ($sha -notmatch '^[0-9a-fA-F]{40}$') {
    throw "Unable to resolve a full Git commit SHA."
}
$shortSha = $sha.Substring(0, 12).ToLowerInvariant()
$releaseName = "{0}-{1}" -f (Get-Date -Format "yyyyMMdd-HHmmss"), $shortSha
$releasePath = Assert-RuntimePath -Path (Join-Path $paths.ReleasesRoot $releaseName)
$archivePath = Assert-RuntimePath -Path (Join-Path $paths.StagingRoot ($releaseName + ".tar"))

$operationLock = $null
if (-not $WhatIfPreference) {
    $operationLock = Enter-JukeboxOperationLock
}
try {
$current = Read-RuntimeState
$previousDescriptor = $null
$managedProcess = $null
$legacyAdoption = $false
$fallbackSha = $null
$fallbackReleasePath = $null
$fallbackArchivePath = $null
$owners = @(Get-PortOwnerProcessIds -Port $endpoint.Port)

if ($null -ne $current) {
    if ($null -ne $AdoptPid) {
        throw "-AdoptPid is only valid for the first deployment when current.json does not exist."
    }
    $previousDescriptor = New-ReleaseDescriptor `
        -ReleasePath ([string]$current.releasePath) `
        -ReleaseId ([string]$current.releaseId) `
        -HostName ([string]$current.host) `
        -Port ([int]$current.port)
    $allowLegacy = [string]::Equals(
        (Get-NormalizedPath ([string]$current.releasePath)),
        (Get-NormalizedPath $paths.RepoRoot),
        [System.StringComparison]::OrdinalIgnoreCase
    )
    $managedProcess = Test-ManagedProcess `
        -ProcessId ([int]$current.pid) `
        -Port ([int]$current.port) `
        -ReleasePath ([string]$current.releasePath) `
        -AllowLegacyRelativeCommand:$allowLegacy
    if ($managedProcess.Exists -and -not $managedProcess.SafeToManage) {
        throw "current.json PID exists but does not match both the managed command and port; refusing deployment."
    }
    if (-not $managedProcess.Exists -and $owners.Count -gt 0) {
        throw "The configured port is owned by an unmanaged process; refusing deployment."
    }
} elseif ($owners.Count -gt 0) {
    if ($null -eq $AdoptPid) {
        throw "Port $($endpoint.Port) is already in use. The first deployment requires explicit -AdoptPid <pid>."
    }
    if ($owners.Count -ne 1 -or $owners[0] -ne [int]$AdoptPid) {
        throw "-AdoptPid does not uniquely own the configured listening port."
    }
    $adoptCheck = Test-ManagedProcess `
        -ProcessId ([int]$AdoptPid) `
        -Port $endpoint.Port `
        -ReleasePath $paths.RepoRoot `
        -AllowLegacyRelativeCommand
    if (-not $adoptCheck.SafeToManage) {
        throw "The adopted PID is not a verified jukebox process listening on the configured port."
    }
    $adoptHealth = Wait-AppHealth -HealthUrl $endpoint.HealthUrl -TimeoutSeconds 5
    if (-not $adoptHealth.Healthy) {
        throw "The adopted PID did not expose the expected jukebox health contract."
    }
    Push-Location $paths.RepoRoot
    try {
        $fallbackSha = Get-GitText -GitPath $git -Arguments @(
            "rev-parse",
            "--verify",
            "$FallbackRef^{commit}"
        )
    } finally {
        Pop-Location
    }
    if ($fallbackSha -notmatch '^[0-9a-fA-F]{40}$' -or $fallbackSha -eq $sha) {
        throw "FallbackRef must resolve to a different full Git commit."
    }
    $fallbackShortSha = $fallbackSha.Substring(0, 12).ToLowerInvariant()
    $fallbackName = "$releaseName-fallback-$fallbackShortSha"
    $fallbackReleasePath = Assert-RuntimePath -Path (Join-Path $paths.ReleasesRoot $fallbackName)
    $fallbackArchivePath = Assert-RuntimePath -Path (Join-Path $paths.StagingRoot ($fallbackName + ".tar"))
    $legacyAdoption = $true
    $managedProcess = $adoptCheck
    $previousDescriptor = New-ReleaseDescriptor `
        -ReleasePath $fallbackReleasePath `
        -ReleaseId ("legacy-fallback-" + $fallbackSha.ToLowerInvariant()) `
        -HostName $endpoint.Host `
        -Port $endpoint.Port
} elseif ($null -ne $AdoptPid) {
    throw "-AdoptPid was supplied but no process owns the configured port."
}

if ($WhatIfPreference) {
    [pscustomobject]@{
        action              = "deploy"
        commit              = $sha
        releasePath         = $releasePath
        archivePath         = $archivePath
        adoptedPid          = if ($null -eq $AdoptPid) { $null } else { [int]$AdoptPid }
        fallbackCommit      = $fallbackSha
        fallbackReleasePath = $fallbackReleasePath
        previousReleasePath = if ($null -eq $previousDescriptor) { $null } else { $previousDescriptor.releasePath }
        healthUrl           = $endpoint.HealthUrl
        checks              = @("git archive", "npm ci", "npm run check", "verify-release")
        willMutate          = $false
    } | ConvertTo-Json -Depth 4
    return
}

if (-not $PSCmdlet.ShouldProcess($releasePath, "build, health-check, and atomically activate release $shortSha")) {
    return
}

Initialize-RuntimeDirectories | Out-Null
Invoke-CheckedNative -FilePath $node -Arguments @(
    (Join-Path $paths.RepoRoot "scripts\doctor.mjs"),
    "--json"
)
if ($legacyAdoption) {
    New-BuiltRelease `
        -Commit $fallbackSha `
        -TargetPath $fallbackReleasePath `
        -StagingArchive $fallbackArchivePath `
        -LegacyFallback
}
New-BuiltRelease -Commit $sha -TargetPath $releasePath -StagingArchive $archivePath

if ($null -ne $managedProcess -and $managedProcess.Exists) {
    $oldPid = if ($legacyAdoption) { [int]$AdoptPid } else { [int]$current.pid }
    $oldRelease = if ($legacyAdoption) { $paths.RepoRoot } else { [string]$current.releasePath }
    $oldPort = if ($legacyAdoption) { $endpoint.Port } else { [int]$current.port }
    Stop-ManagedProcess `
        -ProcessId $oldPid `
        -Port $oldPort `
        -ReleasePath $oldRelease `
        -AllowLegacyRelativeCommand:$legacyAdoption
}

$candidate = New-ReleaseDescriptor `
    -ReleasePath $releasePath `
    -ReleaseId $sha.ToLowerInvariant() `
    -HostName $endpoint.Host `
    -Port $endpoint.Port
$candidateResult = $null
try {
    $candidateResult = Start-ReleaseAndWait -Descriptor $candidate -HealthTimeoutSeconds $HealthTimeoutSeconds
    if (-not $candidateResult.Health.Healthy) {
        throw "Candidate health gate did not return HTTP 200 within $HealthTimeoutSeconds seconds."
    }
    $nextState = New-RuntimeState `
        -Descriptor $candidate `
        -ProcessId $candidateResult.Started.Pid `
        -StdoutLog $candidateResult.Started.StdoutLog `
        -StderrLog $candidateResult.Started.StderrLog `
        -Previous $previousDescriptor
    Write-JsonAtomic -Path $paths.CurrentFile -Value $nextState
    [pscustomobject]@{
        deployed  = $true
        releaseId = $candidate.releaseId
        pid       = $candidateResult.Started.Pid
        health    = $candidateResult.Health.Status
    } | ConvertTo-Json
} catch {
    $failure = $_
    if ($null -ne $candidateResult) {
        Stop-NewlyStartedProcess -Process $candidateResult.Started.Process
    }
    $restored = $false
    $restoreError = $null
    $restore = $null
    if ($null -ne $previousDescriptor) {
        try {
            $allowMissingPreviousReleaseId = ([string]$previousDescriptor.releaseId).StartsWith(
                "legacy-fallback-",
                [System.StringComparison]::OrdinalIgnoreCase
            )
            $restore = Start-ReleaseAndWait `
                -Descriptor $previousDescriptor `
                -HealthTimeoutSeconds $HealthTimeoutSeconds `
                -AllowMissingReleaseId:$allowMissingPreviousReleaseId
            if (-not $restore.Health.Healthy) {
                throw "Previous release failed its recovery health gate."
            }
            $restoredState = New-RuntimeState `
                -Descriptor $previousDescriptor `
                -ProcessId $restore.Started.Pid `
                -StdoutLog $restore.Started.StdoutLog `
                -StderrLog $restore.Started.StderrLog
            Write-JsonAtomic -Path $paths.CurrentFile -Value $restoredState
            $restored = $true
        } catch {
            if ($null -ne $restore) {
                Stop-NewlyStartedProcess -Process $restore.Started.Process
            }
            $restoreError = $_.Exception.GetType().Name
        }
    }
    Write-JsonAtomic -Path $paths.FailedFile -Value ([ordered]@{
        timestamp          = [DateTimeOffset]::UtcNow.ToString("o")
        candidateReleaseId = $candidate.releaseId
        failureType        = $failure.Exception.GetType().Name
        previousRestored   = $restored
        restoreFailureType = $restoreError
    })
    throw "Deployment failed health gating. Previous release restored: $restored."
}
} finally {
    if ($null -ne $operationLock) {
        $operationLock.Dispose()
    }
}
