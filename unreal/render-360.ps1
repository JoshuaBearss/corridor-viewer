<#
Render the saved views of a Corridor Viewer project as 360° images with Unreal Engine.
  1. In the viewer: save views, then Views > Export for Unreal.
  2. .\render-360.ps1 -Scene "...\My project unreal.zip"
  3. In the viewer: Views > Add 360° images, and pick all files in the 360 folder (images and views-360.json).
Needs Unreal Engine 5.6 or later, Python 3 with numpy and Pillow, and about 8 GB of free memory.
#>
param(
  [string]$Scene,
  [string]$Work = "$env:USERPROFILE\Documents\CorridorViewerUnreal",
  [string]$Unreal,
  [string]$Only,              # view numbers, e.g. "1,3"
  [int]$Face = 2048,          # pixels per cube face
  [int]$Width = 6144,         # width of the finished image
  [double]$Exposure = -0.8,      # brighter (+) or darker (-), in stops
  [double]$MinFreeGB = 2
)
. "$PSScriptRoot\common.ps1"
$engine = Find-Unreal $Unreal
Initialize-Work $Work $Scene
$env:CV_ONLY = $Only; $env:CV_FACE = $Face; $env:CV_EXPOSURE = $Exposure
Invoke-UnrealScript $engine $Work 'import_scene.py' $MinFreeGB
Invoke-UnrealScript $engine $Work 'render_360.py' $MinFreeGB
python -I "$PSScriptRoot\stitch_360.py" "$Work\scene\views.json" "$Work\render\faces" "$Work\360" $Width
if ($LASTEXITCODE) { throw 'Joining the images failed. Install the Python packages numpy and Pillow.' }
Write-Host "Done: $Work\360"
