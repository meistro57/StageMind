// Offline, real-browser projection smoke test. No provider keys or paid calls.
// Run from repository root with Playwright installed (or PLAYWRIGHT_MODULE).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const client = resolve('client');
const stage = await readFile(resolve(client, 'stage.html'), 'utf8');
const styles = stage.match(/<style>([\s\S]*?)<\/style>/)[1];
const manifest = await readFile('examples/web-stage/living-lab-parity/production.json', 'utf8');
const launcher = process.env.PLAYWRIGHT_MODULE || 'playwright';
const { chromium } = await import(launcher.startsWith('/') ? pathToFileURL(launcher).href : launcher);
const html = `<!doctype html><html><head><link rel="stylesheet" href="/living-worlds.css"><style>${styles}</style></head><body><div id="web-stage" hidden></div><script type="module">
import {createWebStageRenderer} from '/web-stage.js';
import {getLivingLabTelemetry} from '/living-lab.js';
const doc = (await (await fetch('/manifest.json')).json()).webStage;
const renderer = createWebStageRenderer(document.querySelector('#web-stage'));
window.renderer = renderer;
window.telemetry = getLivingLabTelemetry;
window.scene = (i, focus = false, reducedMotion = false) => renderer.reconcile({
 active:true, activePage:doc.pages[i], document:doc, pageOrder:doc.pages,
 webRevision:i+1, seq:i+1, scope:{activationEpoch:1}, focusedBlockId:focus?doc.pages[i].blocks[0].id:null
}, {reducedMotion});
window.ready = true;
</script></body></html>`;
const server = createServer(async (req, res) => {
 const url = req.url;
 if (url === '/') { res.setHeader('Content-Type','text/html'); res.end(html); return; }
 if (url === '/manifest.json') { res.setHeader('Content-Type','application/json'); res.end(manifest); return; }
 if (!/^\/[a-z0-9-]+\.(js|css)$/.test(url)) { res.writeHead(404).end(); return; }
 try {
   const data = await readFile(resolve(client, url.slice(1)));
   res.setHeader('Content-Type', url.endsWith('.js') ? 'text/javascript' : 'text/css');
   res.end(data);
 } catch { res.writeHead(404).end(); }
});
await new Promise(resolveListen => server.listen(0,'127.0.0.1',resolveListen));
let browser;
try {
 const options = { headless:true, args:['--no-sandbox'] };
 if (process.env.CHROMIUM_EXECUTABLE_PATH) options.executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
 browser = await chromium.launch(options);
 const page = await browser.newPage({ viewport:{width:1280,height:720} });
 const errors = [];
 page.on('pageerror', error => errors.push(error.message));
 await page.goto('http://127.0.0.1:' + server.address().port);
 await page.waitForFunction(() => window.ready);
 const layers = ['lab-universe','lab-art','lab-universe','lab-atmosphere'];
 const worlds = ['stars','gravity','glyph','fractal'];
 for (let i=0; i<4; i++) {
   await page.evaluate(i=>window.scene(i), i);
   await page.waitForFunction(() => document.querySelector('.ws-block-living-lab')?.dataset.world);
   await page.waitForTimeout(2500);
   const receipt = await page.evaluate(layer => {
     const block = document.querySelector('.ws-block-living-lab');
     const frame = block.querySelector('.ws-living-frame');
     const canvases = [...frame.querySelectorAll('canvas')];
     const bounds = frame.getBoundingClientRect();
     const canvas = frame.querySelector('.'+layer);
     const pixels = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
     let visible = 0;
     const colors = new Set();
     for(let j=0; j<pixels.length; j+=4) {
       if(pixels[j+3]>12 && Math.max(pixels[j],pixels[j+1],pixels[j+2])>40) {
         visible++;
         if(colors.size<1024) colors.add((pixels[j]>>3)+','+(pixels[j+1]>>3)+','+(pixels[j+2]>>3));
       }
     }
     return {world:block.dataset.world, count:canvases.length, visible, colors:colors.size,
       stacked:canvases.every(c=>{const b=c.getBoundingClientRect();return Math.abs(b.x-bounds.x)<2 && Math.abs(b.y-bounds.y)<2 && Math.abs(b.width-bounds.width)<2 && Math.abs(b.height-bounds.height)<2;}),
       bounds:{width:bounds.width,height:bounds.height}, stageVisible:!document.querySelector('#web-stage').hidden};
   }, layers[i]);
   console.log(worlds[i], receipt);
   assert.equal(receipt.world, worlds[i]);
   assert.equal(receipt.count, 6);
   assert.equal(receipt.stacked, true);
   assert.equal(receipt.stageVisible,true);
   assert.ok(receipt.bounds.width>800 && receipt.bounds.height>400);
   assert.ok(receipt.visible>100 && receipt.colors>5, 'Expected actual visible scene pixels');
 }
 await page.evaluate(()=>window.scene(3,true));
 assert.equal(await page.locator('.ws-block-living-lab').getAttribute('data-focused'),'true');
 await page.evaluate(()=>window.renderer.setSuspended(true));
 assert.equal(await page.locator('#web-stage').isVisible(),false);
 const frames = await page.evaluate(()=>window.telemetry().frames);
 await page.waitForTimeout(250);
 assert.equal(await page.evaluate(()=>window.telemetry().frames),frames);
 await page.evaluate(()=>window.renderer.setSuspended(false));
 assert.equal(await page.locator('#web-stage').isVisible(),true);
 await page.evaluate(()=>window.scene(0,false,true));
 const staticFrames = await page.evaluate(()=>window.telemetry().frames);
 await page.waitForTimeout(250);
 assert.equal(await page.evaluate(()=>window.telemetry().frames),staticFrames);
 assert.deepEqual(errors,[]);
 console.log('PASS: four actual canvas projections, focus, suspension, and reduced motion.');
} finally {
 await browser?.close();
 await new Promise(resolveClose=>server.close(resolveClose));
}
