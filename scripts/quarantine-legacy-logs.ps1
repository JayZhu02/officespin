[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = "Medium")]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
Import-Module (Join-Path $PSScriptRoot "lib\Runtime.psm1") -Force

$paths = Get-JukeboxRuntimePaths
$patterns = @(
    "runtime.out.log",
    "runtime.err.log",
    "runtime.*.previous.log",
    "runtime.*.failed-start.log"
)
$files = @($patterns | ForEach-Object {
    Get-ChildItem -LiteralPath $paths.RepoRoot -Filter $_ -File -ErrorAction SilentlyContinue
} | Sort-Object FullName -Unique)

if ($WhatIfPreference) {
    [pscustomobject]@{
        action       = "quarantine-legacy-logs"
        fileCount    = $files.Count
        destination  = $paths.QuarantineRoot
        deletesFiles = $false
        willMutate   = $false
    } | ConvertTo-Json
    return
}
if ($files.Count -eq 0) {
    [pscustomobject]@{ moved = 0; destination = $paths.QuarantineRoot } | ConvertTo-Json
    return
}
if (-not $PSCmdlet.ShouldProcess($paths.QuarantineRoot, "move $($files.Count) legacy logs without deleting them and apply a private ACL")) {
    return
}

Initialize-RuntimeDirectories | Out-Null
$quarantine = Assert-RuntimePath -Path $paths.QuarantineRoot

# Restrict inherited access to the current user, SYSTEM, and local administrators.
$acl = New-Object System.Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
$inheritance = [System.Security.AccessControl.InheritanceFlags]"ContainerInherit, ObjectInherit"
$propagation = [System.Security.AccessControl.PropagationFlags]::None
$full = [System.Security.AccessControl.FileSystemRights]::FullControl
$allow = [System.Security.AccessControl.AccessControlType]::Allow
$identities = @(
    [System.Security.Principal.WindowsIdentity]::GetCurrent().User,
    (New-Object System.Security.Principal.SecurityIdentifier("S-1-5-18")),
    (New-Object System.Security.Principal.SecurityIdentifier("S-1-5-32-544"))
)
foreach ($identity in $identities) {
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($identity, $full, $inheritance, $propagation, $allow)))
}
Set-Acl -LiteralPath $quarantine -AclObject $acl -ErrorAction Stop

function Set-PrivateFileAcl {
    param([Parameter(Mandatory = $true)][string]$Path)

    $fileAcl = New-Object System.Security.AccessControl.FileSecurity
    $fileAcl.SetAccessRuleProtection($true, $false)
    foreach ($identity in $identities) {
        $fileAcl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule(
            $identity,
            $full,
            [System.Security.AccessControl.InheritanceFlags]::None,
            [System.Security.AccessControl.PropagationFlags]::None,
            $allow
        )))
    }
    Set-Acl -LiteralPath $Path -AclObject $fileAcl -ErrorAction Stop
    $verified = Get-Acl -LiteralPath $Path -ErrorAction Stop
    if (-not $verified.AreAccessRulesProtected) {
        throw "Quarantined log ACL still inherits permissions: $Path"
    }
}

$moved = 0
foreach ($file in $files) {
    $source = Get-NormalizedPath $file.FullName
    $expectedParent = Get-NormalizedPath $paths.RepoRoot
    if (-not [string]::Equals((Split-Path -Parent $source), $expectedParent, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Legacy log source is not a direct child of the repository root."
    }
    $destinationName = "{0}.{1}" -f (Get-Date -Format "yyyyMMdd-HHmmssfff"), $file.Name
    $destination = Assert-RuntimePath -Path (Join-Path $quarantine $destinationName)
    Move-Item -LiteralPath $source -Destination $destination -ErrorAction Stop
    Set-PrivateFileAcl -Path $destination
    $moved++
}
[pscustomobject]@{ moved = $moved; destination = $quarantine; deleted = 0 } | ConvertTo-Json
