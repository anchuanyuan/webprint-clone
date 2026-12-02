/**
 * 渲染层：把浏览器提交的打印任务（JSON）转换为可打印的高分辨率位图。
 *
 * 流程：paperSize() 计算纸张 → buildHtml() 生成绝对定位 HTML
 *       → headless Chrome 截图 → PNG（可能是一张需要分页切分的“高图”）。
 * 坐标系沿用 Lodop 习惯：元素位置/尺寸为 CSS 像素（96dpi）；
 * SET_PRINT_PAGESIZE 的宽高参数为 1/10 毫米。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT_DIR } from './config.js';

const TMP_DIR = path.join(ROOT_DIR, 'tmp');
const PREVIEW_DIR = path.join(TMP_DIR, 'preview');

// 常见纸张在 96dpi 下的 CSS 像素尺寸（宽, 高）。
const PAPER_PX = {
  A4: [794, 1123], A3: [1123, 1587], A5: [559, 794],
  B4: [945, 1328], B5: [709, 1003],
  Letter: [816, 1056], Legal: [816, 1344], 'Executive': [720, 1008],
};

// Lodop 纸张参数是 1/10 mm；96dpi 下 1mm = 96/25.4 px。
function mmToPx(v) { return Math.round(Number(v || 0) / 10 / 25.4 * 96); }

/** 计算纸张像素尺寸：自定义尺寸优先，否则按纸张名；orient 1=横向，2/3=纵向。 */
export function paperSize(job) {
  const p = (job && job.paper) || {};
  let w = 0, h = 0;
  if (p.width > 0) w = mmToPx(p.width);
  if (p.height > 0) h = mmToPx(p.height);
  if (!w || !h) {
    const key = String(p.name || 'A4');
    const hit = PAPER_PX[key] || PAPER_PX[String(key).toUpperCase()] || PAPER_PX.A4;
    if (!w) w = hit[0];
    if (!h) h = hit[1];
  }
  const orient = Number(p.orient || 0);
  // Lodop: 1 = landscape, 2/3 = portrait, 0 = default portrait
  if (orient === 1 && w < h) [w, h] = [h, w];
  if ((orient === 2 || orient === 3) && w > h) [w, h] = [h, w];
  return { w, h, name: p.name || 'A4', orient };
}

/** 解析尺寸值：数字按像素；百分数按纸张宽/高换算。 */
function resolveDim(v, pageW, pageH, isHeight) {
  if (typeof v === 'string' && /%$/.test(v)) {
    const n = parseFloat(v) || 0;
    return Math.round(n / 100 * (isHeight ? pageH : pageW));
  }
  const n = Number(v);
  return isFinite(n) ? Math.round(n) : 0;
}

function resolveXY(item, size) {
  let x = resolveDim(item.x, size.w, size.h, false);
  let y = resolveDim(item.y, size.w, size.h, true);
  let w, h;
  if (item.type === 'line') {
    w = Math.abs(item.x2 - item.x1);
    h = Math.abs(item.y2 - item.y1);
    x = Math.min(Number(item.x1 || 0), Number(item.x2 || 0));
    y = Math.min(Number(item.y1 || 0), Number(item.y2 || 0));
  } else {
    w = resolveDim(item.w, size.w, size.h, false);
    h = resolveDim(item.h, size.w, size.h, true);
  }
  return { x, y, w, h };
}

/** Lodop 样式名 → CSS 声明；字体名用单引号，避免破坏外层双引号的 style 属性。 */
function styleCss(s) {
  s = s || {};
  const out = [];
  const fs = Number(s.FontSize || 9);
  out.push(`font-size:${fs}pt`);
  if (s.FontName) out.push(`font-family:'${String(s.FontName).replace(/'/g, '')}'`);
  if (Number(s.Bold)) out.push('font-weight:bold');
  if (Number(s.Italic)) out.push('font-style:italic');
  if (Number(s.Underline)) out.push('text-decoration:underline');
  if (s.FontColor) out.push(`color:${s.FontColor}`);
  const align = Number(s.Alignment || 0);
  out.push(`text-align:${align === 1 ? 'center' : align === 2 ? 'right' : 'left'}`);
  if (s.LineSpacing) out.push(`line-height:${1 + Number(s.LineSpacing) / 100}`);
  if (s.CharSpacing) out.push(`letter-spacing:${Number(s.CharSpacing)}px`);
  return out.join(';');
}

// 去掉片段里的 html/head/body/doctype/meta，避免嵌套进预览页时破坏结构。
function cleanFragment(html) {
  return String(html || '')
    .replace(/<\/?(?:html|head|body|!doctype)[^>]*>/gi, '')
    .replace(/<meta[^>]*>/gi, '');
}

/** 单个打印项 → 绝对定位 HTML；rect 用边框，line 用 SVG（带 padding 防止 1px 线被裁掉）。 */
function itemHtml(item, size) {
  const pos = resolveXY(item, size);
  const box = `left:${pos.x}px;top:${pos.y}px;width:${pos.w}px;height:${pos.h}px;`;
  const st = styleCss(item.style);

  if (item.type === 'rect') {
    const lw = Math.max(1, Number(item.lineWidth || 1));
    const dash = Number(item.lineStyle) === 1 ? 'dashed' : Number(item.lineStyle) === 2 ? 'dotted' : 'solid';
    return `<div class="item" style="${box}border:${lw}px ${dash} #000;"></div>`;
  }
  if (item.type === 'line') {
    const x1 = Number(item.x1 || 0), y1 = Number(item.y1 || 0), x2 = Number(item.x2 || 0), y2 = Number(item.y2 || 0);
    const lw = Math.max(1, Number(item.lineWidth || 1));
    const dash = Number(item.lineStyle) === 1 ? ' stroke-dasharray="6,4"' : '';
    const minx = Math.min(x1, x2), miny = Math.min(y1, y2);
    const w = Math.max(1, Math.abs(x2 - x1)), h = Math.max(1, Math.abs(y2 - y1));
    const pad = lw;
    const box = `left:${minx - pad}px;top:${miny - pad}px;width:${w + 2 * pad}px;height:${h + 2 * pad}px;`;
    return `<svg class="item" style="${box}" viewBox="0 0 ${w + 2 * pad} ${h + 2 * pad}" preserveAspectRatio="none">` +
      `<line x1="${x1 - minx + pad}" y1="${y1 - miny + pad}" x2="${x2 - minx + pad}" y2="${y2 - miny + pad}" stroke="#000" stroke-width="${lw}"${dash}/></svg>`;
  }
  if (item.type === 'text') {
    const text = String(item.html || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<div class="item" style="${box}${st};white-space:pre-wrap;word-break:break-word">${text}</div>`;
  }
  // html / table / barcode (SVG)
  return `<div class="item" style="${box}${st};overflow:hidden">${cleanFragment(item.html)}</div>`;
}

/** 生成整页 HTML；orient=3（Lodop 纸高自适应）时纸张高度按内容计算。 */
export function buildHtml(job) {
  const size = paperSize(job);
  let bottom = 0;
  const items = (job && job.items) || [];
  for (const item of items) {
    const pos = resolveXY(item, size);
    bottom = Math.max(bottom, pos.y + pos.h + 24);
  }
  // orient 3 = portrait with auto paper height (Lodop convention)
  if (size.orient === 3) size.h = Math.max(80, Math.min(30000, Math.ceil(bottom)));
  const contentH = Math.max(size.h, Math.min(bottom, 30000));

  const body = items.map((item) => itemHtml(item, size)).join('\n');
  return {
    html: `<!DOCTYPE html><html><head><meta charset="utf-8"><style>` +
      `@page{size:${size.w}px ${size.h}px;margin:0}` +
      `html,body{margin:0;padding:0;background:#fff;width:${size.w}px;height:${contentH}px;font-family:Arial,"Microsoft YaHei",sans-serif}` +
      `.item{position:absolute;box-sizing:border-box;overflow:hidden}` +
      `table{border-collapse:collapse}img{max-width:100%}` +
      `</style></head><body>\n${body}\n</body></html>`,
    size,
    contentH,
  };
}

/** 子进程执行器：收集 stdout/stderr，超时强杀，避免 Promise 永不 settle。 */
function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let out = '', err = '', settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true; child.kill('SIGKILL');
      resolve({ code: -1, out, err: err + '\nTIMEOUT' });
    }, timeoutMs || 60000);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => {
      if (settled) return; settled = true; clearTimeout(timer);
      resolve({ code: -1, out, err: e.message });
    });
    child.on('close', (code) => {
      if (settled) return; settled = true; clearTimeout(timer);
      resolve({ code: code == null ? -1 : code, out, err });
    });
  });
}

/**
 * 渲染任务：job.html → headless Chrome --screenshot → job.png。
 * 用独立 user-data-dir 避免并发任务争抢 Chrome 配置目录。
 */
export async function renderJob(job, cfg) {
  const dir = path.join(TMP_DIR, 'jobs', job.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(PREVIEW_DIR, { recursive: true });

  const built = buildHtml(job);
  const htmlPath = path.join(dir, 'job.html');
  const imagePath = path.join(dir, 'job.png');
  fs.writeFileSync(htmlPath, built.html, 'utf8');

  if (!cfg.chromePath || !fs.existsSync(cfg.chromePath)) {
    throw new Error('未找到 Chrome/Edge，请在 config.json 中设置 chromePath');
  }

  const profile = path.join(TMP_DIR, 'chrome-' + job.id);
  const scale = Math.max(1, Number(cfg.scale || 2));
  const args = [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--hide-scrollbars', '--disable-extensions', '--disable-features=Translate',
    `--user-data-dir=${profile}`,
    `--force-device-scale-factor=${scale}`,
    `--window-size=${built.size.w},${built.contentH}`,
    `--virtual-time-budget=2500`,
    `--screenshot=${imagePath}`,
    'file:///' + htmlPath.replace(/\\/g, '/'),
  ];
  const r = await run(cfg.chromePath, args, 45000);
  if (!fs.existsSync(imagePath)) {
    throw new Error('Chrome 渲染失败: ' + (r.err || r.out || 'no screenshot').slice(-500));
  }
  const pages = Math.max(1, Math.ceil(built.contentH / built.size.h));
  fs.copyFileSync(htmlPath, path.join(PREVIEW_DIR, job.id + '.html'));
  return { htmlPath, imagePath, size: built.size, contentH: built.contentH, scale, pages, chrome: r };
}
