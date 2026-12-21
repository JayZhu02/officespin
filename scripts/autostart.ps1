[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("Install", "Uninstall", "Status")]
    [string]$Action,
    [string]$TaskName = "DingBeatJukebox"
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
    [pscustomobject]@{
        installed      = $true
        taskName       = $TaskName
        state          = [string]$task.State
        user           = $currentUser
        launcherPath   = $launcherPath
        lastRunTime    = if ($null -ne $info) { $info.LastRunTime } else { $null }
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
$arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launcherPath`""

if (-not $PSCmdlet.ShouldProcess($TaskName, "Register current-user logon scheduled task for $launcherPath")) {
    [pscustomobject]@{
        action       = "Install"
        taskName     = $TaskName
        user         = $currentUser
        execute      = $powershellExe
        arguments    = $arguments
        workingDir   = $repoRoot
        willMutate   = $false
    } | ConvertTo-Json
    return
}

$taskAction = New-ScheduledTaskAction `
    -Execute $powershellExe `
    -Argument $arguments `
    -WorkingDirectory $repoRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$principal = New-ScheduledTaskPrincipal `
    -UserId $currentUser `
    -LogonType Interactive `
    -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -MultipleInstances IgnoreNew `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Seconds 0)

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $taskAction `
    -Trigger $trigger `
    -Principal $principal `
    -Settings $settings `
    -Description "Start DingBeat Feishu/DingTalk to Spotify Jukebox on user logon" `
    -Force | Out-Null

[pscustomobject]@{
    installed    = $true
    taskName     = $TaskName
    user         = $currentUser
    launcherPath = $launcherPath
} | ConvertTo-Json
