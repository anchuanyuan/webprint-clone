/**
 * 本地打印服务入口：HTTP + WebSocket。
 *
 * - HTTP：SDK 下发、REST API、预览页、打印机选择页与演示页。
 * - WebSocket：兼容原版 LodopFuncs.js —— 连接 /CLodopfuncs.js 时直接推送 SDK 源码，
 *   浏览器 eval 后得到 window.getCLodop()。
 * - 端口只绑定 127.0.0.1；8000 被占用时自动回退到 18000。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { loadConfig, saveConfig, ROOT_DIR } from './config.js';
import { buildHtml, renderJob } from './renderer.js';
import { printRendered, getPrinters, selectPrinter } from './printer.js';

const cfg = loadConfig();
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DEMO_DIR = path.join(ROOT_DIR, 'demo');
const PREVIEW_DIR = path.join(ROOT_DIR, 'tmp', 'preview');
const SDK_PATH = path.join(ROOT_DIR, 'src', 'browser', 'CLodopFuncs.js');
const SDK = fs.readFileSync(SDK_PATH, 'utf8');
const JOBS = new Map();
const VERSION = '1.0.0';

/** 任务表只保留最近 100 条，避免长跑进程内存无限增长。 */
function remember(job) {
  JOBS.set(job.id, { job, status: 'received', createdAt: Date.now() });
  if (JOBS.size > 100) {
    const oldest = [...JOBS.keys()].slice(0, JOBS.size - 100);
    oldest.forEach((k) => JOBS.delete(k));
  }
}

// 本地服务允许任意来源页面调用（file:// 或任意端口的开发页都需要）。
function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
}

function json(res, code, obj) {
  cors(res);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function text(res, code, body, type = 'text/plain; charset=utf-8') {
  cors(res);
  res.writeHead(code, { 'Content-Type': type });
  res.end(body);
}

/** 读取请求体，上限 20MB，防止超大任务打爆内存。 */
function readBody(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function serveFile(res, file, type) {
  try {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return text(res, 404, 'Not Found');
    cors(res);
    res.writeHead(200, { 'Content-Type': type || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (e) { text(res, 500, String(e.message)); }
}

function safeJoin(base, rel) {
  const p = path.resolve(base, '.' + path.sep + rel.replace(/^\/+/, ''));
  return p.startsWith(path.resolve(base)) ? p : null;
}

/** 打印主流程：校验 → 渲染 → 打印桥，并把每一步状态写回任务表。 */
async function handlePrint(job) {
  if (!job || typeof job !== 'object' || !Array.isArray(job.items)) throw new Error('invalid job: items must be an array');
  if (job.items.length > 2000) throw new Error('too many print items');
  job.id = String(job.id || Date.now().toString(36));
  job.name = String(job.name || 'WebPrint');
  remember(job);
  const entry = JOBS.get(job.id);
  try {
    entry.status = 'rendering';
    const rendered = await renderJob(job, cfg);
    entry.status = 'printing';
    const result = await printRendered(rendered, job, cfg);
    entry.status = result.dryRun ? 'rendered' : 'printed';
    entry.result = result;
    entry.rendered = { imagePath: rendered.imagePath, pages: rendered.pages };
    return { ok: true, jobId: job.id, ...result };
  } catch (e) {
    entry.status = 'error';
    entry.error = e.message;
    throw e;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  const p = url.pathname;

  if (req.method === 'OPTIONS') return cors(res), res.writeHead(204), res.end();

  try {
    // ---- REST 路由分发 ----
    // SDK endpoints (WebSocket handshake handled separately below)
    if (/^\/(CLodopfuncs|CLodopFuncs|CLodopFunc)\.js$/i.test(p)) {
      return text(res, 200, SDK, 'application/javascript; charset=utf-8');
    }

    if (p === '/api/status') {
      return json(res, 200, {
        ok: true, version: VERSION,
        chromePath: cfg.chromePath,
        printer: cfg.printer,
        dryRun: cfg.dryRun,
        ports: [cfg.port, cfg.fallbackPort],
      });
    }
    if (p === '/api/printers') {
      return json(res, 200, { ok: true, printers: await getPrinters() });
    }
    if (p === '/api/select-printer') {
      return json(res, 200, await selectPrinter());
    }
    if (p === '/api/config' && req.method === 'GET') {
      return json(res, 200, { ok: true, config: cfg });
    }
    if (p === '/api/config' && req.method === 'POST') {
      const patch = JSON.parse(await readBody(req) || '{}');
      const next = saveConfig(patch);
      Object.assign(cfg, next);
      return json(res, 200, { ok: true, config: cfg });
    }
    if (p === '/api/print' && req.method === 'POST') {
      const job = JSON.parse(await readBody(req));
      const out = await handlePrint(job);
      return json(res, 200, out);
    }
    if (p === '/api/preview' && req.method === 'POST') {
      const job = JSON.parse(await readBody(req));
      if (!job || !Array.isArray(job.items)) return json(res, 400, { ok: false, message: 'invalid job' });
      job.id = String(job.id || Date.now().toString(36));
      remember(job);
      fs.mkdirSync(PREVIEW_DIR, { recursive: true });
      fs.writeFileSync(path.join(PREVIEW_DIR, job.id + '.html'), buildHtml(job).html, 'utf8');
      return json(res, 200, { ok: true, id: job.id });
    }
    const jobMatch = p.match(/^\/api\/jobs\/([^/]+)$/);
    if (jobMatch) {
      const e = JOBS.get(decodeURIComponent(jobMatch[1]));
      return e ? json(res, 200, { ok: true, ...e }) : json(res, 404, { ok: false, message: 'job not found' });
    }
    const previewMatch = p.match(/^\/preview\/([^/]+)\.html$/);
    if (previewMatch) {
      return serveFile(res, path.join(PREVIEW_DIR, path.basename(previewMatch[1]) + '.html'), 'text/html; charset=utf-8');
    }

    if (p === '/' || p === '/index.html') return serveFile(res, path.join(PUBLIC_DIR, 'index.html'), 'text/html; charset=utf-8');
    if (p === '/preview.html') return serveFile(res, path.join(PUBLIC_DIR, 'preview.html'), 'text/html; charset=utf-8');
    if (p === '/picker.html') return serveFile(res, path.join(PUBLIC_DIR, 'picker.html'), 'text/html; charset=utf-8');
    if (p.startsWith('/demo/')) {
      const f = safeJoin(DEMO_DIR, p.slice('/demo/'.length));
      return f ? serveFile(res, f, 'text/html; charset=utf-8') : text(res, 403, 'Forbidden');
    }

    return text(res, 404, 'Not Found');
  } catch (e) {
    console.error('[server]', e);
    return json(res, 500, { ok: false, message: e.message });
  }
});

/**
 * WebSocket：只接受 /CLodopfuncs.js。
 * 连接建立后把 SDK 源码发给浏览器，原版 LodopFuncs.js 会 eval 这段源码并得到 getCLodop。
 */
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  if (/^\/CLodopfuncs\.js/i.test(req.url || '')) {
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.send(SDK, (err) => { if (err) console.error('[ws]', err.message); });
    });
  } else socket.destroy();
});

/** 端口回退：8000 被占用时改用 18000（比如本机装了真正的 C-Lodop）。 */
function listen(port) {
  return new Promise((resolve) => {
    const s = server.listen(port, cfg.host, () => resolve(true));
    s.once('error', (e) => {
      if (e.code === 'EADDRINUSE' && port === cfg.port && cfg.fallbackPort && cfg.fallbackPort !== port) {
        console.warn(`[server] port ${port} busy, trying ${cfg.fallbackPort}`);
        resolve(listen(cfg.fallbackPort));
      } else resolve(false);
    });
  });
}

listen(Number(cfg.port)).then((ok) => {
  if (!ok) { console.error('[server] failed to bind ports'); process.exit(1); }
  console.log(`webprint-clone ${VERSION} running at http://${cfg.host}:${server.address().port}`);
  console.log(`  SDK:      http://localhost:${server.address().port}/CLodopFuncs.js`);
  console.log(`  Demo:     http://localhost:${server.address().port}/demo/index.html`);
  console.log(`  Printer:  ${cfg.printer || '(Windows default)'}`);
  console.log(`  Dry-run:  ${cfg.dryRun}`);
});
