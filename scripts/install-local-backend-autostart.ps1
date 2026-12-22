[CmdletBinding()]
param(
  [switch]$Remove
)

$ErrorActionPreference = "Stop"
$taskName = "Stock Opname Local Backend"

if ($Remove) {
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($task) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Output "Autostart task removed."
  } else {
    Write-Output "Autostart task was not installed."
  }
  exit 0
}

$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$serverScript = Join-Path $projectRoot "local-server.js"
if (-not (Test-Path -LiteralPath $serverScript)) {
  throw "local-server.js was not found in the project folder."
}
if (-not (Test-Path -LiteralPath (Join-Path $projectRoot ".env"))) {
  throw ".env was not found. Configure the local backend before installing autostart."
}

$nodeCommand = Get-Command node.exe -ErrorAction Stop
$windowsUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction `
  -Execute $nodeCommand.Source `
  -Argument ('"{0}"' -f $serverScript) `
  -WorkingDirectory $projectRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $windowsUser
$principal = New-ScheduledTaskPrincipal `
  -UserId $windowsUser `
  -LogonType Interactive `
  -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask `
  -TaskName $taskName `
  -Action $action `
  -Trigger $trigger `
  -Principal $principal `
  -Settings $settings `
  -Description "Starts the Stock Opname local backend when this Windows user signs in." `
  -Force | Out-Null

Write-Output "Autostart task installed for $windowsUser."
Write-Output "The backend starts at the next Windows sign-in and runs in the background."
Write-Output "Remove it with: powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-local-backend-autostart.ps1 -Remove"
