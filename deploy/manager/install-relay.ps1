$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'TileSim\DeploymentRelay'
New-Item -ItemType Directory -Force -Path $root | Out-Null
$python = (Get-Command python.exe).Source
$pythonw = Join-Path (Split-Path $python) 'pythonw.exe'
if (!(Test-Path -LiteralPath $pythonw)) { throw "Python windowless interpreter required" }
$target = Join-Path $root 'relay.py'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'relay.py') -Destination $target
$action = New-ScheduledTaskAction -Execute $pythonw -Argument ('-B "' + $target + '"') -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds(30) -RepetitionInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 9)
Register-ScheduledTask -TaskName 'TileSim-Main-Relay' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Relay lqf0624/tileSim main snapshots over SSH to the internal deploy manager' -Force | Out-Null
Start-ScheduledTask -TaskName 'TileSim-Main-Relay'
