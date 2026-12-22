<#
Host a live Unreal walkthrough in the browser for a meeting (Pixel Streaming). This computer does all the rendering.
  .\stream-event.ps1 -Setup                      once: downloads Epic's web server, Node.js and npm packages after asking
  .\stream-event.ps1 -Scene "...\My unreal.zip"  start; viewers on the same network open the address it prints
  .\stream-event.ps1 -ThisComputerOnly           rehearse: nobody else can connect
  Press Enter in this window to stop. Only the programs started here are closed.
All viewers share one camera. The viewer address has the controls turned off; keep the presenter address to yourself.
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
  [double]$Exposure = 0.4,       # brighter (+) or darker (-), in stops; used when the map is built
  [switch]$Rebuild,            # build the map again from the scene already there
  [switch]$ThisComputerOnly,   # the web server listens on 127.0.0.1 only
  [double]$Minutes = 0,        # stop by itself after this long (0 = when you press Enter)
  [double]$MinFreeGB = 2
)
. "$PSScriptRoot\common.ps1"
$web = "$Work\WebServers"; $repo = "$web\ps\server"; $sws = "$repo\SignallingWebServer"
$nodeName = 'node-v22.14.0-win-x64'; $nodeDir = "$web\node\$nodeName"

if ($Setup) {
  # Epic's own start script also downloads a TURN relay and looks up the public address. Neither is needed on one network.
  $nodeSum = '55b639295920b219bb2acbcfa00f90393a2789095b7323f79475c9f34795f217'
  $commit = '3dd2ae8cf07862e4ac488eefe8d709ae15c6d60a' # branch UE5.8 (tested with Unreal 5.9; there was no 5.9 branch yet)
  Write-Host "This downloads into ${web} (about 600 MB when done):"
  Write-Host '  Epic''s Pixel Streaming web server  github.com/EpicGames  13 MB'
  Write-Host '  Node.js 22.14.0 (portable)         nodejs.org            35 MB'
  Write-Host '  about 1,000 npm packages           registry.npmjs.org'
  if ((Read-Host 'Continue? (y/n)') -ne 'y') { return }
  if (Test-Path $repo) { throw "Already there: $repo. Delete the WebServers folder first to install again." }
  New-Item -ItemType Directory -Force -Path "$web\dl", "$web\node", "$web\ps" | Out-Null
  $files = @{ 'node.zip' = "https://nodejs.org/dist/v22.14.0/$nodeName.zip"; 'ps.zip' = "https://codeload.github.com/EpicGames/PixelStreamingInfrastructure/zip/$commit" }
  foreach ($f in $files.Keys) {
    if (-not (Test-Path "$web\dl\$f")) { & curl.exe -sfL -o "$web\dl\$f" $files[$f]; if ($LASTEXITCODE) { throw "Download failed: $($files[$f])" } }
  }
  if ((Get-FileHash "$web\dl\node.zip" -Algorithm SHA256).Hash -ne $nodeSum) { throw 'Node.js did not match its published checksum. Nothing was installed.' }
  $tar = "$env:SystemRoot\System32\tar.exe"
  & $tar -xf "$web\dl\node.zip" -C "$web\node"; if ($LASTEXITCODE) { throw 'Unpacking Node.js failed.' }
  & $tar -xf "$web\dl\ps.zip" -C "$web\ps"; if ($LASTEXITCODE) { throw 'Unpacking the web server failed.' }
  Rename-Item "$web\ps\PixelStreamingInfrastructure-$commit" 'server'
  $env:PATH = "$nodeDir;$env:PATH"; $env:npm_config_cache = "$web\npm-cache"; $env:npm_config_update_notifier = 'false'; $env:WEBPACK_OUTPUT_PATH = "$sws\www"
  $steps = @(
    @('', 'ci --ignore-scripts --prefer-offline --no-audit --no-fund --include-workspace-root -w Common -w Signalling -w SignallingWebServer -w Frontend/library -w Frontend/ui-library -w Frontend/implementations/typescript'),
    @('Common', 'run build:cjs'), @('Common', 'run build:esm'), @('Signalling', 'run build:cjs'), @('SignallingWebServer', 'run build'),
    @('Frontend\library', 'run build:esm'), @('Frontend\ui-library', 'run build:esm'), @('Frontend\implementations\typescript', 'run build:dev'))
  foreach ($s in $steps) {
    Write-Host "npm $($s[1].Split(' ')[0..1] -join ' ') $($s[0])"
    $p = Start-Process "$nodeDir\npm.cmd" $s[1] -WorkingDirectory (Join-Path $repo $s[0]) -NoNewWindow -Wait -PassThru -RedirectStandardOutput "$web\setup.log"
    if ($p.ExitCode) { throw "npm $($s[1]) failed. See $web\setup.log" }
  }
  Write-Host 'Done.'
  return
}

if (-not (Test-Path "$sws\dist\index.js")) { throw 'The web server is not installed. Run: .\stream-event.ps1 -Setup' }
$engine = Find-Unreal $Unreal
foreach ($q in $Port, $StreamerPort) { if (Get-NetTCPConnection -State Listen -LocalPort $q -ErrorAction Ignore) { throw "Port $q is in use by another program. Choose another with -Port or -StreamerPort." } }
Initialize-Work $Work $Scene
if ($Scene -or $Rebuild -or -not (Test-Path "$Work\Content\Corridor.umap")) {
  $env:CV_EXPOSURE = $Exposure
  Invoke-UnrealScript $engine $Work 'import_scene.py' $MinFreeGB
  Invoke-UnrealScript $engine $Work 'build_map.py' $MinFreeGB
}
$free = Get-FreeGB
if ($free -lt $MinFreeGB + 3) { throw ("Only {0:n1} GB of memory is free. Close other programs and try again." -f $free) }
$gpu = (Get-CimInstance Win32_VideoController).Name -join ', '
if ($Codec -eq 'Auto') {
  if ($gpu -match 'NVIDIA|AMD|Radeon') { $Codec = 'H264' } else { $Codec = 'VP8' }
}
if ($Codec -like 'VP*') { Write-Host "Graphics: $gpu. Video is encoded by the processor, so keep to a few viewers." }

# A new access code each time; without it the server refuses the video connection.
$b = New-Object byte[] 12; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); $code = ($b | ForEach-Object { $_.ToString('x2') }) -join ''
New-Item -ItemType Directory -Force -Path "$Work\render" | Out-Null
$codeFile = "$Work\render\stream-code.txt"; [IO.File]::WriteAllText($codeFile, $code)
function Get-Link([string]$h, [switch]$Watch) {
  $l = "http://${h}:$Port/?AutoConnect=true&AutoPlayVideo=true&StartVideoMuted=true&HoveringMouse=true&ss=" + [uri]::EscapeDataString("ws://${h}:$Port/?token=$code")
  if ($Watch) { $l += '&KeyboardInput=false&MouseInput=false&TouchInput=false&GamepadInput=false' }
  $l
}

$server = $null; $app = $null
try {
  $n = "dist/index.js --serve --http_root `"$sws\www`" --player_port $Port --streamer_port $StreamerPort --streamer_host 127.0.0.1 --sfu_host 127.0.0.1 --player_token_file `"$codeFile`" --console_messages basic"
  if ($ThisComputerOnly) { $n = "-r `"$PSScriptRoot\local-only.cjs`" $n" }
  $server = Start-Process "$nodeDir\node.exe" $n -PassThru -WindowStyle Hidden -WorkingDirectory $sws -RedirectStandardOutput "$Work\render\stream-server.log" -RedirectStandardError "$Work\render\stream-server-errors.log"
  $a = "`"$Work\CorridorViewerUnreal.uproject`" /Game/Corridor -game -RenderOffscreen -ForceRes -ResX=$Width -ResY=$Height -AudioMixer -unattended -ExecCmds=`"t.MaxFPS $Fps`" -PixelStreamingConnectionURL=ws://127.0.0.1:$StreamerPort -PixelStreamingEncoderCodec=$Codec -PixelStreamingWebRTCFps=$Fps -PixelStreamingWebRTCNegotiateCodecs=false -abslog=`"$Work\render\stream.log`""
  $app = Start-Process "$engine\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" $a -PassThru -WindowStyle Hidden
  Write-Host "`nPresenter (this computer, has the controls):`n  $(Get-Link 'localhost')"
  if (-not $ThisComputerOnly) {
    Write-Host "`nViewers on the same network (watch only):"
    Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notmatch '^(127|169\.254)\.' -and $_.InterfaceAlias -notmatch 'vEthernet' } | ForEach-Object { Write-Host "  $(Get-Link $_.IPAddress -Watch)" }
    Write-Host 'Windows may ask about network access for Node.js and Unreal. Allow private networks only.'
  }
  Write-Host "`nThe picture appears in about 10 seconds. Move: W A S D, up/down: E Q, look: mouse or left/right arrows."
  $keys = -not [Console]::IsInputRedirected
  if ($keys) { Write-Host 'Press Enter to stop.' }
  $end = if ($Minutes -gt 0) { (Get-Date).AddMinutes($Minutes) } else { [datetime]::MaxValue }
  while ((Get-Date) -lt $end) {
    if ($keys -and [Console]::KeyAvailable -and [Console]::ReadKey($true).Key -eq 'Enter') { break }
    if ($server.HasExited) { throw "The web server stopped. See $Work\render\stream-server-errors.log" }
    if ($app.HasExited) { throw "Unreal stopped. See $Work\render\stream.log" }
    $free = Get-FreeGB
    if ($free -lt $MinFreeGB) { throw ("Stopped: free memory fell to {0:n1} GB." -f $free) }
    Start-Sleep -Milliseconds 700
  }
} finally {
  foreach ($p in $app, $server) { if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -Force -Confirm:$false } }
  Remove-Item $codeFile -ErrorAction SilentlyContinue
  Write-Host 'Stopped.'
}
