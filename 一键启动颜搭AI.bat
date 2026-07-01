@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo 未检测到 Node.js，请先安装 Node.js 后再运行本脚本。
  pause
  exit /b 1
)

echo 正在启动颜搭AI服务...
start "颜搭AI服务" /min cmd /c "node server.mjs"

timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:8787"

echo 已打开：http://127.0.0.1:8787
echo 如果浏览器没有自动打开，请手动复制上面的地址访问。
pause
