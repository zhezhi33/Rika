'use strict'

const path = require('node:path')
const { execFile } = require('node:child_process')

// Electron 33's built-in color-input eyedropper cannot be used reliably
// outside its window on Windows. Use a temporary native crosshair instead.
// No desktop screenshot, no keyboard hook, and no disk/clipboard writes:
// only the pixel explicitly clicked by the user is read via GetPixel.
const windowsPicker = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies 'System.Windows.Forms.dll','System.Drawing.dll' -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class RikaColorPick {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hwnd);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
  [DllImport("gdi32.dll")] static extern uint GetPixel(IntPtr dc, int x, int y);
  [DllImport("dwmapi.dll")] static extern int DwmFlush();

  public static string Pick() {
    try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); }
    catch (EntryPointNotFoundException) { SetProcessDPIAware(); }

    var context = new ApplicationContext();
    var overlays = new List<Form>();
    var timer = new Timer { Interval = 18000 };
    var finished = false;
    string answer = "cancelled";
    Action<Point?> finish = target => {
      if (finished) return;
      finished = true;
      timer.Stop();
      foreach (var f in overlays) f.Hide();
      if (target.HasValue) {
        DwmFlush(); // Wait for the overlay to leave the composed desktop.
        IntPtr dc = GetDC(IntPtr.Zero);
        if (dc != IntPtr.Zero) {
          try {
            uint color = GetPixel(dc, target.Value.X, target.Value.Y);
            if (color != 0xffffffff) answer = string.Format("#{0:x2}{1:x2}{2:x2}", color & 255, (color >> 8) & 255, (color >> 16) & 255);
            else answer = "unavailable";
          }
          finally { ReleaseDC(IntPtr.Zero, dc); }
        } else answer = "unavailable";
      }
      context.ExitThread();
    };

    try {
      foreach (var screen in Screen.AllScreens) {
        var form = new Form {
          StartPosition = FormStartPosition.Manual, FormBorderStyle = FormBorderStyle.None,
          ShowInTaskbar = false, TopMost = true, Bounds = screen.Bounds, KeyPreview = true,
          BackColor = Color.Black, Opacity = .012, Cursor = Cursors.Cross
        };
        form.MouseUp += (sender, e) => {
          if (e.Button == MouseButtons.Left) finish(form.PointToScreen(e.Location));
          else if (e.Button == MouseButtons.Right) finish(null);
        };
        form.KeyDown += (sender, e) => { if (e.KeyCode == Keys.Escape) { e.Handled = true; finish(null); } };
        overlays.Add(form);
      }
      foreach (var form in overlays) form.Show();
      foreach (var form in overlays) if (form.Bounds.Contains(Cursor.Position)) form.Activate();
      timer.Tick += (sender, e) => finish(null);
      timer.Start();
      if (!finished) Application.Run(context);
      return answer;
    }
    finally {
      timer.Dispose();
      foreach (var f in overlays) f.Dispose();
      context.Dispose();
    }
  }
}
'@
[RikaColorPick]::Pick()
`

let busy = false
function pickWindowsColor() {
  if (process.platform !== 'win32') return Promise.resolve({ok:false, reason:'unsupported'})
  if (busy) return Promise.resolve({ok:false, reason:'busy'})
  busy = true
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
  const encoded = Buffer.from(windowsPicker,'utf16le').toString('base64')
  return new Promise(resolve=>{
    execFile(powershell,['-NoLogo','-NoProfile','-NonInteractive','-STA','-EncodedCommand',encoded],
      {windowsHide:true,timeout:25000,maxBuffer:16*1024}, (error,out)=>{
        busy = false
        const value = String(out||'').trim()
        if (!error && /^#[0-9a-f]{6}$/i.test(value)) resolve({ok:true,hex:value.toLowerCase()})
        else resolve({ok:false,reason:!error && value==='cancelled'?'cancelled':'unavailable'})
      })
  })
}
module.exports = {pickWindowsColor}
