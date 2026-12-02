/**
 * 打印桥：选择目标打印机，并把渲染好的 PNG 交给 SilentPrint.exe 静默进纸。
 *
 * 打印机优先级：任务指定（SET_PRINTER_INDEX / PRINTA） > config.json 默认 > Windows 默认。
 * dryRun 模式不调用 GDI，只把按页切好的 PNG 写到 output/<jobId>/，便于先校验排版。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT_DIR } from './config.js';

const HELPER = path.join(ROOT_DIR, 'bin', 'SilentPrint.exe');
const SETUP = path.join(ROOT_DIR, 'setup.ps1');
const OUTPUT_DIR = path.join(ROOT_DIR, 'output');
let _printersCache = { at: 0, list: [] };
let _helperPromise = null;

/** 子进程封装：SilentPrint.exe 与 PowerShell 都走这里。 */
function run(cmd, args, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let out = '', err = '', settled = false;
    const timer = setTimeout(() => {
      if (settled) return; settled = true; child.kill('SIGKILL');
      resolve({ code: -1, out, err: err + '\nTIMEOUT' });
    }, timeoutMs);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => { if (!settled) { settled = true; clearTimeout(timer); resolve({ code: -1, out, err: e.message }); } });
    child.on('close', (c) => { if (!settled) { settled = true; clearTimeout(timer); resolve({ code: c == null ? -1 : c, out, err }); } });
  });
}

/**
 * 通过 Windows Get-Printer 枚举打印机（非网络发现协议）。
 * 重定向输出强制 UTF-8，否则中文打印机名会变成乱码；结果缓存 10 秒。
 */
export async function getPrinters(force = false) {
  if (!force && Date.now() - _printersCache.at < 10000) return _printersCache.list;
  const r = await run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; Get-Printer | ForEach-Object { $_.Name }',
  ], 15000);
  const list = r.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (list.length) _printersCache = { at: Date.now(), list };
  return list;
}

/** 首次使用时按需编译 C# 打印助手；并发调用共享同一个 Promise，避免重复编译。 */
function ensureHelper() {
  if (fs.existsSync(HELPER)) return Promise.resolve(true);
  if (_helperPromise) return _helperPromise;
  _helperPromise = run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SETUP], 60000)
    .then((r) => {
      if (!fs.existsSync(HELPER)) throw new Error('编译 SilentPrint.exe 失败: ' + r.err.slice(-400));
      return true;
    })
    .finally(() => { _helperPromise = null; });
  return _helperPromise;
}

/**
 * 弹出 Windows 原生「打印」对话框（对应原软件的 PrintDlgW）。
 * 返回 SELECTED|打印机名|份数|横向？；退出码 4 表示用户取消。
 */
export async function selectPrinter() {
  await ensureHelper();
  const r = await run(HELPER, ['--select-printer'], 180000);
  if (r.code === 4) return { ok: false, cancelled: true, message: '用户取消了打印对话框' };
  if (r.code !== 0) return { ok: false, message: (r.err || r.out || 'dialog failed').trim().slice(-300) };
  const line = r.out.split(/\r?\n/).find((l) => l.indexOf('SELECTED|') === 0);
  if (!line) return { ok: false, message: '无法读取打印对话框结果' };
  const parts = line.split('|');
  return {
    ok: true,
    printer: parts[1],
    copies: parseInt(parts[2], 10) || 1,
    landscape: parts[3] === '1',
  };
}

/** 目标打印机选择：任务 > 配置 > 系统默认（空字符串让 GDI 使用默认打印机）。 */
function resolvePrinter(job, cfg, printers) {
  const p = (job && job.printer) || {};
  if (p.name) return p.name;
  if (Number(p.index) >= 0 && printers[Number(p.index)]) return printers[Number(p.index)];
  if (cfg.printer) return cfg.printer;
  return ''; // Windows default printer
}

/**
 * 把渲染结果交给 SilentPrint.exe。
 * dryRun 时只输出分页 PNG 到 output/<jobId>/；否则由 GDI 静默送入打印机。
 */
export async function printRendered(rendered, job, cfg) {
  await ensureHelper();
  const printers = await getPrinters();
  const printer = resolvePrinter(job, cfg, printers);
  const paper = (job && job.paper) || {};
  const args = [
    '--image', rendered.imagePath,
    '--page-w', String(rendered.size.w),
    '--page-h', String(rendered.size.h),
    '--scale', String(rendered.scale),
    '--fit', String(cfg.fit || 'contain'),
    '--job-name', String(job.name || 'WebPrint-' + job.id),
    '--copies', String(Math.max(1, Number(job.printer?.copies || 1))),
    '--verbose',
  ];
  if (printer) args.push('--printer', printer);
  if (cfg.printToFile) args.push('--print-to-file', cfg.printToFile);
  if (Number(paper.orient) === 1) args.push('--landscape');
  if (!paper.width && !paper.height && paper.name && /^(A3|A4|A5|B4|B5|Letter|Legal)$/i.test(paper.name)) {
    args.push('--paper', paper.name);
  }

  if (cfg.dryRun) {
    const dir = path.join(OUTPUT_DIR, job.id);
    fs.mkdirSync(dir, { recursive: true });
    args.push('--dry-run', dir);
  }

  const r = await run(HELPER, args, Number(cfg.jobTimeoutMs || 60000));
  if (r.code !== 0) {
    throw new Error((r.err || r.out || 'printer helper failed').trim().slice(-500));
  }
  return {
    ok: true,
    printer: printer || '(default)',
    pages: rendered.pages,
    dryRun: !!cfg.dryRun,
    outputDir: cfg.dryRun ? path.join(OUTPUT_DIR, job.id) : undefined,
    message: (r.out || '').trim().split(/\r?\n/).pop() || 'printed',
  };
}
