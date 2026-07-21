Set-StrictMode -Version Latest

function Get-JukeboxRuntimePaths {
    $repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\.."))
    $runtimeRoot = [System.IO.Path]::GetFullPath((Join-Path $repoRoot ".runtime"))

    [pscustomobject]@{
        RepoRoot       = $repoRoot
        RuntimeRoot    = $runtimeRoot
        ReleasesRoot   = Join-Path $runtimeRoot "releases"
        StagingRoot    = Join-Path $runtimeRoot "staging"
        LogsRoot       = Join-Path $runtimeRoot "logs"
        SoakRoot       = Join-Path $runtimeRoot "soak"
        QuarantineRoot = Join-Path $runtimeRoot "quarantine"
        CurrentFile    = Join-Path $runtimeRoot "current.json"
        FailedFile     = Join-Path $runtimeRoot "last-failed-deploy.json"
    }
}

function Get-NormalizedPath {
    param([Parameter(Mandatory = $true)][string]$Path)

    [System.IO.Path]::GetFullPath($Path).TrimEnd(
        [System.IO.Path]::DirectorySeparatorChar,
        [System.IO.Path]::AltDirectorySeparatorChar
    )
}

function Assert-PathInside {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Parent,
        [switch]$AllowParent
    )

    $fullPath = Get-NormalizedPath $Path
    $fullParent = Get-NormalizedPath $Parent
    $comparison = [System.StringComparison]::OrdinalIgnoreCase
    $isParent = [string]::Equals($fullPath, $fullParent, $comparison)
    $prefix = $fullParent + [System.IO.Path]::DirectorySeparatorChar
    if ((-not ($AllowParent -and $isParent)) -and (-not $fullPath.StartsWith($prefix, $comparison))) {
        throw "Unsafe path outside the allowed directory: $fullPath"
    }
    $fullPath
}

function Assert-RuntimePath {
    param([Parameter(Mandatory = $true)][string]$Path, [switch]$AllowRoot)
    $paths = Get-JukeboxRuntimePaths
    Assert-PathInside -Path $Path -Parent $paths.RuntimeRoot -AllowParent:$AllowRoot
}

function Assert-ReleasePath {
    param([Parameter(Mandatory = $true)][string]$Path, [switch]$AllowLegacyRoot)
    $paths = Get-JukeboxRuntimePaths
    $fullPath = Get-NormalizedPath $Path
    if ($AllowLegacyRoot -and [string]::Equals(
            $fullPath,
            (Get-NormalizedPath $paths.RepoRoot),
            [System.StringComparison]::OrdinalIgnoreCase
        )) {
        return $fullPath
    }
    Assert-PathInside -Path $fullPath -Parent $paths.ReleasesRoot
}

function Initialize-RuntimeDirectories {
    $paths = Get-JukeboxRuntimePaths
    @(
        $paths.RuntimeRoot,
        $paths.ReleasesRoot,
        $paths.StagingRoot,
        $paths.LogsRoot,
        $paths.SoakRoot,
        $paths.QuarantineRoot
    ) | ForEach-Object {
        $safePath = Assert-RuntimePath -Path $_ -AllowRoot
        if (-not (Test-Path -LiteralPath $safePath -PathType Container)) {
            New-Item -ItemType Directory -Path $safePath -Force -ErrorAction Stop | Out-Null
        }
    }
    $paths
}

function Enter-JukeboxOperationLock {
    $paths = Initialize-RuntimeDirectories
    $lockPath = Assert-RuntimePath -Path (Join-Path $paths.RuntimeRoot "operation.lock")
    try {
        [System.IO.File]::Open(
            $lockPath,
            [System.IO.FileMode]::OpenOrCreate,
            [System.IO.FileAccess]::ReadWrite,
            [System.IO.FileShare]::None
        )
    } catch {
        throw "Another jukebox start/deploy/rollback operation is already running."
    }
}

function Get-DotEnvSetting {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [AllowNull()][string]$DefaultValue = $null
    )

    $paths = Get-JukeboxRuntimePaths
    $envPath = Join-Path $paths.RepoRoot ".env"
    if (-not (Test-Path -LiteralPath $envPath -PathType Leaf)) {
        return $DefaultValue
    }

    foreach ($line in [System.IO.File]::ReadLines($envPath)) {
        if ($line -match '^\s*#' -or $line -notmatch '^\s*([^=\s]+)\s*=\s*(.*)$') {
            continue
        }
        if (-not [string]::Equals($Matches[1], $Name, [System.StringComparison]::Ordinal)) {
            continue
        }
        $value = $Matches[2].Trim()
        if ($value.Length -ge 2) {
            $first = $value.Substring(0, 1)
            $last = $value.Substring($value.Length - 1, 1)
            if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
                $value = $value.Substring(1, $value.Length - 2)
            }
        }
        return $value
    }
    $DefaultValue
}

function Get-AppEndpoint {
    $hostName = Get-DotEnvSetting -Name "SERVER_HOST" -DefaultValue "127.0.0.1"
    if ([string]::IsNullOrWhiteSpace($hostName)) {
        $hostName = "127.0.0.1"
    }
    if ($hostName -notin @("127.0.0.1", "localhost", "::1")) {
        throw "SERVER_HOST must remain loopback-only for managed local releases."
    }

    $portText = Get-DotEnvSetting -Name "PORT" -DefaultValue "3000"
    $port = 0
    if (-not [int]::TryParse($portText, [ref]$port) -or $port -lt 1 -or $port -gt 65535) {
        throw "PORT must be an integer between 1 and 65535."
    }

    $urlHost = if ($hostName -eq "::1") { "[::1]" } elseif ($hostName -eq "localhost") { "127.0.0.1" } else { $hostName }
    [pscustomobject]@{
        Host      = $hostName
        Port      = $port
        HealthUrl = "http://${urlHost}:$port/health"
    }
}

function Get-RequiredCommand {
    param([Parameter(Mandatory = $true)][string]$Name)
    $command = Get-Command $Name -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $command) {
        throw "Required command is unavailable: $Name"
    }
    $command.Source
}

function Read-RuntimeState {
    $paths = Get-JukeboxRuntimePaths
    if (-not (Test-Path -LiteralPath $paths.CurrentFile -PathType Leaf)) {
        return $null
    }
    try {
        $state = Get-Content -LiteralPath $paths.CurrentFile -Raw -Encoding UTF8 | ConvertFrom-Json -ErrorAction Stop
        if ($state.schemaVersion -ne 1) {
            throw "Unsupported schema version."
        }
        if ($null -eq $state.releasePath -or $null -eq $state.pid -or $null -eq $state.port) {
            throw "Required fields are missing."
        }
        Assert-ReleasePath -Path ([string]$state.releasePath) -AllowLegacyRoot | Out-Null
        $state
    } catch {
        throw "Invalid .runtime/current.json; refusing to manage a process: $($_.Exception.Message)"
    }
}

function Write-JsonAtomic {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)]$Value
    )

    $safePath = Assert-RuntimePath -Path $Path
    $directory = Split-Path -Parent $safePath
    if (-not (Test-Path -LiteralPath $directory -PathType Container)) {
        New-Item -ItemType Directory -Path $directory -Force -ErrorAction Stop | Out-Null
    }
    $tempPath = Assert-RuntimePath -Path (Join-Path $directory (".{0}.{1}.tmp" -f ([System.IO.Path]::GetFileName($safePath)), [guid]::NewGuid().ToString("N")))
    try {
        $json = $Value | ConvertTo-Json -Depth 10
        [System.IO.File]::WriteAllText($tempPath, $json + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
        Move-Item -LiteralPath $tempPath -Destination $safePath -Force -ErrorAction Stop
    } finally {
        if (Test-Path -LiteralPath $tempPath -PathType Leaf) {
            Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue
        }
    }
}

function Get-ProcessCommandLine {
    param([Parameter(Mandatory = $true)][int]$ProcessId)
    try {
        $instance = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction Stop
        if ($null -eq $instance) { return $null }
        [string]$instance.CommandLine
    } catch {
        return $null
    }
}

function Get-PortOwnerProcessIds {
    param([Parameter(Mandatory = $true)][int]$Port)

    $owners = @()
    foreach ($line in (& netstat.exe -ano -p TCP 2>$null)) {
        if ($line -match '^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$' -and [int]$Matches[1] -eq $Port) {
            $owners += [int]$Matches[2]
        }
    }
    @($owners | Select-Object -Unique)
}

function Test-ManagedProcess {
    param(
        [Parameter(Mandatory = $true)][int]$ProcessId,
        [Parameter(Mandatory = $true)][int]$Port,
        [Parameter(Mandatory = $true)][string]$ReleasePath,
        [switch]$AllowLegacyRelativeCommand
    )

    $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    $exists = $null -ne $process
    $commandLine = if ($exists) { Get-ProcessCommandLine -ProcessId $ProcessId } else { $null }
    $normalizedCommand = if ($null -eq $commandLine) { "" } else { $commandLine.Replace('\', '/').ToLowerInvariant() }
    $normalizedRelease = (Get-NormalizedPath $ReleasePath).Replace('\', '/').ToLowerInvariant()
    $entryMatches = $normalizedCommand -match '(^|[\s"''])([^\s"'']*/)?dist/index\.js([\s"'']|$)'
    $releaseMatches = $normalizedCommand.Contains($normalizedRelease + "/dist/index.js")
    $commandMatches = $exists -and $entryMatches -and ($releaseMatches -or $AllowLegacyRelativeCommand)
    $owners = @(Get-PortOwnerProcessIds -Port $Port)
    $portMatches = $owners -contains $ProcessId

    [pscustomobject]@{
        ProcessId      = $ProcessId
        Exists         = $exists
        CommandMatches = $commandMatches
        PortMatches    = $portMatches
        SafeToManage   = $exists -and $commandMatches -and $portMatches
    }
}

function Stop-ManagedProcess {
    param(
        [Parameter(Mandatory = $true)][int]$ProcessId,
        [Parameter(Mandatory = $true)][int]$Port,
        [Parameter(Mandatory = $true)][string]$ReleasePath,
        [switch]$AllowLegacyRelativeCommand
    )

    $check = Test-ManagedProcess -ProcessId $ProcessId -Port $Port -ReleasePath $ReleasePath -AllowLegacyRelativeCommand:$AllowLegacyRelativeCommand
    if (-not $check.Exists) {
        return
    }
    if (-not $check.SafeToManage) {
        throw "Refusing to stop PID $ProcessId because its command line and listening port do not both match the managed release."
    }
    Stop-Process -Id $ProcessId -Force -ErrorAction Stop
    try { Wait-Process -Id $ProcessId -Timeout 10 -ErrorAction SilentlyContinue } catch { }
}

function Stop-NewlyStartedProcess {
    param([Parameter(Mandatory = $true)][System.Diagnostics.Process]$Process)
    try {
        if (-not $Process.HasExited) {
            $Process.Kill()
            $Process.WaitForExit(10000) | Out-Null
        }
    } catch { }
}

function Start-ManagedProcess {
    param(
        [Parameter(Mandatory = $true)][string]$ReleasePath,
        [Parameter(Mandatory = $true)][string]$ReleaseId
    )

    $paths = Initialize-RuntimeDirectories
    $safeRelease = Assert-ReleasePath -Path $ReleasePath -AllowLegacyRoot
    $entryPoint = Join-Path $safeRelease "dist\index.js"
    if (-not (Test-Path -LiteralPath $entryPoint -PathType Leaf)) {
        throw "Release entry point is missing: $entryPoint"
    }

    $nodePath = Get-RequiredCommand "node.exe"
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
    $safeReleaseId = $ReleaseId -replace '[^A-Za-z0-9._-]', '_'
    $stdoutPath = Assert-RuntimePath -Path (Join-Path $paths.LogsRoot "runtime.$stamp.$safeReleaseId.stdout.log")
    $stderrPath = Assert-RuntimePath -Path (Join-Path $paths.LogsRoot "runtime.$stamp.$safeReleaseId.stderr.log")

    $environment = @{
        DOTENV_CONFIG_PATH = Join-Path $paths.RepoRoot ".env"
        DATA_DIR           = Join-Path $paths.RepoRoot "data"
        APP_RELEASE_ID     = $ReleaseId
        LOG_DIR            = $paths.LogsRoot
    }
    $previous = @{}
    foreach ($name in $environment.Keys) {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name, "Process")
        [Environment]::SetEnvironmentVariable($name, $environment[$name], "Process")
    }

    try {
        $quotedEntry = '"{0}"' -f $entryPoint
        $process = Start-Process -FilePath $nodePath `
            -ArgumentList $quotedEntry `
            -WorkingDirectory $safeRelease `
            -WindowStyle Hidden `
            -RedirectStandardOutput $stdoutPath `
            -RedirectStandardError $stderrPath `
            -PassThru `
            -ErrorAction Stop
    } finally {
        foreach ($name in $environment.Keys) {
            [Environment]::SetEnvironmentVariable($name, $previous[$name], "Process")
        }
    }

    [pscustomobject]@{
        Process   = $process
        Pid       = $process.Id
        StdoutLog = $stdoutPath
        StderrLog = $stderrPath
    }
}

function Wait-AppHealth {
    param(
        [Parameter(Mandatory = $true)][string]$HealthUrl,
        [int]$TimeoutSeconds = 45,
        [AllowNull()][string]$ExpectedReleaseId = $null,
        [Nullable[int]]$ExpectedProcessId,
        [switch]$AllowMissingReleaseId
    )

    $deadline = [DateTimeOffset]::UtcNow.AddSeconds([Math]::Max(1, $TimeoutSeconds))
    $lastStatus = $null
    do {
        try {
            $response = Invoke-WebRequest -Uri $HealthUrl -Method Get -UseBasicParsing -TimeoutSec 3 -ErrorAction Stop
            if ([int]$response.StatusCode -eq 200) {
                try {
                    $body = $response.Content | ConvertFrom-Json -ErrorAction Stop
                    $lastStatus = if ($null -ne $body.status) { [string]$body.status } else { "unknown" }
                } catch {
                    $lastStatus = "invalid_json"
                    continue
                }
                $okProperty = $body.PSObject.Properties["ok"]
                $spotifyAuthorizedProperty = $body.PSObject.Properties["spotifyAuthorized"]
                if (
                    $null -eq $okProperty `
                    -or $okProperty.Value -ne $true `
                    -or $null -eq $spotifyAuthorizedProperty `
                    -or $spotifyAuthorizedProperty.Value -isnot [bool]
                ) {
                    $lastStatus = "invalid_health_contract"
                    continue
                }
                if (-not [string]::IsNullOrWhiteSpace($ExpectedReleaseId)) {
                    $actualReleaseId = if ($null -ne $body.runtime -and $null -ne $body.runtime.releaseId) {
                        [string]$body.runtime.releaseId
                    } else {
                        $null
                    }
                    if ([string]::IsNullOrWhiteSpace($actualReleaseId)) {
                        $lastStatus = "release_id_missing"
                        if (-not $AllowMissingReleaseId) {
                            continue
                        }
                    } elseif (-not [string]::Equals(
                            $actualReleaseId,
                            $ExpectedReleaseId,
                            [System.StringComparison]::OrdinalIgnoreCase
                        )) {
                        $lastStatus = "release_id_mismatch"
                        continue
                    }
                }
                if ($null -ne $ExpectedProcessId) {
                    $actualProcessId = if ($null -ne $body.runtime -and $null -ne $body.runtime.pid) {
                        [int]$body.runtime.pid
                    } else {
                        $null
                    }
                    if ($null -eq $actualProcessId) {
                        $lastStatus = "runtime_pid_missing"
                        if (-not $AllowMissingReleaseId) {
                            continue
                        }
                    } elseif ($actualProcessId -ne [int]$ExpectedProcessId) {
                        $lastStatus = "runtime_pid_mismatch"
                        continue
                    }
                }
                return [pscustomobject]@{ Healthy = $true; HttpStatus = 200; Status = $lastStatus }
            }
        } catch { }
        Start-Sleep -Milliseconds 750
    } while ([DateTimeOffset]::UtcNow -lt $deadline)

    [pscustomobject]@{ Healthy = $false; HttpStatus = $null; Status = $lastStatus }
}

function New-ReleaseDescriptor {
    param(
        [Parameter(Mandatory = $true)][string]$ReleasePath,
        [Parameter(Mandatory = $true)][string]$ReleaseId,
        [Parameter(Mandatory = $true)][string]$HostName,
        [Parameter(Mandatory = $true)][int]$Port
    )
    [ordered]@{
        releasePath = Get-NormalizedPath $ReleasePath
        releaseId   = $ReleaseId
        host         = $HostName
        port         = $Port
    }
}

function New-RuntimeState {
    param(
        [Parameter(Mandatory = $true)]$Descriptor,
        [Parameter(Mandatory = $true)][int]$ProcessId,
        [Parameter(Mandatory = $true)][string]$StdoutLog,
        [Parameter(Mandatory = $true)][string]$StderrLog,
        [AllowNull()]$Previous = $null
    )
    [ordered]@{
        schemaVersion = 1
        releasePath   = [string]$Descriptor.releasePath
        releaseId     = [string]$Descriptor.releaseId
        pid           = $ProcessId
        host          = [string]$Descriptor.host
        port          = [int]$Descriptor.port
        startedAt     = [DateTimeOffset]::UtcNow.ToString("o")
        stdoutLog     = $StdoutLog
        stderrLog     = $StderrLog
        previous      = $Previous
    }
}

function Start-ReleaseAndWait {
    param(
        [Parameter(Mandatory = $true)]$Descriptor,
        [int]$HealthTimeoutSeconds = 45,
        [switch]$AllowMissingReleaseId
    )
    $started = Start-ManagedProcess -ReleasePath $Descriptor.releasePath -ReleaseId $Descriptor.releaseId
    $urlHost = if ($Descriptor.host -eq "::1") { "[::1]" } elseif ($Descriptor.host -eq "localhost") { "127.0.0.1" } else { $Descriptor.host }
    $healthUrl = "http://${urlHost}:$($Descriptor.port)/health"
    $health = Wait-AppHealth `
        -HealthUrl $healthUrl `
        -TimeoutSeconds $HealthTimeoutSeconds `
        -ExpectedReleaseId ([string]$Descriptor.releaseId) `
        -ExpectedProcessId $started.Pid `
        -AllowMissingReleaseId:$AllowMissingReleaseId
    if ($health.Healthy) {
        $processCheck = Test-ManagedProcess `
            -ProcessId $started.Pid `
            -Port ([int]$Descriptor.port) `
            -ReleasePath ([string]$Descriptor.releasePath)
        if (-not $processCheck.SafeToManage) {
            $health = [pscustomobject]@{
                Healthy    = $false
                HttpStatus = 200
                Status     = "process_or_port_mismatch"
            }
        }
    }
    [pscustomobject]@{
        Started = $started
        Health  = $health
    }
}

Export-ModuleMember -Function @(
    "Get-JukeboxRuntimePaths",
    "Get-NormalizedPath",
    "Assert-PathInside",
    "Assert-RuntimePath",
    "Assert-ReleasePath",
    "Initialize-RuntimeDirectories",
    "Enter-JukeboxOperationLock",
    "Get-DotEnvSetting",
    "Get-AppEndpoint",
    "Get-RequiredCommand",
    "Read-RuntimeState",
    "Write-JsonAtomic",
    "Get-ProcessCommandLine",
    "Get-PortOwnerProcessIds",
    "Test-ManagedProcess",
    "Stop-ManagedProcess",
    "Stop-NewlyStartedProcess",
    "Start-ManagedProcess",
    "Wait-AppHealth",
    "New-ReleaseDescriptor",
    "New-RuntimeState",
    "Start-ReleaseAndWait"
)
