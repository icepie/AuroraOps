<#
.SYNOPSIS
    Install AuroraOps Rust Client as a formal Windows SCM Service (LocalSystem)
    with an interactive SYSTEM desktop helper (supports elevated windows, UAC,
    and Lock/Winlogon screens) + user-session tray GUI autostart.

.PARAMETER BinaryPath
    Path to auroraops-client-rs.exe (defaults to auroraops-client-rs.exe next to this script).

.PARAMETER InstallDir
    Target installation directory (default: C:\Program Files\AuroraOps).

.PARAMETER StateDir
    Machine-wide service state directory (default: C:\ProgramData\AuroraOps\service-state).

.PARAMETER MigrateStateFrom
    Optional legacy state directory to migrate existing device registration/credentials from.

.PARAMETER Uninstall
    Stop and remove the AuroraOpsAgent Windows Service and GUI logon task.
#>
[CmdletBinding()]
param(
    [string]$BinaryPath = '',
    [string]$InstallDir = 'C:\Program Files\AuroraOps',
    [string]$StateDir = 'C:\ProgramData\AuroraOps\service-state',
    [string]$MigrateStateFrom = '',
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'

function Test-IsAdmin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p = New-Object Security.Principal.WindowsPrincipal($id)
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not (Test-IsAdmin)) {
    Write-Host 'Requesting Administrator elevation via UAC...' -ForegroundColor Yellow
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
    if ($BinaryPath) { $argList += @('-BinaryPath', "`"$BinaryPath`"") }
    if ($InstallDir) { $argList += @('-InstallDir', "`"$InstallDir`"") }
    if ($StateDir) { $argList += @('-StateDir', "`"$StateDir`"") }
    if ($MigrateStateFrom) { $argList += @('-MigrateStateFrom', "`"$MigrateStateFrom`"") }
    if ($Uninstall) { $argList += '-Uninstall' }
    Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -Verb RunAs -Wait
    exit $LASTEXITCODE
}

$TargetExe = Join-Path $InstallDir 'auroraops-client-rs.exe'

if ($Uninstall) {
    Write-Host 'Uninstalling AuroraOpsAgent Windows Service...' -ForegroundColor Cyan
    if (Test-Path $TargetExe) {
        & $TargetExe uninstall-service
    } else {
        $svc = Get-Service -Name 'AuroraOpsAgent' -ErrorAction SilentlyContinue
        if ($svc) {
            Stop-Service -Name 'AuroraOpsAgent' -Force -ErrorAction SilentlyContinue
            & sc.exe delete AuroraOpsAgent | Out-Null
        }
    }
    Unregister-ScheduledTask -TaskName 'AuroraOpsClientService' -Confirm:$false -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName 'AuroraOpsClientGui' -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host 'AuroraOpsAgent uninstalled.' -ForegroundColor Green
    exit 0
}

if (-not $BinaryPath) {
    $ScriptDir = Split-Path -Parent $PSCommandPath
    $Candidate = Join-Path $ScriptDir 'auroraops-client-rs.exe'
    if (Test-Path $Candidate) {
        $BinaryPath = $Candidate
    } elseif (Test-Path $TargetExe) {
        $BinaryPath = $TargetExe
    } else {
        throw "auroraops-client-rs.exe not found; specify -BinaryPath"
    }
}
$BinaryPath = (Resolve-Path $BinaryPath).Path

# 1. Stop legacy user-mode scheduled task & existing service cleanly
Write-Host '[1/5] Stopping legacy user-mode processes and existing service...' -ForegroundColor Cyan
Stop-ScheduledTask -TaskName 'AuroraOpsClientService' -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName 'AuroraOpsClientService' -Confirm:$false -ErrorAction SilentlyContinue
Stop-Service -Name 'AuroraOpsAgent' -Force -ErrorAction SilentlyContinue
Get-Process -Name 'auroraops-client-rs' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 600

# 2. Install binary into Program Files
Write-Host "[2/5] Installing binary to $TargetExe..." -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
if ($BinaryPath.ToLowerInvariant() -ne $TargetExe.ToLowerInvariant()) {
    Copy-Item -Path $BinaryPath -Destination $TargetExe -Force
}

# 3. Prepare machine-wide state dir & migrate existing enrollment state if needed
Write-Host "[3/5] Preparing state directory $StateDir..." -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
$TargetStateFile = Join-Path $StateDir 'machine-state.json'
if (-not (Test-Path $TargetStateFile)) {
    $Candidates = @()
    if ($MigrateStateFrom) { $Candidates += $MigrateStateFrom }
    if ($env:LOCALAPPDATA) { $Candidates += (Join-Path $env:LOCALAPPDATA 'AuroraOps\service-state') }
    foreach ($ProfileDir in (Get-ChildItem 'C:\Users' -Directory -ErrorAction SilentlyContinue)) {
        $Candidates += (Join-Path $ProfileDir.FullName 'auroraops-client\state')
        $Candidates += (Join-Path $ProfileDir.FullName 'AppData\Local\AuroraOps\service-state')
    }
    foreach ($Cand in $Candidates) {
        $CandMachine = Join-Path $Cand 'machine-state.json'
        $CandLegacy = Join-Path $Cand 'state.json'
        if ((Test-Path $CandMachine) -or (Test-Path $CandLegacy)) {
            Write-Host "  Migrating existing device state from $Cand" -ForegroundColor Green
            Copy-Item -Path (Join-Path $Cand '*') -Destination $StateDir -Recurse -Force -ErrorAction SilentlyContinue
            break
        }
    }
}

# 4. Install & start formal Windows SCM Service (LocalSystem)
Write-Host '[4/5] Registering & starting AuroraOpsAgent Windows Service (LocalSystem)...' -ForegroundColor Cyan
& $TargetExe install-service --state-dir $StateDir

# 5. Register desktop tray GUI silent autostart (both HKLM Run for standard Windows logon + Scheduled Task)
Write-Host '[5/5] Registering desktop tray GUI silent autostart...' -ForegroundColor Cyan
Set-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run' -Name 'AuroraOpsGui' -Value "`"$TargetExe`" gui --start-hidden"
$GuiAction = New-ScheduledTaskAction -Execute $TargetExe -Argument 'gui --start-hidden' -WorkingDirectory $InstallDir
$GuiTrigger = New-ScheduledTaskTrigger -AtLogOn
$GuiPrincipal = New-ScheduledTaskPrincipal -GroupId 'BUILTIN\Users' -RunLevel Limited
$GuiSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'AuroraOpsClientGui' -Action $GuiAction -Trigger $GuiTrigger -Principal $GuiPrincipal -Settings $GuiSettings -Force | Out-Null
try { Start-ScheduledTask -TaskName 'AuroraOpsClientGui' -ErrorAction SilentlyContinue } catch {}

# 6. Create Start Menu and Public Desktop shortcuts
try {
    $WshShell = New-Object -ComObject WScript.Shell
    foreach ($lnkPath in @(
        'C:\Users\Public\Desktop\AuroraOps.lnk',
        'C:\ProgramData\Microsoft\Windows\Start Menu\Programs\AuroraOps.lnk'
    )) {
        $sc = $WshShell.CreateShortcut($lnkPath)
        $sc.TargetPath = $TargetExe
        $sc.Arguments = 'gui'
        $sc.WorkingDirectory = $InstallDir
        $sc.IconLocation = "$TargetExe,0"
        $sc.Description = 'AuroraOps 运维客户端'
        $sc.Save()
    }
} catch {
    Write-Warning "Failed to create desktop/start-menu shortcuts: $_"
}

Start-Sleep -Seconds 2
$svc = Get-Service -Name 'AuroraOpsAgent'
Write-Host ""
Write-Host "AuroraOps Windows Service ready!" -ForegroundColor Green
Write-Host "  Service: $($svc.Name) ($($svc.Status)) [LocalSystem / Session 0 + Interactive SYSTEM Desktop Helper]"
Write-Host "  Binary:  $TargetExe"
Write-Host "  State:   $StateDir"
Write-Host "  Logs:    C:\ProgramData\AuroraOps\logs\windows-service.log"
