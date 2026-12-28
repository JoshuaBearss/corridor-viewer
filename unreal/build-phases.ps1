<#
Build the construction phases as an Unreal level (/Game/CorridorPhases).
  1. In the viewer: Phasing tab > Show phases, then Export phases for Unreal.
  2. .\build-phases.ps1 -Scene "...\My project phases unreal.zip"
  3. Open the project (-Work folder) in Unreal, then the CorridorPhases level. Each phase is an Outliner folder.
     Switch phases in the Python console:  import corridor_phases as cp; cp.show_phase(2)
Needs Unreal Engine 5.6 or later and about 8 GB of free memory. With Blender 4.2 or later installed, the detailed
equipment, devices, crews and traffic are built first (unreal\blender\make_library.py, once); without it the simple
models from the viewer are used.
#>
param(
  [string]$Scene,
  [string]$Work = "$env:USERPROFILE\Documents\CorridorViewerUnreal",
  [string]$Unreal,
  [int]$Phase = 1,            # the phase shown when the level opens
  [string]$Blender,           # blender.exe, if it isn't found by itself
  [switch]$Simple,            # skip the detailed models
  [switch]$Snapshots,         # then save a wide and a close image of each phase in -Work\render\phases
  [double]$MinFreeGB = 2
)
. "$PSScriptRoot\common.ps1"
$engine = Find-Unreal $Unreal
Initialize-Work $Work $Scene
if (-not (Test-Path "$Work\scene\phasing.json")) { throw 'No phases in this file. Use the .zip from Phasing > Export phases for Unreal.' }
$env:CV_PHASE = $Phase
$env:CV_REALISTIC = ''
if (-not $Simple) {
  if (-not $Blender) { $Blender = Get-ChildItem "$env:ProgramFiles\Blender Foundation\*\blender.exe" -ErrorAction SilentlyContinue | Sort-Object { [version]($_.VersionInfo.ProductVersion -replace '[^\d.].*$', '') } -Descending | Select-Object -First 1 -ExpandProperty FullName }
  $lib = "$Work\library\realistic.glb"; $src = "$PSScriptRoot\blender\make_library.py"
  if ($Blender -and (Test-Path $Blender)) {
    if (-not (Test-Path $lib) -or (Get-Item $lib).LastWriteTime -lt (Get-Item $src).LastWriteTime) {
      Write-Host "Building the detailed models with $Blender"
      & $Blender -b --factory-startup -P $src -- $lib | Select-String '^\[library\] wrote' | ForEach-Object { Write-Host "  $_" }
      if (-not (Test-Path $lib)) { throw 'Blender did not write the detailed models. Run again with -Simple to use the simple ones.' }
    }
  } else { Write-Host 'Blender was not found: using the simple models (pass -Blender "C:\...\blender.exe" for the detailed ones).' }
  if (Test-Path $lib) { $env:CV_REALISTIC = $lib }
}
Invoke-UnrealScript $engine $Work 'import_phases.py' $MinFreeGB
Invoke-UnrealScript $engine $Work 'build_phases.py' $MinFreeGB
if ($Snapshots) {
  New-Item -ItemType Directory -Force -Path "$Work\render\phases" | Out-Null
  Invoke-UnrealScript $engine $Work 'snap_phases.py' $MinFreeGB
  Write-Host "Snapshots: $Work\render\phases"
}
Write-Host "Done. Open $Work\CorridorViewerUnreal.uproject and the CorridorPhases level."
