@echo off
rem =====================================================================
rem  墨引 · AI 小说工坊 —— 依赖安装（单独执行）
rem  · 安装 package.json 中声明的 Electron 运行时（约 100 MB）
rem  · 安装完成后用「启动.cmd」运行程序
rem =====================================================================
chcp 65001 >nul
setlocal EnableExtensions
title 墨引 · 安装依赖

pushd "%~dp0"
if errorlevel 1 goto :err_dir

echo ============================================================
echo   墨引 · AI 小说工坊 —— 依赖安装
echo ============================================================
echo.

echo [1/4] 检查 Node.js 环境…
where node >nul 2>nul
if errorlevel 1 goto :err_node
where npm >nul 2>nul
if errorlevel 1 goto :err_node
for /f "delims=" %%V in ('node -v') do echo        node %%V
call npm -v >nul 2>nul
echo        Node.js 环境正常
echo.

echo [2/4] 设置镜像并安装依赖…
set "ELECTRON_MIRROR=https://registry.npmmirror.com/-/binary/electron/"
echo        ELECTRON_MIRROR=%ELECTRON_MIRROR%
call npm install --no-audit --no-fund
if errorlevel 1 goto :retry
if exist "node_modules\electron\dist\electron.exe" goto :verify

:retry
echo.
echo [提示] 首次安装未完成，改用 npmmirror 源重试一次…
set "npm_config_registry=https://registry.npmmirror.com/"
call npm install --no-audit --no-fund
if errorlevel 1 goto :err_install

:verify
echo.
echo [3/4] 校验 Electron 运行时…
if not exist "node_modules\electron\dist\electron.exe" goto :err_install
for %%F in ("node_modules\electron\dist\electron.exe") do echo        已就绪：%%~fF

echo.
echo [4/4] 完成。
echo.
echo 安装成功！现在可以双击同目录下的「启动.cmd」运行程序。
echo.
pause
popd
exit /b 0

rem ===================== 错误提示 =====================
:err_dir
echo.
echo [错误] 无法进入程序目录：%~dp0
echo        如果是网络路径，请确认共享目录已连接、并且有读取权限。
echo.
pause
exit /b 1

:err_node
echo.
echo [错误] 未检测到 Node.js / npm。
echo        1) 打开 https://nodejs.org/zh-cn 下载 LTS 版本并安装；
echo        2) 安装时保持勾选「Add to PATH」；
echo        3) 装好后重新双击「安装依赖.cmd」。
echo.
pause
popd
exit /b 1

:err_install
echo.
echo [错误] 依赖安装失败。
echo        1) 确认网络可访问 registry.npmmirror.com（公司/校园网常拦截）；
echo        2) 若处于代理环境，先设置代理：set HTTPS_PROXY=http://127.0.0.1:7890；
echo        3) 若提示权限不足或文件被占用，把整个 NovelStudio 文件夹复制到本地磁盘（如 D:\NovelStudio）后重试；
echo        4) 手动排查：在本目录执行 npm install --verbose 查看完整日志。
echo.
pause
popd
exit /b 1
