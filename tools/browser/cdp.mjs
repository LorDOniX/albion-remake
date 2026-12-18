// node tools/browser/cdp.mjs <url|-> <script.js> [shot.png]: runs an async script in Chrome (--remote-debugging-port=9333).
import { readFileSync, writeFileSync } from 'node:fs';
const [url, file, shot] = process.argv.slice(2);
let targets = await (await fetch('http://127.0.0.1:9333/json/list')).json();
let page = targets.find(t => t.type === 'page');
if (!page) { await fetch('http://127.0.0.1:9333/json/new?about:blank', { method: 'PUT' }); targets = await (await fetch('http://127.0.0.1:9333/json/list')).json(); page = targets.find(t => t.type === 'page'); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const pending = new Map(); const errors = [];
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Runtime.enable'); await send('Page.enable');
if (url !== '-') { await send('Page.navigate', { url }); await new Promise(r => setTimeout(r, 6000)); }
const res = await send('Runtime.evaluate', { expression: `(async () => { ${readFileSync(file, 'utf8')} })()`, awaitPromise: true, returnByValue: true });
console.log(JSON.stringify(res.result?.result?.value ?? res.result, null, 1).slice(0, 3000));
if (shot) { const s = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(shot, Buffer.from(s.result.data, 'base64')); }
console.log('errors', errors);
ws.close();
