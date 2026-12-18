'use strict';
const path = require('path');
const express = require('express');
const { scan, closeBrowser, ScanError, AXE_VERSION } = require('./lib/scanner');
const { validateTarget, GuardError } = require('./lib/urlguard');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT) || 2;
const RATE_LIMIT = Number(process.env.RATE_LIMIT) || 20;      // scans per IP per 10 minutes
const RATE_WINDOW = 10 * 60 * 1000;

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === '1' || process.env.VERCEL) app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // The demo "legacy" portal is deliberately old-fashioned (inline handlers), so it is excluded from the CSP.
  if (!req.path.startsWith('/demo/')) {
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'");
  }
  next();
});

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0 }));

let active = 0;
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < RATE_WINDOW);
  if (list.length >= RATE_LIMIT) { hits.set(ip, list); return true; }
  list.push(now); hits.set(ip, list);
  return false;
}

app.get('/api/health', (req, res) => res.json({ ok: true, name: 'AccessLab', axe: AXE_VERSION, active, maxConcurrent: MAX_CONCURRENT }));

// Server-sent events: stage updates while the scan runs, then one "report" (or "fail") event.
app.get('/api/scan', async (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const send = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 15000);
  const ac = new AbortController();
  res.on('close', () => { clearInterval(ping); ac.abort(); });
  const finish = () => { clearInterval(ping); if (!res.writableEnded) res.end(); };

  if (rateLimited(req.ip)) { send('fail', { code: 'rate', message: 'That is a lot of scans in a short time. Wait a few minutes and try again.' }); return finish(); }
  if (active >= MAX_CONCURRENT) { send('fail', { code: 'busy', message: 'Lens is busy with other scans. Try again in a minute.' }); return finish(); }

  active += 1;
  try {
    const target = await validateTarget(req.query.url, { selfHost: req.headers.host, allowPrivate: process.env.ALLOW_PRIVATE === '1' });
    send('stage', { id: 'check', label: 'Checking the address', pct: 2 });
    const report = await scan(target, { onStage: (s) => send('stage', s), signal: ac.signal });
    send('report', report);
  } catch (err) {
    if (err instanceof GuardError || err instanceof ScanError) send('fail', { code: err.code, message: err.message });
    else { console.error('scan failed:', err); send('fail', { code: 'internal', message: 'Something went wrong while scanning that page.' }); }
  } finally {
    active -= 1;
    finish();
  }
});

app.use((req, res) => res.status(404).type('text/plain').send('Not found'));

if (!process.env.VERCEL && require.main === module) {
  const server = app.listen(PORT, HOST, () => {
    console.log(`AccessLab is running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log('  Home       /');
    console.log('  Lens       /lens/');
    console.log('  AccessGov  /accessgov/');
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { server.close(); await closeBrowser(); process.exit(0); });
}

module.exports = app;
