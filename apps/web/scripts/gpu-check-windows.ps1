<#
Measures the 3D view and the Doctor's "3D view in this browser" row in a REAL Windows Chrome (so a real graphics card is used), from a
Windows PowerShell, with nothing installed and nothing sent anywhere: it starts a headless Chrome with a throw-away profile, drives it over the
DevTools protocol (localhost only), clicks `Check 3D in this browser` on the Doctor page, opens a target page, orbits the camera with the
keyboard for a few seconds, takes a screenshot and prints one JSON object (renderer, the row's words, frames drawn, seconds).

The interface is served by the fake API or by `ligandry serve` on this computer; from WSL2 its localhost is reachable from Windows. Usage, from WSL:

  node fake-api/server.mjs --port 8441 --static ../../ligandry/web &        # in apps/web
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w scripts/gpu-check-windows.ps1)" -Discrete

  -Base      where the interface is served (default http://127.0.0.1:8441; a real server needs its own session, so use the fake API for this check)
  -Route     the page whose viewer is exercised (default /targets/tgt-tr, the example protein of 14,938 atoms)
  -Discrete  ask Chrome for the high-performance (discrete) graphics card; without it a laptop's integrated card is what Chrome picks
  -Chrome    the browser (default: Google Chrome; Edge's msedge.exe works the same)
  -Headed    show the browser window (a real desktop session, with the window composited and presented); without it the browser runs headless. A window
             opens on this desktop for the few seconds the check takes, then is closed
  -Screenshot where the screenshot goes (default: the Windows temp folder)
Recorded numbers: docs/design/viewer/VIEWER_NOTES.md, "Measured on real hardware".
#>
param(
  [string]$Base = 'http://127.0.0.1:8441',
  [string]$Route = '/targets/tgt-tr',
  [switch]$Discrete,
  [switch]$Headed,
  [string]$Chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe',
  [string]$Screenshot = (Join-Path $env:TEMP 'ligandry-gpu-check.png')
)
$ErrorActionPreference = 'Stop'
$chrome = $Chrome
$prof = Join-Path $env:TEMP ('ligandry-gpu-' + [guid]::NewGuid().ToString('N'))
$port = 9344
$chromeArgs = @("--remote-debugging-port=$port", "--user-data-dir=$prof", '--no-first-run', '--no-default-browser-check', '--window-size=1440,900', '--ignore-gpu-blocklist')
if (-not $Headed) { $chromeArgs = @('--headless=new') + $chromeArgs }
if ($Discrete) { $chromeArgs += '--force-high-performance-gpu' }
$p = Start-Process -FilePath $chrome -ArgumentList ($chromeArgs + 'about:blank') -PassThru
$out = [ordered]@{}
try {
  $targets = $null
  for ($i = 0; $i -lt 60 -and -not $targets; $i++) { try { $targets = Invoke-RestMethod "http://127.0.0.1:$port/json" -TimeoutSec 2 } catch { Start-Sleep -Milliseconds 250 } }
  $page = $targets | Where-Object { $_.type -eq 'page' } | Select-Object -First 1
  $ws = New-Object System.Net.WebSockets.ClientWebSocket
  $ws.ConnectAsync([Uri]$page.webSocketDebuggerUrl, [Threading.CancellationToken]::None).GetAwaiter().GetResult()
  $script:next = 0
  $buf = New-Object byte[] 1048576
  function Cdp([string]$method, $params = @{}) {
    $script:next++
    $id = $script:next
    $json = (@{ id = $id; method = $method; params = $params } | ConvertTo-Json -Depth 10 -Compress)
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    $ws.SendAsync([ArraySegment[byte]]$bytes, 'Text', $true, [Threading.CancellationToken]::None).GetAwaiter().GetResult()
    while ($true) {
      $ms = New-Object IO.MemoryStream
      do {
        $r = $ws.ReceiveAsync([ArraySegment[byte]]$buf, [Threading.CancellationToken]::None).GetAwaiter().GetResult()
        $ms.Write($buf, 0, $r.Count)
      } until ($r.EndOfMessage)
      $msg = [Text.Encoding]::UTF8.GetString($ms.ToArray()) | ConvertFrom-Json
      if ($msg.id -eq $id) { return $msg }
    }
  }
  function Eval([string]$expr) {
    $m = Cdp 'Runtime.evaluate' @{ expression = $expr; awaitPromise = $true; returnByValue = $true }
    if ($m.error) { throw ($m.error | ConvertTo-Json -Compress) }
    if ($m.result.exceptionDetails) { return 'EXC ' + $m.result.exceptionDetails.text + ' ' + $m.result.exceptionDetails.exception.description }
    return $m.result.result.value
  }
  function Go([string]$url, [int]$wait = 1500) {
    [void](Cdp 'Page.navigate' @{ url = $url })
    Start-Sleep -Milliseconds 700
    for ($i = 0; $i -lt 80; $i++) { if ((Eval 'document.readyState') -eq 'complete') { break }; Start-Sleep -Milliseconds 250 }
    Start-Sleep -Milliseconds $wait
  }
  $token = -join ((1..32) | ForEach-Object { '{0:x}' -f (Get-Random -Maximum 16) })
  $base = $Base
  [void](Cdp 'Page.enable')
  $out.userAgent = Eval 'navigator.userAgent'
  Go "$base/?state=screens#t=$token" 2500
  $out.renderer = Eval "(() => { const c = document.createElement('canvas'); const gl = c.getContext('webgl2'); if (!gl) return 'no webgl2'; const e = gl.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); })()"
  Go "$base/doctor?state=screens" 2500
  $out.doctorClick = Eval "(() => { const b = [...document.querySelectorAll('button')].find((x) => /Check 3D in this browser/i.test(x.textContent || '')); if (!b) return 'no button'; b.click(); return 'clicked'; })()"
  $t = ''
  for ($i = 0; $i -lt 50; $i++) {
    Start-Sleep -Milliseconds 500
    $t = Eval "(() => { const el = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && /per frame|WebGL 2 is not available|could not run/i.test(e.textContent || '')); return el ? el.textContent : ''; })()"
    if ($t) { break }
  }
  $out.doctorRow = $t
  Go "$base$($Route)?state=screens" 1500
  $g = ''
  for ($i = 0; $i -lt 80; $i++) { $g = Eval "document.querySelector('[data-viewer-stage]')?.getAttribute('data-gl') ?? ''"; if ($g -eq 'ready') { break }; Start-Sleep -Milliseconds 500 }
  $out.glState = $g
  Start-Sleep -Milliseconds 1500
  $out.softwareNotice = Eval "!!document.querySelector('[data-viewer-software]')"
  $out.frameBefore = Eval "Number(document.querySelector('[data-viewer-stage]')?.getAttribute('data-frame') ?? 0)"
  [void](Eval "document.querySelector('[data-viewer-stage]')?.focus(); 1")
  $t0 = Get-Date
  for ($k = 0; $k -lt 80; $k++) {
    [void](Cdp 'Input.dispatchKeyEvent' @{ type = 'keyDown'; key = 'ArrowRight'; code = 'ArrowRight'; windowsVirtualKeyCode = 39 })
    [void](Cdp 'Input.dispatchKeyEvent' @{ type = 'keyUp'; key = 'ArrowRight'; code = 'ArrowRight'; windowsVirtualKeyCode = 39 })
    Start-Sleep -Milliseconds 30
  }
  $secs = ((Get-Date) - $t0).TotalSeconds
  Start-Sleep -Milliseconds 800
  $out.frameAfter = Eval "Number(document.querySelector('[data-viewer-stage]')?.getAttribute('data-frame') ?? 0)"
  $out.seconds = [math]::Round($secs, 2)
  $shot = Cdp 'Page.captureScreenshot' @{ format = 'png' }
  [IO.File]::WriteAllBytes($Screenshot, [Convert]::FromBase64String($shot.result.data))
  $out.screenshot = $Screenshot
}
catch { $out.error = $_.Exception.Message + ' @ ' + $_.InvocationInfo.ScriptLineNumber }
finally {
  try { Stop-Process -Id $p.Id -Force } catch {}
  Start-Sleep -Milliseconds 800
  try { Remove-Item $prof -Recurse -Force -ErrorAction SilentlyContinue } catch {}
}
$out | ConvertTo-Json
