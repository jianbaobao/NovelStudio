'use strict';
// ocr.ps1 会被打进 app.asar，PowerShell 无法从 asar 里读取脚本文件。
// 因此脚本内容以字符串形式放在这里，运行时释放到临时目录再执行。
const path = require('path');
const fs = require('fs');
const os = require('os');

const PS = [
  'param([string]$Path)',
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  "$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' })[0]",
  'function Await($op, $t) { $m = $asTask.MakeGenericMethod($t); $task = $m.Invoke($null, @($op)); $task.Wait(-1) | Out-Null; $task.Result }',
  'try {',
  "  [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null",
  "  [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null",
  "  [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null",
  '  $f = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])',
  '  $s = Await ($f.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])',
  '  $d = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder])',
  '  $b = Await ($d.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])',
  '  $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()',
  "  if (-not $e) { $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language 'zh-Hans')) }",
  "  if (-not $e) { Write-Output '{\"ok\":false,\"err\":\"no-engine\"}'; exit 0 }",
  '  $r = Await ($e.RecognizeAsync($b)) ([Windows.Media.Ocr.OcrResult])',
  '  $items = @()',
  '  foreach ($ln in $r.Lines) {',
  '    $x1 = 999999; $y1 = 999999; $x2 = 0; $y2 = 0',
  '    foreach ($w in $ln.Words) {',
  '      $rc = $w.BoundingRect',
  '      if ($rc.X -lt $x1) { $x1 = [int]$rc.X }',
  '      if ($rc.Y -lt $y1) { $y1 = [int]$rc.Y }',
  '      if (($rc.X + $rc.Width) -gt $x2) { $x2 = [int]($rc.X + $rc.Width) }',
  '      if (($rc.Y + $rc.Height) -gt $y2) { $y2 = [int]($rc.Y + $rc.Height) }',
  '    }',
  '    $items += [pscustomobject]@{ text = $ln.Text; x = $x1; y = $y1; w = ($x2 - $x1); h = ($y2 - $y1) }',
  '  }',
  '  $json = [pscustomobject]@{ ok = $true; lang = $e.RecognizerLanguage.LanguageTag; lines = $items } | ConvertTo-Json -Depth 4 -Compress',
  '  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  '  Write-Output $json',
  '} catch {',
  '  $msg = $_.Exception.Message',
  "  Write-Output ('{\"ok\":false,\"err\":' + (ConvertTo-Json $msg -Compress) + '}')",
  '}',
].join(String.fromCharCode(10));

/** 把 OCR 脚本释放到临时目录（带 UTF-8 BOM，PowerShell 才能正确识别中文），返回路径 */
function scriptPath() {
  const dir = path.join(os.tmpdir(), 'ns-ocr');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
  const file = path.join(dir, 'ocr.ps1');
  const body = PS;
  let need = true;
  try { need = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '') !== body; } catch (e) { need = true; }
  if (need) fs.writeFileSync(file, '\uFEFF' + body, { encoding: 'utf8' });
  return file;
}

module.exports = { scriptPath, PS };
