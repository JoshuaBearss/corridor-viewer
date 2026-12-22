# Shared helpers: find Unreal, prepare the work project, run a script in it with a memory guard.
$ErrorActionPreference = 'Stop'

function Find-Unreal([string]$Path) {
  if ($Path) { $c = @($Path) } else {
    $c = @()
    $dat = Join-Path $env:ProgramData 'Epic\UnrealEngineLauncher\LauncherInstalled.dat'
    if (Test-Path $dat) { $c += (Get-Content $dat -Raw | ConvertFrom-Json).InstallationList | Where-Object { $_.AppName -like 'UE_5*' } | Sort-Object AppName -Descending | ForEach-Object InstallLocation }
    $c += Get-ChildItem "$env:ProgramFiles\Epic Games", "$env:USERPROFILE\Epic Games" -Directory -Filter 'UE_5*' -ErrorAction SilentlyContinue | Sort-Object Name -Descending | ForEach-Object FullName
  }
  foreach ($d in $c) { if (Test-Path (Join-Path $d 'Engine\Binaries\Win64\UnrealEditor-Cmd.exe')) { return $d } }
  throw 'Unreal Engine 5 was not found. Pass its folder with -Unreal "C:\...\UE_5.x".'
}

function Initialize-Work([string]$Work, [string]$Scene) {
  New-Item -ItemType Directory -Force -Path $Work, "$Work\scene", "$Work\render\faces" | Out-Null
  Copy-Item "$PSScriptRoot\project\*" $Work -Recurse -Force
  if ($Scene) {
    if (Test-Path $Scene -PathType Container) { Copy-Item "$Scene\scene.glb", "$Scene\views.json" "$Work\scene" -Force }
    else { Expand-Archive -LiteralPath $Scene -DestinationPath "$Work\scene" -Force }
  }
  if (-not (Test-Path "$Work\scene\scene.glb")) { throw 'No scene. Pass -Scene with the .zip from Views > Export for Unreal.' }
}

function Get-FreeGB { $o = Get-CimInstance Win32_OperatingSystem; [math]::Min($o.FreePhysicalMemory, $o.FreeVirtualMemory) / 1MB }

# Runs a Python script in a second, windowless Unreal. Stops that process (only that one) when memory runs low.
function Invoke-UnrealScript([string]$Engine, [string]$Work, [string]$Script, [double]$MinFreeGB) {
  $log = "$Work\render\$([IO.Path]::GetFileNameWithoutExtension($Script)).log"
  $free = Get-FreeGB
  if ($free -lt $MinFreeGB + 3) { throw ("Only {0:n1} GB of memory is free. Close other programs (another Unreal project uses 5-8 GB) and try again." -f $free) }
  $env:CV_SCENE = "$Work\scene"; $env:CV_OUT = "$Work\render\faces"
  $py = "$Work\Scripts\$Script".Replace('\', '/')
  $spare = [math]::Max(1, [Environment]::ProcessorCount - 2) # two shader workers at most
  $ini = "-ini:Engine:[DevOptions.Shaders]:NumUnusedShaderCompilingThreads=$spare,[DevOptions.Shaders]:PercentageUnusedShaderCompilingThreads=95"
  $a = "`"$Work\CorridorViewerUnreal.uproject`" -ExecCmds=`"py $py`" -RenderOffscreen -unattended -nosplash -nosound $ini -abslog=`"$log`""
  $p = Start-Process "$Engine\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" $a -PassThru -WindowStyle Hidden
  Write-Host "Unreal is running $Script (process $($p.Id)). Log: $log"
  $low = $free
  while (-not $p.WaitForExit(1000)) {
    $free = Get-FreeGB; $low = [math]::Min($low, $free)
    if ($free -lt $MinFreeGB) {
      $use = Get-Process UnrealEditor*, ShaderCompileWorker* -ErrorAction SilentlyContinue | Group-Object ProcessName | ForEach-Object { '{0} x{1} {2:n1} GB' -f $_.Name, $_.Count, (($_.Group | Measure-Object PrivateMemorySize64 -Sum).Sum / 1GB) }
      Stop-Process -Id $p.Id -Force -Confirm:$false
      Write-Host "  memory use: $($use -join ', ')"
      throw ("Stopped: free memory fell to {0:n1} GB. Close other programs and try again." -f $free)
    }
  }
  $r = Select-String -Path $log -Pattern '\[corridor\] (.*)' | ForEach-Object { $_.Matches[0].Groups[1].Value }
  $r | ForEach-Object { Write-Host "  $_" }
  Write-Host ("  lowest free memory {0:n1} GB" -f $low)
  if (-not ($r -contains 'done')) { throw "$Script did not finish. See $log" }
}
