[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("Install", "Uninstall", "Status")]
    [string]$Action,
    [string]$TaskName = "OfficeSpinJukebox",
    [ValidateRange(0, 60)][int]$WatchdogMinutes = 5,
    [switch]$EnsureSpotify
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$launcherPath = (Resolve-Path (Join-Path $PSScriptRoot "run-local.ps1")).Path
$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

function Get-ExistingTask {
    param([string]$Name)
    return Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
}

if ($Action -eq "Status") {
    $task = Get-ExistingTask -Name $TaskName
    if ($null -eq $task) {
        [pscustomobject]@{
            installed    = $false
            taskName     = $TaskName
            user         = $currentUser
            launcherPath = $launcherPath
        } | ConvertTo-Json
        return
    }
    $info = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
    $firstAction = @($task.Actions)[0]
    $actionArgs = if ($null -ne $firstAction) { [string]$firstAction.Arguments } else { "" }
    $triggerCount = @($task.Triggers).Count
    [pscustomobject]@{
        installed      = $true
        taskName       = $TaskName
        state          = [string]$task.State
        user           = $currentUser
        launcherPath   = $launcherPath
        triggerCount   = $triggerCount
        ensureSpotify  = ($actionArgs -match "-EnsureSpotify")
        lastRunTime    = if ($null -ne $info) { $info.LastRunTime } else { $null }
        nextRunTime    = if ($null -ne $info) { $info.NextRunTime } else { $null }
        lastTaskResult = if ($null -ne $info) { $info.LastTaskResult } else { $null }
    } | ConvertTo-Json
    return
}

if ($Action -eq "Uninstall") {
    $task = Get-ExistingTask -Name $TaskName
    if ($null -eq $task) {
        [pscustomobject]@{
            uninstalled = $false
            existed     = $false
            taskName    = $TaskName
        } | ConvertTo-Json
        return
    }
    if (-not $PSCmdlet.ShouldProcess($TaskName, "Unregister Windows logon scheduled task")) {
        [pscustomobject]@{
            action     = "Uninstall"
            taskName   = $TaskName
            willMutate = $false
        } | ConvertTo-Json
        return
    }
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    [pscustomobject]@{
        uninstalled = $true
        existed     = $true
        taskName    = $TaskName
    } | ConvertTo-Json
    return
}

# Action -eq "Install"
$powershellExe = (Get-Command powershell.exe -ErrorAction Stop).Source
$spotifyFlag = if ($EnsureSpotify) { " -EnsureSpotify" } else { "" }
$arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launcherPath`"$spotifyFlag"

if (-not $PSCmdlet.ShouldProcess($TaskName, "Register current-user logon + watchdog scheduled task for $launcherPath")) {
    [pscustomobject]@{
        action          = "Install"
        taskName        = $TaskName
        user            = $currentUser
        execute         = $powershellExe
        arguments       = $arguments
        workingDir      = $repoRoot
        watchdogMinutes = $WatchdogMinutes
        ensureSpotify   = [bool]$EnsureSpotify
        willMutate      = $false
    } | ConvertTo-Json
    return
}

$taskAction = New-ScheduledTaskAction `
    -Execute $powershellExe `
    -Argument $arguments `
    -WorkingDirectory $repoRoot

$triggers = @()
$triggers += New-ScheduledTaskTrigger -AtLogOn -User $currentUser
if ($WatchdogMinutes -gt 0) {
    $triggers += New-ScheduledTaskTrigger `
        -Once `
        -At ((Get-Date).AddMinutes(1)) `
        -RepetitionInterval (New-TimeSpan -Minutes $WatchdogMinutes)
}

$principal = New-ScheduledTaskPrincipal `
    -UserId $currentUser `
    -LogonType Interactive `
    -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -MultipleInstances IgnoreNew `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 2)

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $taskAction `
    -Trigger $triggers `
    -Principal $principal `
    -Settings $settings `
    -Description "Start and keep OfficeSpin (Feishu/DingTalk/WeCom to Spotify Jukebox) running on user logon" `
    -Force | Out-Null

[pscustomobject]@{
    installed       = $true
    taskName        = $TaskName
    user            = $currentUser
    launcherPath    = $launcherPath
    watchdogMinutes = $WatchdogMinutes
    ensureSpotify   = [bool]$EnsureSpotify
} | ConvertTo-Json
