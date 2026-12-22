<#
Host a live Unreal walkthrough in the browser for a meeting (Pixel Streaming). This computer does all the rendering.
  .\stream-event.ps1 -Setup                      once: downloads Epic's web server (and Node.js) after asking
  .\stream-event.ps1 -Scene "...\My unreal.zip"  start; viewers on the same network open the address it prints
  Press Enter in this window to stop. Only the programs started here are closed.
#>
param(
  [switch]$Setup,
  [string]$Scene,
  [string]$Work = "$env:USERPROFILE\Documents\CorridorViewerUnreal",
  [string]$Unreal,
  [int]$Port = 8080,
  [int]$StreamerPort = 8888,
  [ValidateSet('Auto', 'H264', 'VP9', 'VP8', 'AV1')][string]$Codec = 'Auto',
  [int]$Width = 1280, [int]$Height = 720, [int]$Fps = 30,
  [switch]$ThisComputerOnly,   # don't print the network addresses (doesn't block the port)
  [double]$MinFreeGB = 2
)
. "$PSScriptRoot\common.ps1"
$engine = Find-Unreal $Unreal
$web = "$Work\WebServers"

if ($Setup) {
  Write-Host 'This downloads Epic''s Pixel Streaming web server from github.com/EpicGamesExt/PixelStreamingInfrastructure;'
  Write-Host 'its own setup then downloads Node.js from nodejs.org. Everything goes in' $web
  if ((Read-Host 'Continue? (y/n)') -ne 'y') { return }
  New-Item -ItemType Directory -Force -Path $web | Out-Null
  Copy-Item "$engine\Engine\Plugins\Media\PixelStreaming2\Resources\WebServers\get_ps_servers.bat" $web -Force
  & cmd /c "`"$web\get_ps_servers.bat`""
  Write-Host 'Done. The first start takes a few minutes while the server installs its parts.'
  return
}

$start = Get-ChildItem $web -Recurse -Filter 'start.bat' -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match 'SignallingWebServer\\platform_scripts' } | Select-Object -First 1
if (-not $start) { throw 'The web server is not installed. Run: .\stream-event.ps1 -Setup' }
if ($Scene -or -not (Test-Path "$Work\Content\Corridor.umap")) {
  Initialize-Work $Work $Scene
  Invoke-UnrealScript $engine $Work 'import_scene.py' $MinFreeGB
  Invoke-UnrealScript $engine $Work 'build_map.py' $MinFreeGB
}
$gpu = (Get-CimInstance Win32_VideoController).Name -join ', '
if ($Codec -eq 'Auto') {
  if ($gpu -match 'NVIDIA|AMD|Radeon') { $Codec = 'H264' } else { $Codec = 'VP8' }
}
if ($Codec -like 'VP*') { Write-Host "Graphics: $gpu. Video is encoded by the processor, so keep to a few viewers." }

$server = $null; $app = $null
try {
  $server = Start-Process cmd "/c `"`"$($start.FullName)`" -- --player_port $Port --streamer_port $StreamerPort`"" -PassThru -WorkingDirectory $start.DirectoryName
  $a = "`"$Work\CorridorViewerUnreal.uproject`" /Game/Corridor -game -RenderOffscreen -ForceRes -ResX=$Width -ResY=$Height -AudioMixer -unattended -PixelStreamingConnectionURL=ws://127.0.0.1:$StreamerPort -PixelStreamingEncoderCodec=$Codec -PixelStreamingWebRTCFps=$Fps -PixelStreamingWebRTCNegotiateCodecs=false -abslog=`"$Work\render\stream.log`""
  $app = Start-Process "$engine\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" $a -PassThru -WindowStyle Hidden
  Write-Host "`nOn this computer:  http://localhost:$Port"
  if (-not $ThisComputerOnly) {
    Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notmatch '^(127|169\.254)\.' -and $_.InterfaceAlias -notmatch 'vEthernet' } | ForEach-Object { Write-Host "Same network:      http://$($_.IPAddress):$Port" }
    Write-Host 'Windows may ask whether Node.js may use the network. Allow private networks only.'
  }
  Write-Host "`nPress Enter to stop."
  [void][Console]::ReadLine()
} finally {
  if ($app -and -not $app.HasExited) { Stop-Process -Id $app.Id -Force -Confirm:$false }
  if ($server -and -not $server.HasExited) { & taskkill /PID $server.Id /T /F | Out-Null }
}
