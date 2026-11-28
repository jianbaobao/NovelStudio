@echo off
rem =====================================================================
rem  墨引 · AI 小说工坊 —— Windows 一键启动器
rem  · 双击本文件即可启动；首次运行会自动安装 Electron 运行时
rem  · 放在网络共享盘运行时会自动镜像一份到本机缓存目录再启动
rem    （避免网络盘上 Chromium 进程启动慢 / 失败的问题，数据仍存在本机用户目录）
rem  如需单独排查安装问题，请双击同目录的「安装依赖.cmd」
rem =====================================================================
chcp 65001 >nul
setlocal EnableExtensions
title 墨引 · AI 小说工坊

set "SRC=%~dp0"
if "%SRC:~-1%"=="\" set "SRC=%SRC:~0,-1%"
set "RUN=%SRC%"

rem ---------- 网络盘：镜像到本机缓存 ----------
if not "%SRC:~0,2%"=="\\" goto :check_deps
set "CACHE=%LOCALAPPDATA%\NovelStudio"
echo [准备] 检测到网络路径，正在镜像到本机缓存：%CACHE%
if not exist "%CACHE%" mkdir "%CACHE%" >nul 2>nul
robocopy "%SRC%\app" "%CACHE%\app" /MIR /NFL /NDL /NJH /NJS /NP /R:1 /W:1 >nul
copy /y "%SRC%\package.json" "%CACHE%\package.json" >nul 2>nul
if exist "%SRC%\samples" robocopy "%SRC%\samples" "%CACHE%\samples" /MIR /NFL /NDL /NJH /NJS /NP /R:1 /W:1 >nul
set "RUN=%CACHE%"

:check_deps
set "ELECTRON_EXE=%RUN%\node_modules\electron\dist\electron.exe"
if exist "%ELECTRON_EXE%" goto :launch

rem 缓存里没有运行时，就从源目录搬一次
if "%RUN%"=="%SRC%" goto :need_install
set "SRC_EXE=%SRC%\node_modules\electron\dist\electron.exe"
if not exist "%SRC_EXE%" goto :need_install
echo [准备] 首次运行：正在把 Electron 运行时复制到本机缓存，约 300 MB，请稍候…
robocopy "%SRC%\node_modules" "%RUN%\node_modules" /E /NFL /NDL /NJH /NJS /NP /R:1 /W:1 >nul
if exist "%ELECTRON_EXE%" goto :launch

:need_install
where node >nul 2>nul
if errorlevel 1 goto :err_node
where npm >nul 2>nul
if errorlevel 1 goto :err_node
echo.
echo [安装] 首次运行：正在安装 Electron 运行时，约 100 MB…
echo        已设置国内镜像 ELECTRON_MIRROR = https://registry.npmmirror.com/-/binary/electron/
echo        请保持网络畅通，安装期间不要关闭本窗口。
echo.
set "ELECTRON_MIRROR=https://registry.npmmirror.com/-/binary/electron/"
pushd "%RUN%"
call npm install --no-audit --no-fund
if not errorlevel 1 if exist "%ELECTRON_EXE%" goto :installed
echo.
echo [提示] 默认源未成功，改用 npmmirror 源重试一次…
set "npm_config_registry=https://registry.npmmirror.com/"
call npm install --no-audit --no-fund
popd
if not exist "%ELECTRON_EXE%" goto :err_install
goto :launch

:installed
popd

:launch
echo [启动] 正在打开「墨引 · AI 小说工坊」…
cd /d "%RUN%"
start "" "%ELECTRON_EXE%" "%RUN%"
if "%RUN%"=="%SRC%" goto :eof
echo [说明] 程序从本机缓存运行：%RUN%
echo        数据保存在 %%APPDATA%%\novelstudio，不会因缓存更新丢失。
exit /b 0

:err_node
echo.
echo [错误] 未检测到 Node.js
echo        本程序需要 Node.js 18 或更高版本（含 npm）来安装 Electron 运行时。
echo        1) 打开 https://nodejs.org/zh-cn 下载 LTS 版本并安装；
echo        2) 安装时保持勾选「Add to PATH」；
echo        3) 装好后关闭本窗口，重新双击「启动.cmd」。
echo.
pause
exit /b 1

:err_install
echo.
echo [错误] 依赖安装失败，程序无法启动。
echo        1) 双击同目录的「安装依赖.cmd」查看完整日志；
echo        2) 确认网络可访问 registry.npmmirror.com；
echo        3) 代理环境先设置 HTTPS_PROXY；
echo        4) 建议把整个 NovelStudio 文件夹复制到本地磁盘后再运行；
echo        5) 也可在本目录手动执行 npm install。
echo.
pause
exit /b 1
