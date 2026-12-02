# webprint-clone

按 **C-Lodop / Lodop** 的使用方式复刻的**网页静默打印**本地服务。

网页端拿到一个 `LODOP` 对象，用 `PRINT_INIT → ADD_PRINT_* → PRINT()` 描述单据；本机服务把任务渲染成页面、再交给 Windows GDI 静默送入打印机，全程不弹浏览器打印对话框。

> 本项目是按参考软件的行为与协议做的**独立实现**，没有复制其私有代码。

---

## 1. 快速开始（Windows）

```powershell
cd E:\AI-Tools\12-02-webprint\webprint-clone
npm install
.\setup.ps1          # 编译 C# 打印助手；首次启动服务也会自动编译
npm start
```

打开控制台 <http://localhost:8000>，先勾选 **dryRun（试运行）**，再用演示页打印一页确认排版，最后关掉 dryRun 真正进纸。

- 8000 被占用时自动回退到 18000。
- 本机 8000/18000 已被其它程序占用时，改 `config.json` 的 `port` / `fallbackPort`；SDK 会从自己的 `<script src>` 推导服务地址，网页不必硬编码端口。
- 也可以直接双击 `start.cmd`（缺依赖时会自动安装并编译）。

---

## 2. 平台与依赖

| 类别 | 要求 | 说明 |
| --- | --- | --- |
| 操作系统 | **Windows 10 / 11 x64** | 打印链路依赖 Win32 GDI；目前不支持 Linux/macOS 出纸 |
| Node.js | **≥ 18**（开发/源码运行） | 服务本体；已实测 Node 22.22 |
| 包管理 | npm 或 pnpm | 仅一个运行时依赖 `ws`；`esbuild`/`postject` 是打包期依赖 |
| 浏览器 | **Chrome 或 Edge** | headless 渲染 HTML → PNG；自动探测常见安装路径，也可用 `CHROME_PATH` 或 `config.json.chromePath` 指定 |
| .NET Framework | **4.x**（含 `csc.exe`） | 编译 `native/SilentPrint.cs`；用 `System.Drawing` + `System.Windows.Forms` |
| PowerShell | **5.1 或 7** | 编译助手、枚举打印机（`Get-Printer`） |
| 打印机 | 任意 Windows 已安装驱动 | 包括虚拟打印机（Microsoft Print to PDF / WPS PDF）与真实网络打印机 |
| 端口 | 127.0.0.1:8000 / 18000（可改） | 仅监听本机回环地址 |

不需要 Python、不需要数据库、不需要系统服务或管理员权限（除非目标打印机本身要求）。

---

## 3. 目录结构（源码介绍）

```
webprint-clone/
├─ src/
│  ├─ browser/CLodopFuncs.js   # 浏览器 SDK：Lodop 风格 API、任务 JSON 构造、HTTP/WS 回传
│  ├─ config.js                # 配置读取/保存、项目根目录探测（兼容源码运行与 SEA 单文件）
│  ├─ renderer.js              # 渲染层：纸张换算、item→绝对定位 HTML、headless Chrome 截图
│  ├─ printer.js               # 打印桥：打印机枚举、原生对话框、参数拼装、dryRun/GDI 分发
│  └─ server.js                # HTTP + WebSocket 服务入口、REST 路由、任务表
├─ native/
│  └─ SilentPrint.cs           # C# 打印助手源码：原生打印对话框 + GDI 分页静默打印
├─ public/                     # 控制台与页面
│  ├─ index.html               # 服务状态、配置、快速测试
│  ├─ preview.html             # 打印预览（iframe 指向渲染后的 HTML）
│  └─ picker.html              # 网页版打印机选择页（独立手动使用）
├─ demo/                       # 演示页
│  ├─ index.html               # 演示导航
│  ├─ basic.html               # 基础：页面表格静默打印
│  ├─ receipt.html             # 80mm POS 小票（纸高自适应 + Code128）
│  └─ invoice.html             # A4 单据：套打边框、表格、条码
├─ docs/
│  ├─ architecture.drawai      # 详细实现架构图（DrawAI / draw.io 可编辑）
│  ├─ architecture.png/.svg    # 架构图导出
│  └─ README.md                # 图说明
├─ setup.ps1                   # 用 csc.exe 编译 bin/SilentPrint.exe
├─ build-exe.ps1               # 用 esbuild + Node SEA + postject 打包单文件 EXE
├─ start.cmd                   # 一键启动脚本
├─ package.json / lock         # 依赖声明
├─ config.json                 # 本地运行配置（不入库）
└─ .gitignore                  # 忽略 node_modules、tmp、output、bin/*.exe、config.json、.dsh-meow/
```

---

## 4. 构建产物

| 产物 | 生成方式 | 是否入库 | 用途 |
| --- | --- | --- | --- |
| `bin/SilentPrint.exe` | `setup.ps1`（或首次启动自动编译） | 否 | GDI 静默打印 + 原生打印对话框 + dry-run 分页导出 |
| `bin/webprint-clone.exe` | `build-exe.ps1` | 否 | Node SEA 单文件服务（约 86 MB），需从项目目录启动以读取 `public/`、`src/browser/` |
| `tmp/jobs/<id>/job.html` | 运行时 | 否 | 任务生成的绝对定位 HTML |
| `tmp/jobs/<id>/job.png` | 运行时 | 否 | headless Chrome 渲染出的高图 |
| `tmp/preview/<id>.html` | 运行时 | 否 | 预览页 iframe 内容 |
| `output/<id>/page-N.png` | dryRun 时 | 否 | 分页后的 PNG，用于先校验排版 |
| `docs/architecture.{drawai,png,svg}` | 手工绘制 + 导出 | 是 | 详细实现架构图 |

重新构建：

```powershell
.\setup.ps1        # 只重编译打印助手
.\build-exe.ps1    # 重打包服务 EXE（会同时刷新 bundle）
```

> 注意：修改 `src/*.js` 后，如果用的是 `bin/webprint-clone.exe`，必须重新跑 `build-exe.ps1`；直接 `node src/server.js` 则改动即时生效。

---

## 5. 架构与实现要点

完整细节见 [docs/architecture.drawai](docs/architecture.drawai) / [architecture.png](docs/architecture.png)，这里摘要：

```
浏览器页面
   │  Lodop 风格 API（src/browser/CLodopFuncs.js）
   │  POST /api/print（JSON 任务）
   ▼
本地服务（Node，127.0.0.1:8000/18000）
   ├─ HTTP/WS：SDK 下发 /api/* / 预览页 / 演示页
   ├─ renderer.js：任务 → 绝对定位 HTML → headless Chrome 截图
   └─ printer.js → SilentPrint.exe
                    （GDI PrintDocument + StandardPrintController，静默分页进纸）
```

- **SDK 发现**：`<script src="/CLodopFuncs.js">` HTTP 加载；同时兼容原版 `ws://localhost:8000/CLodopfuncs.js`（WS 连接直接推送 SDK 源码）；SDK 依次探测自身 script origin → 8000 → 18000。
- **打印机发现**：不是网络发现协议，而是 Windows 打印子系统——`Get-Printer` 枚举，结果缓存 10 秒；目标优先级为「任务指定 > config 默认 > 系统默认」。
- **打印机选择**：`PRINTA()` → `/api/select-printer` → `SilentPrint.exe --select-printer` → Win32 原生「打印」对话框（对应原软件 `PrintDlgW`）；用户取消则不打印、不弹任何页面。
- **内容送打印机**：渲染得到高图 → 按 `pageH × scale` 切片 → `Graphics.DrawImage` 绘到纸张可打印区域 → Spooler 后台队列；`StandardPrintController` 保证无进度框。
- **坐标单位**：元素位置/尺寸为 CSS 像素（96 dpi）；`SET_PRINT_PAGESIZE` 的宽高为 **1/10 mm**；`orient` 1=横向、2=纵向、3=纵向且纸高按内容自适应。

---

## 6. 网页端用法与 API

```html
<script src="http://localhost:8000/CLodopFuncs.js"></script>
<script>
const LODOP = getLodop();          // 或 window.getCLodop()
LODOP.PRINT_INIT("销售单");
LODOP.SET_PRINT_PAGESIZE(2, 0, 0, "A4");
LODOP.SET_PRINT_STYLE("FontSize", 12);
LODOP.ADD_PRINT_TEXT(40, 50, 300, 30, "标题");
LODOP.ADD_PRINT_HTM(90, 50, 400, 300, document.getElementById("form").innerHTML);
LODOP.ADD_PRINT_BARCODE(400, 50, 200, 60, "128Auto", "12345678");
LODOP.PRINT();                     // 静默打印
// LODOP.PREVIEW();                // 预览窗口
// LODOP.PRINTA();                 // 原生对话框选打印机后打印
</script>
```

| 类别 | 已实现 API |
| --- | --- |
| 任务 | `PRINT_INIT`, `PRINT_INITA`, `CLEAR` |
| 样式 | `SET_PRINT_STYLE`, `SET_PRINT_STYLEA`, `GET_PRINT_STYLEA` |
| 内容 | `ADD_PRINT_TEXT`, `ADD_PRINT_HTM`/`HTML`, `ADD_PRINT_TABLE`, `ADD_PRINT_RECT`, `ADD_PRINT_LINE`, `ADD_PRINT_IMAGE`, `ADD_PRINT_BARCODE`, `ADD_PRINT_SHAPE` |
| 纸张 | `SET_PRINT_PAGESIZE`, `SET_PRINT_MODE`（记录并传递常用模式） |
| 打印机 | `SET_PRINTER_INDEX`, `SET_PRINTER_INDEXA`, `SET_PRINT_COPIES` |
| 输出 | `PRINT`, `PRINTA`, `PREVIEW`, `PRINT_SETUP`, `PRINT_VIEW`, `OPEN_PREVIEW`, `CLOSE_PREVIEW`, `GET_PREVIEW` |

条码：Code128（A/B/C/Auto）、Code39、EAN13 为矢量 SVG；QRCode / DataMatrix / PDF417 目前是带文字的占位框，可用 `ADD_PRINT_IMAGE` 传二维码图片代替。

---

## 7. HTTP 接口

| 路径 | 说明 |
| --- | --- |
| `GET /CLodopFuncs.js` | 浏览器 SDK；同名 WebSocket 连接推送源码 |
| `GET /api/status` | 服务状态 |
| `GET /api/printers` | 本机打印机列表 |
| `GET /api/select-printer` | 弹原生打印对话框，返回 `{printer,copies,landscape}` |
| `GET/POST /api/config` | 查看/修改配置（写入 `config.json`） |
| `POST /api/print` | 提交打印任务，返回 `{ok,jobId,pages,printer,message}` |
| `POST /api/preview` | 保存任务并返回预览 id |
| `GET /api/jobs/:id` | 任务状态 |
| `GET /preview/:id.html` | 渲染后的打印页 HTML |

---

## 8. 配置（config.json）

```json
{
  "host": "127.0.0.1",
  "port": 8000,
  "fallbackPort": 18000,
  "chromePath": "",
  "printer": "",
  "paper": "A4",
  "scale": 2,
  "fit": "contain",
  "dryRun": false,
  "printToFile": "",
  "jobTimeoutMs": 60000
}
```

- `chromePath` 留空自动查找 Chrome/Edge；`CHROME_PATH` 环境变量可覆盖。
- `fit`：`contain`（等比，默认）、`stretch`（铺满纸张）、`natural`（96 dpi 原尺寸）。
- `printToFile` 非空时把 GDI 输出直接写文件（配合 Microsoft Print to PDF 可静默生成 PDF，适合自动化验证）。
- `dryRun: true` 时只输出 `output/<id>/page-N.png`，不进纸。

---

## 9. 对原软件的静态分析与差异

`CLodop_Setup_for_Win32NT.exe` 是 Inno Setup 5.1.x 安装包；真正运行的是 `C:\Program Files (x86)\MountTaiSoftware\CLodop32\CLodopPrint32.exe`：

- 主服务是 **Delphi/VCL** 程序（`Vcl.Printers`、`THttpWebSocketServerUnit`、`TPrinterCapabilities`）。
- 把 `CLodopfuncs.js` 以明文 ASCII 嵌在 exe 资源里（约 96 KB），启动时替换 `<#URL>`、`<#PRINTERS>` 等占位符后下发。
- 打印机选择用 Win32 `PrintDlgW` / `SelectPrinter`；监听 8000 / 18000 / 8443。

差异与限制：

- 轻量复刻，不是完整排版引擎：打印维护、套打校准、页码小计等未实现。
- 输出走「HTML 截图 → 位图 GDI」，文字非矢量；要矢量打印需另接 PDF 打印器。
- 仅监听回环地址，不含开机自启/安装包。
- 只支持 Windows GDI 路径。

---

## 10. 故障排查

- **预览空白**：确认 `/preview/<id>.html` 返回 200，且 `preview.html` 使用 `getElementById` 找 iframe（历史 bug 已修）。
- **打印机列表空白**：`Get-Printer` 输出必须 UTF-8；历史 bug 已修。若仍为空，检查 PowerShell 是否可用。
- **中文乱码**：PowerShell 重定向时需 `[Console]::OutputEncoding=UTF8`。
- **打包 EXE 失败**：不要复制 Volta 的 `node.exe` shim，要用 `node -p process.execPath` 指向的真实二进制。
- **打印助手缺失**：运行 `.\setup.ps1`，或删除 `bin/SilentPrint.exe` 后重启服务触发自动编译。
