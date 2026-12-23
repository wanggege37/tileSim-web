$ErrorActionPreference = 'Stop'
$access = Join-Path $env:LOCALAPPDATA 'TileSim\DeploymentAccess'
foreach ($file in 'accounts.txt','tilesim-manager.crt') {
    if (!(Test-Path -LiteralPath (Join-Path $access $file) -PathType Leaf)) { throw "Missing deployment access file: $file" }
}
$target = Join-Path $access 'Dashboard'
New-Item -ItemType Directory -Force -Path $target | Out-Null
$node = (Get-Command node.exe).Source
$python = (Get-Command pythonw.exe).Source
Push-Location (Join-Path $PSScriptRoot '..\..')
try {
    $core = & $node -e "const r=require('module').createRequire(require.resolve('@playwright/test'));const p=require('module').createRequire(r.resolve('playwright'));console.log(require('path').dirname(p.resolve('playwright-core')))"
    if ($LASTEXITCODE -ne 0 -or !$core) { throw 'Install the Web repository dependencies first.' }
} finally {
    Pop-Location
}
$modules = Join-Path $target 'node_modules'
New-Item -ItemType Directory -Force -Path $modules | Out-Null
Copy-Item -LiteralPath $core -Destination $modules -Recurse -Force
Copy-Item -LiteralPath $node -Destination $target -Force
foreach ($file in 'workstation.mjs','open-dashboard.pyw') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $target -Force
}
& (Join-Path $target 'node.exe') (Join-Path $target 'workstation.mjs') --check
if ($LASTEXITCODE -ne 0) { throw 'Dashboard sign-in test failed.' }
$desktop = [Environment]::GetFolderPath('Desktop')
$name = 'TileSim ' + [char]0x90e8 + [char]0x7f72 + [char]0x7ba1 + [char]0x7406 + '.lnk'
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $desktop $name))
$shortcut.TargetPath = $python
$shortcut.Arguments = '-I "' + (Join-Path $target 'open-dashboard.pyw') + '"'
$shortcut.WorkingDirectory = $target
$shortcut.IconLocation = (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe') + ',0'
$shortcut.Save()
Write-Output (Join-Path $desktop $name)
