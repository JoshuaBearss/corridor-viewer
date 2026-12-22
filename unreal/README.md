# Unreal Engine with Corridor Viewer

The viewer itself stays a web page (three.js). Unreal is used beside it, on your own computer, for two things.
People who open your project install nothing in either case.

**Status:** the scripts are written, but a complete Unreal render and a live stream have not been run yet (see `tasks.md`).

## 360° images (best quality, works offline)

1. In the viewer, save a view at each spot you want (Views tab), then **Views > Export for Unreal**. You get a `.zip`.
2. In PowerShell, from this folder: `.\render-360.ps1 -Scene "C:\path\My project unreal.zip"`
3. In the viewer: **Views > Add 360° images**, and pick everything in `Documents\CorridorViewerUnreal\360`
   (the images and `views-360.json`, which puts each one in the right place).
4. Save or Share as usual. The images are stored inside the `.cdproj` or the single `.html` file.

Useful options: `-Only "1,3"` (some views), `-Exposure 1` (brighter), `-Width 8192`, `-Face 1024` (quick test).

Needs Unreal Engine 5.6+ (written for 5.9), Python 3 with `numpy` and `Pillow`, and about **8 GB of free memory**.
Close other Unreal projects and games first. The script refuses to start with less than 5 GB free and stops its own
Unreal process (never another one) if free memory falls below 2 GB. It works in its own project,
`Documents\CorridorViewerUnreal`, and doesn't touch your other Unreal projects.

## Live walkthrough for an event (Pixel Streaming)

Your computer renders and sends video; viewers only need a browser and must be on the same network.

1. Once: `.\stream-event.ps1 -Setup` downloads Epic's web server from GitHub and Node.js from nodejs.org (it asks first).
2. For the event: `.\stream-event.ps1 -Scene "C:\path\My project unreal.zip"`, then share the address it prints.
   Press Enter to stop.

- Rehearse on the same computer and network as the event. Office and hotel Wi-Fi often block computers from each other.
- Use a computer with an NVIDIA or AMD graphics card if you can. Other cards (such as Intel) encode video on the
  processor, so keep to a few viewers.
- Anyone on the network with the address can watch, and there is no password. Stop it after the event, don't forward the
  port to the internet, and use `-ThisComputerOnly` to hide the network addresses while testing.
