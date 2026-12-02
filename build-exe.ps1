# 把本地服务打包成单文件 Windows 可执行程序：
#   1) esbuild 把 ESM 源码 + ws 依赖打成单个 CJS bundle（SEA 不支持运行时解析外部模块）
#   2) node --experimental-sea-config 生成 prep blob
#   3) 复制真实 node.exe（不能用 Volta 的 shim）并用 postject 注入 blob
#   4) 产物需从项目目录启动，以便读取 public/、src/browser/ 与 bin/SilentPrint.exe
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
New-Item -ItemType Directory -Force -Path (Join-Path $root 'tmp'), (Join-Path $root 'bin') | Out-Null

Write-Host '1/4 bundling server...'
& npx --yes esbuild src/server.js --bundle --platform=node --format=cjs --target=node22 `
  --outfile=tmp/server.bundle.cjs
if ($LASTEXITCODE -ne 0) { throw 'esbuild failed' }

Write-Host '2/4 preparing SEA blob...'
$sea = @{
  main = 'tmp/server.bundle.cjs'
  output = 'tmp/sea-prep.blob'
  disableExperimentalSEAWarning = $true
  useSnapshot = $false
  useCodeCache = $false
}
$sea | ConvertTo-Json | Set-Content -Path tmp/sea-config.json -Encoding UTF8
& node --experimental-sea-config tmp/sea-config.json
if ($LASTEXITCODE -ne 0) { throw 'SEA config failed' }

Write-Host '3/4 copying node.exe...'
$nodeExe = (& node -p "process.execPath").Trim()
Copy-Item -LiteralPath $nodeExe -Destination bin/webprint-clone.exe -Force

Write-Host '4/4 injecting blob...'
& npx --yes postject bin/webprint-clone.exe NODE_SEA_BLOB tmp/sea-prep.blob `
  --overwrite --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
if ($LASTEXITCODE -ne 0) { throw 'postject failed' }

$exe = Join-Path $root 'bin/webprint-clone.exe'
Write-Host "Built: $exe"
Write-Host 'Run it from the project folder (so it finds public/ and src/browser/CLodopFuncs.js).'
