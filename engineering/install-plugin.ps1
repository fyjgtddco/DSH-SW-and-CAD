# Desktop installer. Keep one registration path for all engineering plugins.
$ErrorActionPreference = 'Stop'
$installer = Join-Path (Split-Path -Parent $PSScriptRoot) 'install.ps1'
if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) {
    $installer = Join-Path ([Environment]::GetFolderPath('Desktop')) 'DSH-SW-and-CAD-main\install.ps1'
}
if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) { throw 'Run install.ps1 from the desktop source tree.' }
& $installer -Profile desktop
