/**
 * 配置与目录解析。
 *
 * 同时支持两种运行形态：
 *   1) 源码运行：node src/server.js
 *   2) Node SEA 单文件：bin/webprint-clone.exe
 * 这里不依赖 import.meta.url（打包成 CJS 后会失效），而是用 public/index.html
 * 是否存在来定位项目根目录，保证两种形态都能找到静态资源与打印助手。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 按候选目录探测项目根：优先 cwd，再 exe 所在目录及其父目录。 */
function detectRoot() {
  const candidates = [
    process.cwd(),
    path.dirname(process.execPath),
    path.resolve(path.dirname(process.execPath), '..'),
  ];
  return candidates.find((d) => {
    try { return fs.existsSync(path.join(d, 'public', 'index.html')); } catch { return false; }
  }) || process.cwd();
}

const ROOT = detectRoot();
const CONFIG_PATH = path.join(ROOT, 'config.json');

// 浏览器可执行文件候选路径；CHROME_PATH 环境变量优先级最高。
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

// 默认配置；config.json 只需写需要覆盖的字段。
const DEFAULTS = {
  host: '127.0.0.1',
  port: 8000,
  fallbackPort: 18000,
  chromePath: '',
  printer: '',
  paper: 'A4',
  scale: 2,
  fit: 'contain',
  dryRun: false,
  printToFile: '',
  jobTimeoutMs: 60000,
};

function detectChrome() {
  return CHROME_CANDIDATES.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || '';
}

/** 读取配置并与默认值合并；chromePath 为空时自动探测本机 Chrome/Edge。 */
export function loadConfig() {
  let saved = {};
  try {
    if (fs.existsSync(CONFIG_PATH)) saved = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    console.error('[config] failed to read config.json:', e.message);
  }
  const cfg = { ...DEFAULTS, ...saved };
  if (!cfg.chromePath) cfg.chromePath = detectChrome();
  return cfg;
}

/** 局部更新配置并写回 config.json，返回合并后的完整配置。 */
export function saveConfig(patch) {
  const current = loadConfig();
  const next = { ...current, ...patch };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

export const ROOT_DIR = ROOT;
export const CONFIG_FILE = CONFIG_PATH;
