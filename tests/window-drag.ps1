param([int]$AppId,[int]$X,[int]$Y,[string]$Capture)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
public static class FrameProbe {
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref Point point);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, int mode);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x,int y,int w,int height,int flags);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags,int x,int y,uint data,UIntPtr extra);
}
'@
$proc = Get-Process -Id $AppId
$h = $proc.MainWindowHandle
if (!$h -or $proc.Path -ne (Resolve-Path 'release/qa-win-x64/dalbearXterm.exe').Path) { throw 'Expected isolated QA app' }
function Get-FrameOrigin {
  $pt = [Drawing.Point]::Empty
  if (![FrameProbe]::ClientToScreen($h,[ref]$pt)) { throw 'Window unavailable' }
  return $pt
}
$old = [Windows.Forms.Cursor]::Position
try {
  [void][FrameProbe]::SetWindowPos($h,[IntPtr](-1),60,60,0,0,1)
  [void][FrameProbe]::SetForegroundWindow($h)
  Start-Sleep -Milliseconds 350
  $before = Get-FrameOrigin
  $start = [Drawing.Point]::new(($before.X + $X),($before.Y + $Y))
  if ([FrameProbe]::GetAncestor([FrameProbe]::WindowFromPoint($start),2) -ne $h) { throw 'Test window obscured' }
  if ($Capture) {
    $bitmap = [Drawing.Bitmap]::new(660,100)
    $g = [Drawing.Graphics]::FromImage($bitmap)
    $g.CopyFromScreen($before,[Drawing.Point]::Empty,$bitmap.Size)
    $bitmap.Save($Capture,[Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bitmap.Dispose()
  }
  [Windows.Forms.Cursor]::Position = $start
  Start-Sleep -Milliseconds 130
  if ([FrameProbe]::GetAncestor([FrameProbe]::WindowFromPoint($start),2) -ne $h) { throw 'Test window obscured' }
  if ([Windows.Forms.Cursor]::Position -ne $start -or [Windows.Forms.Control]::MouseButtons -ne [Windows.Forms.MouseButtons]::None) {
    throw 'Pointer moved or is in use. Drag test cancelled before mouse down.'
  }
  [FrameProbe]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
  try {
    Start-Sleep -Milliseconds 200
    for ($i=1; $i -le 10; $i++) {
      [Windows.Forms.Cursor]::Position = [Drawing.Point]::new(($start.X + 8*$i),($start.Y + 4*$i))
      Start-Sleep -Milliseconds 25
    }
  } finally { [FrameProbe]::mouse_event(4,0,0,0,[UIntPtr]::Zero) }
  Start-Sleep -Milliseconds 200
  $after = Get-FrameOrigin
  $dx = $after.X - $before.X
  $dy = $after.Y - $before.Y
  Write-Output "Drag ($X,$Y) delta ($dx,$dy)"
  if ($dx -lt 60 -or $dy -lt 25) { throw 'Window did not move' }
} finally {
  [void][FrameProbe]::SetWindowPos($h,[IntPtr](-2),60,60,0,0,1)
  [Windows.Forms.Cursor]::Position = $old
}
