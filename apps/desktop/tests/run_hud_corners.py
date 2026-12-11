"""Headless Chromium component check. IPC is synthetic; not a native Windows test.
Requires node/esbuild (desktop deps), chromium and Python websockets.
All browser/profile/build files are isolated under TMPDIR.
"""
import asyncio
import functools
import http.server
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import urllib.request
import websockets

ROOT = Path(__file__).resolve().parents[1]

async def check(url, port):
    targets = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list'))
    async with websockets.connect(next(t['webSocketDebuggerUrl'] for t in targets if t['type'] == 'page')) as ws:
        seq = 0
        async def cdp(method, **params):
            nonlocal seq
            seq += 1
            await ws.send(json.dumps({'id': seq, 'method': method, 'params': params}))
            while True:
                msg = json.loads(await ws.recv())
                if msg.get('id') == seq:
                    if 'error' in msg:
                        raise RuntimeError(msg['error'])
                    return msg.get('result', {})
        async def js(expression):
            result = await cdp('Runtime.evaluate', expression=expression, returnByValue=True, awaitPromise=True)
            if 'exceptionDetails' in result:
                raise RuntimeError(result['exceptionDetails'])
            return result['result'].get('value')
        await cdp('Emulation.setDeviceMetricsOverride', width=800, height=600, deviceScaleFactor=1, mobile=False)
        await cdp('Page.navigate', url=url)
        for _ in range(100):
            if await js('document.querySelectorAll(".resize-grip").length === 4'):
                break
            await asyncio.sleep(.05)
        else:
            raise AssertionError('fixture did not mount')
        for corner in ['nw', 'ne', 'sw', 'se']:
            await js('hudFixture.bounds = {x:100,y:50,width:800,height:600}; hudFixture.writes = []')
            rect = await js(f'(() => {{const e=document.querySelector(".resize-grip-{corner}"),r=e.getBoundingClientRect();return {{x:r.x+r.width/2,y:r.y+r.height/2,cursor:getComputedStyle(e).cursor}}}})()')
            x, y = rect['x'], rect['y']
            assert rect['cursor'] == ('nwse-resize' if corner in ['nw', 'se'] else 'nesw-resize')
            print(corner, rect)
            assert (x < 22 if 'w' in corner else x > 778), (corner, rect)
            assert (y < 22 if 'n' in corner else y > 578)
            await cdp('Input.dispatchMouseEvent', type='mouseMoved', x=x, y=y)
            await cdp('Input.dispatchMouseEvent', type='mousePressed', x=x, y=y, button='left', clickCount=1)
            dx = 40 if 'w' in corner else -40
            dy = 40 if 'n' in corner else -40
            await cdp('Input.dispatchMouseEvent', type='mouseMoved', x=x+dx, y=y+dy, buttons=1)
            await cdp('Input.dispatchMouseEvent', type='mouseReleased', x=x+dx, y=y+dy, button='left', clickCount=1)
            actual = await js('hudFixture.bounds')
            expected = {'x': 140 if 'w' in corner else 100, 'y': 90 if 'n' in corner else 50, 'width': 760, 'height': 560}
            assert actual == expected, (corner, actual, expected)
            print(f'PASS {corner}: real pointer drag, position, cursor, anchored bounds')
        await js('document.querySelector(".app-chrome").classList.add("chrome-hidden")')
        assert await js('[...document.querySelectorAll(".resize-grip")].every(e => getComputedStyle(e).pointerEvents === "none")')
        assert await js('getComputedStyle(document.querySelector(".widget-handle")).opacity > 0')
        print('PASS hidden chrome: corners do not intercept input; handle remains visible')
        # Contrast of the default glyph vs its own composited plate on either desktop.
        # Samples the actual computed CSS colors through Canvas, including element opacity.
        for ghost in [False, True]:
            await js(f'document.querySelector(".widget-handle").classList.toggle("ghost", {str(ghost).lower()})')
            await js('new Promise(resolve => setTimeout(resolve, 250))')
            contrasts = await js('''(() => {
              const s=getComputedStyle(document.querySelector('.widget-handle'));
              const c=document.createElement('canvas'); c.width=c.height=1;
              const ctx=c.getContext('2d');
              const rgba=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].map(v=>v/255)};
              const bg=rgba(s.backgroundColor),fg=rgba(s.color),o=Number(s.opacity);
              const lum=v=>v.slice(0,3).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
              return [0,1].map(desktop=>{
                const plate=bg.slice(0,3).map(x=>x*bg[3]*o+desktop*(1-bg[3]*o));
                const glyph=fg.slice(0,3).map((x,i)=>o*(x*fg[3]+bg[i]*bg[3]*(1-fg[3]))+desktop*(1-o*(fg[3]+bg[3]*(1-fg[3]))));
                return (Math.max(lum(plate),lum(glyph))+.05)/(Math.min(lum(plate),lum(glyph))+.05);
              });
            })()''')
            assert min(contrasts) >= 3, ('handle contrast', ghost, contrasts)
            print(f'PASS handle ghost={ghost}: contrast on black/white = {contrasts}')

class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

with tempfile.TemporaryDirectory(prefix='singevery-hud-', dir=os.environ['TMPDIR']) as tmp:
    tmp = Path(tmp)
    subprocess.run([str(ROOT/'node_modules/.bin/esbuild'), str(ROOT/'tests/fixtures/hudCorners.tsx'), '--bundle', '--jsx=automatic', f'--outfile={tmp}/hud.js'], check=True)
    (tmp/'index.html').write_text('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="hud.css"><div id="root"></div><script src="hud.js"></script>')
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(QuietHandler, directory=str(tmp)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    browser = subprocess.Popen(['chromium', '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', f'--user-data-dir={tmp}/profile', 'about:blank'], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    try:
        assert browser.stderr is not None
        for line in browser.stderr:
            if 'DevTools listening on ' in line:
                port = int(line.split('127.0.0.1:')[1].split('/')[0])
                break
        else:
            raise RuntimeError('Chromium did not start')
        asyncio.run(check(f'http://127.0.0.1:{server.server_port}/index.html', port))
    finally:
        browser.terminate()
        browser.wait(timeout=15)
        server.shutdown()
