<#
Build the construction phases as an Unreal level (/Game/CorridorPhases).
  1. In the viewer: Phasing tab > Show phases, then Export phases for Unreal.
  2. .\build-phases.ps1 -Scene "...\My project phases unreal.zip"
  3. Open the project (-Work folder) in Unreal, then the CorridorPhases level. Each phase is an Outliner folder.
     Switch phases in the Python console:  import corridor_phases as cp; cp.show_phase(2)
Needs Unreal Engine 5.6 or later and about 8 GB of free memory.
#>
param(
  [string]$Scene,
  [string]$Work = "$env:USERPROFILE\Documents\CorridorViewerUnreal",
  [string]$Unreal,
  [int]$Phase = 1,            # the phase shown when the level opens
  [double]$MinFreeGB = 2
)
. "$PSScriptRoot\common.ps1"
$engine = Find-Unreal $Unreal
Initialize-Work $Work $Scene
if (-not (Test-Path "$Work\scene\phasing.json")) { throw 'No phases in this file. Use the .zip from Phasing > Export phases for Unreal.' }
$env:CV_PHASE = $Phase
Invoke-UnrealScript $engine $Work 'import_phases.py' $MinFreeGB
Invoke-UnrealScript $engine $Work 'build_phases.py' $MinFreeGB
Write-Host "Done. Open $Work\CorridorViewerUnreal.uproject and the CorridorPhases level."
