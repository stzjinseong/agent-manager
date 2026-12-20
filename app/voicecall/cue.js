// 음성 호출의 알림음과 OS 알림 — 다른 앱을 보고 있어도 들렸는지 · 됐는지 알 수 있게.
// 소리: call(듣는 중) · ok(명령 실행 · 녹음 시작) · fail(못 함). 모두 이 앱에서 만든 소리(cue*.wav)라 맥 · 윈도우가 같다.
// 윈도우는 소리 · 알림마다 PowerShell 을 띄우면 늦어(마이크에 다시 들어가기도 한다) 하나를 띄워 두고 줄 하나로 시킨다
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WAV = { call: path.join(HERE, 'cue.wav'), ok: path.join(HERE, 'cue-ok.wav'), fail: path.join(HERE, 'cue-fail.wav') };
const ICON = path.join(HERE, 'icon.png'); // 브라우저 탭 아이콘과 같은 그림
const TITLE = 'Claude 키우기';
let win = null;

function winHost() {
  if (win && win.exitCode === null && !win.killed) return win;
  const q = (s) => `'${s.replace(/'/g, "''")}'`;
  const ps = [
    `$s = @{ call = (New-Object System.Media.SoundPlayer ${q(WAV.call)}); ok = (New-Object System.Media.SoundPlayer ${q(WAV.ok)}); fail = (New-Object System.Media.SoundPlayer ${q(WAV.fail)}) }`,
    '$s.Values | ForEach-Object { $_.Load() }',
    '$app = \'{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe\'',
    'try { [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null } catch {}',
    'try { [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null } catch {}',
    `$icon = ${q(new URL(`file:///${ICON.replace(/\\/g, '/')}`).href)}`,
    // 알림 왼쪽 그림을 이 앱 아이콘으로(appLogoOverride). 글자는 XML 로 넣으면 꺾쇠 등을 이스케이프해야 해 노드로 넣는다
    'function Toast($t, $b) { try { $x = New-Object Windows.Data.Xml.Dom.XmlDocument; $x.LoadXml(\'<toast><visual><binding template="ToastGeneric"><text/><text/><image placement="appLogoOverride" hint-crop="none"/></binding></visual></toast>\'); $n = $x.GetElementsByTagName(\'text\'); $n.Item(0).AppendChild($x.CreateTextNode($t)) | Out-Null; $n.Item(1).AppendChild($x.CreateTextNode($b)) | Out-Null; $x.GetElementsByTagName(\'image\').Item(0).SetAttribute(\'src\', $icon); [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($x)) } catch {} }',
    '$d = { param($v) [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($v)) }',
    'while (($l = [Console]::In.ReadLine()) -ne $null) { $p = $l -split \' \'; if ($p[0] -eq \'play\' -and $s[$p[1]]) { $s[$p[1]].Play() } elseif ($p[0] -eq \'toast\') { Toast (& $d $p[1]) (& $d $p[2]) } }',
  ].join('; ');
  win = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  win.on('error', () => { win = null; });
  win.stdin.on('error', () => {});
  return win;
}

export function warmCue() { if (process.platform === 'win32') winHost(); }

export function playCue(kind = 'call') {
  const wav = WAV[kind] || WAV.call;
  if (process.platform === 'darwin') execFile('afplay', [wav], () => {});
  else if (process.platform === 'win32') winHost().stdin.write(`play ${WAV[kind] ? kind : 'call'}\n`);
  else execFile('aplay', ['-q', wav], () => {});
}

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const appleStr = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

// 맥: osascript 로 띄우면 '스크립트 편집기' 아이콘이 붙는다 — 이 앱 아이콘을 넣은 알림 전용 앱을 한 번 만들어 그 앱이 띄우게 한다.
// 앱은 맥에 있는 도구(osacompile · sips · iconutil · codesign)로 앱 폴더 밖에 만들고, 글은 파일로 넘긴다(애플릿은 인자를 못 받는다)
const NOTIFIER_DIR = path.join(os.homedir(), '.agent-manager', 'notifier');
const NOTIFIER_APP = path.join(NOTIFIER_DIR, 'Claude 키우기.app');
const NOTIFIER_VER = '2';
let notifierReady = null;
function macNotifier() {
  if (notifierReady !== null) return notifierReady;
  try {
    const mark = path.join(NOTIFIER_DIR, 'version');
    if (fs.existsSync(NOTIFIER_APP) && fs.readFileSync(mark, 'utf8') === NOTIFIER_VER) return (notifierReady = true);
    fs.rmSync(NOTIFIER_APP, { recursive: true, force: true });
    fs.mkdirSync(path.join(NOTIFIER_DIR, 'queue'), { recursive: true });
    const queue = path.join(NOTIFIER_DIR, 'queue');
    const script = [
      'on run',
      `  set q to ${appleStr(queue)}`,
      '  set msgs to paragraphs of (do shell script "ls " & quoted form of q & " 2>/dev/null | sort")',
      '  repeat with f in msgs',
      '    if f as text is not "" then',
      '      set p to q & "/" & f',
      '      set t to read (POSIX file p) as «class utf8»',
      '      do shell script "rm -f " & quoted form of p',
      '      set rows to paragraphs of t',
      '      if (count of rows) ≥ 2 then display notification (item 2 of rows) with title (item 1 of rows)',
      '    end if',
      '  end repeat',
      'end run',
    ].join('\n');
    execFileSync('osacompile', ['-o', NOTIFIER_APP, '-e', script]);
    const res = path.join(NOTIFIER_APP, 'Contents', 'Resources'), set = path.join(NOTIFIER_DIR, 'icon.iconset');
    fs.rmSync(set, { recursive: true, force: true }); fs.mkdirSync(set);
    for (const s of [16, 32, 128, 256, 512]) {
      execFileSync('sips', ['-z', String(s), String(s), ICON, '--out', path.join(set, `icon_${s}x${s}.png`)], { stdio: 'ignore' });
      execFileSync('sips', ['-z', String(s * 2), String(s * 2), ICON, '--out', path.join(set, `icon_${s}x${s}@2x.png`)], { stdio: 'ignore' });
    }
    execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(res, 'applet.icns')]);
    fs.rmSync(path.join(res, 'Assets.car'), { force: true }); // 새 맥OS 는 Assets.car 의 기본 아이콘을 먼저 쓴다
    const plist = path.join(NOTIFIER_APP, 'Contents', 'Info.plist');
    for (const [k, t, v] of [['CFBundleIdentifier', 'string', 'local.agent-manager.notifier'], ['CFBundleName', 'string', 'Claude 키우기'], ['LSUIElement', 'bool', 'true']]) execFileSync('plutil', ['-replace', k, `-${t}`, v, plist]);
    try { execFileSync('plutil', ['-remove', 'CFBundleIconName', plist]); } catch {}
    execFileSync('codesign', ['--force', '--deep', '-s', '-', NOTIFIER_APP], { stdio: 'ignore' });
    fs.writeFileSync(mark, NOTIFIER_VER);
    return (notifierReady = true);
  } catch { return (notifierReady = false); }
}
// 알림이 안 뜰 때 바로 고치게 OS 의 알림 설정 화면을 연다(맥: 'Claude 키우기', 윈도우: 'Windows PowerShell' 항목)
export function openNotifySettings() {
  if (process.platform === 'darwin') execFile('open', ['x-apple.systempreferences:com.apple.Notifications-Settings.extension'], () => {});
  else if (process.platform === 'win32') execFile('explorer.exe', ['ms-settings:notifications'], () => {});
}
let seq = 0;
export function notify(text, title = TITLE) {
  if (process.platform === 'darwin') {
    if (macNotifier()) {
      fs.writeFileSync(path.join(NOTIFIER_DIR, 'queue', `${Date.now()}-${seq++}.txt`), `${String(title).replace(/\n/g, ' ')}\n${String(text).replace(/\n/g, ' ')}`);
      execFile('open', ['-g', '-n', NOTIFIER_APP], () => {});
    } else execFile('osascript', ['-e', `display notification ${appleStr(text)} with title ${appleStr(title)}`], () => {});
  }
  else if (process.platform === 'win32') winHost().stdin.write(`toast ${b64(title)} ${b64(text)}\n`);
  else execFile('notify-send', [title, text], () => {});
}
