# 环境自检：check-env.ps1
# 用法: powershell -ExecutionPolicy Bypass -File scripts\check-env.ps1
$ErrorActionPreference = "Continue"

function Check($name, $cmd, $expect) {
  try {
    $out = & cmd /c $cmd 2>&1 | Select-Object -First 1
    Write-Output ("[OK]   {0}: {1}" -f $name, $out)
  } catch {
    Write-Output ("[MISS] {0}: {1}（期望: {2}）" -f $name, $_.Exception.Message, $expect)
  }
}

Write-Output "== Rust =="
Check "rustc" "rustc --version" "1.98.x"
Check "cargo" "cargo --version" "1.98.x"
Check "wasm32 target" "rustup target list --installed" "wasm32-unknown-unknown"

Write-Output ""
Write-Output "== MSVC =="
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (Test-Path $vswhere) {
  $path = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if ($path) { Write-Output "[OK]   VC Tools: $path" } else { Write-Output "[MISS] VC Tools 未安装（需要 VCTools 工作负载）" }
} else {
  Write-Output "[MISS] vswhere.exe 不存在（未安装 VS Build Tools）"
}

Write-Output ""
Write-Output "== Node =="
Check "node" "node --version" ">= 18"
Check "npm" "npm --version" ">= 9"

Write-Output ""
Write-Output "== WebView2 =="
$wv = Get-ChildItem "C:\Program Files (x86)\Microsoft\EdgeWebView\Application" -Directory -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match '^\d+\.' } | Select-Object -ExpandProperty Name
if ($wv) { Write-Output ("[OK]   WebView2: " + ($wv -join ", ")) } else { Write-Output "[MISS] WebView2 Runtime 未找到" }

Write-Output ""
Write-Output "== git =="
Check "git" "git --version" "2.x"
