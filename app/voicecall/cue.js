// 녹음이 켜졌다는 알림음(cue.wav — 이 앱에서 만든 소리) — 맥 · 윈도우가 같은 소리를 낸다.
// 윈도우는 소리마다 PowerShell 을 띄우면 늦게 울려(마이크에 다시 들어가기도 한다) 하나를 띄워 두고 줄 하나로 울린다
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WAV = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cue.wav');
let win = null;

function winPlayer() {
  if (win && win.exitCode === null && !win.killed) return win;
  const file = WAV.replace(/'/g, "''");
  win = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$p = New-Object System.Media.SoundPlayer '${file}'; $p.Load(); while (($l = [Console]::In.ReadLine()) -ne $null) { $p.Play() }`],
  { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  win.on('error', () => { win = null; });
  win.stdin.on('error', () => {});
  return win;
}

export function warmCue() { if (process.platform === 'win32') winPlayer(); }

export function playCue() {
  if (process.platform === 'darwin') execFile('afplay', [WAV], () => {});
  else if (process.platform === 'win32') winPlayer().stdin.write('\n');
  else execFile('aplay', ['-q', WAV], () => {});
}
