const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile, execFileSync, spawn } = require('child_process');
const { saveAccountLocally, pushToLiveSheet, claimUniqueUidForNumber } = require('./sheet-sync');
const { isCheckpointState } = require('./twofa-setup');
const { createProxyBridge } = require('./proxy-bridge');

const MUMU_MANAGER_CANDIDATES = [
  'E:\\Program Files\\Netease\\MuMuPlayer\\nx_main\\MuMuManager.exe',
  'C:\\Program Files\\Netease\\MuMuPlayer\\nx_main\\MuMuManager.exe',
  'D:\\Program Files\\Netease\\MuMuPlayer\\nx_main\\MuMuManager.exe',
  'C:\\Program Files\\Netease\\MuMuPlayerGlobal-12.0\\shell\\MuMuManager.exe',
  'E:\\Program Files\\Netease\\MuMuPlayerGlobal-12.0\\shell\\MuMuManager.exe',
  'C:\\Program Files\\Netease\\MuMuPlayer-12.0\\shell\\MuMuManager.exe',
  'E:\\Program Files\\Netease\\MuMuPlayer-12.0\\shell\\MuMuManager.exe'
];

const MUMU_ADB_CANDIDATES = [
  'E:\\Program Files\\Netease\\MuMuPlayer\\nx_main\\adb.exe',
  'E:\\Program Files\\Netease\\MuMuPlayer\\nx_device\\15.0\\shell\\adb.exe',
  'C:\\Program Files\\Netease\\MuMuPlayer\\nx_main\\adb.exe',
  'D:\\Program Files\\Netease\\MuMuPlayer\\nx_main\\adb.exe',
  'C:\\Program Files\\Netease\\MuMuPlayerGlobal-12.0\\shell\\adb.exe',
  'E:\\Program Files\\Netease\\MuMuPlayerGlobal-12.0\\shell\\adb.exe',
  'C:\\scrcpy\\adb.exe',
  'D:\\scrcpy\\adb.exe',
  'E:\\scrcpy\\adb.exe',
  path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
  'C:\\platform-tools\\adb.exe'
];

function findExeInScrcpyDir(baseDir, exeName) {
  try {
    if (!baseDir || !fs.existsSync(baseDir)) return '';
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (/^scrcpy/i.test(entry.name)) {
        const direct = path.join(baseDir, entry.name, exeName);
        if (fs.existsSync(direct)) return direct;
        for (const sub of fs.readdirSync(path.join(baseDir, entry.name), { withFileTypes: true })) {
          if (sub.isDirectory() && /^scrcpy/i.test(sub.name)) {
            const nested = path.join(baseDir, entry.name, sub.name, exeName);
            if (fs.existsSync(nested)) return nested;
          }
        }
      }
    }
  } catch {}
  return '';
}

function findExeInCommonDirs(candidates = [], exeName = 'adb.exe', whereCmd = 'adb') {
  let found = candidates.find(p => fs.existsSync(p)) || '';
  if (!found) {
    found = findExeInScrcpyDir(path.join(os.homedir(), 'Downloads', 'Telegram Desktop'), exeName)
      || findExeInScrcpyDir(path.join(os.homedir(), 'Downloads'), exeName)
      || findExeInScrcpyDir(path.join(os.homedir(), 'Desktop'), exeName);
  }
  if (!found && whereCmd) {
    try {
      const out = execFileSync('where', [whereCmd], { windowsHide: true, timeout: 2500, encoding: 'utf8' });
      const first = out.split(/\r?\n/).map(s => s.trim()).find(s => s && fs.existsSync(s));
      if (first) found = first;
    } catch {}
  }
  return found;
}

let cachedAdbFromPath = null;
let cachedScrcpyPath = null;
function findMuMuTools() {
  const managerPath = MUMU_MANAGER_CANDIDATES.find(p => fs.existsSync(p)) || '';
  let adbPath = MUMU_ADB_CANDIDATES.find(p => fs.existsSync(p)) || '';
  if (!adbPath) {
    if (cachedAdbFromPath === null) {
      cachedAdbFromPath = findExeInCommonDirs([], 'adb.exe', 'adb') || '';
    }
    adbPath = cachedAdbFromPath;
  }
  return { managerPath, adbPath };
}

function findScrcpyPath(adbPath = '') {
  if (cachedScrcpyPath && fs.existsSync(cachedScrcpyPath)) return cachedScrcpyPath;
  const sibling = adbPath ? path.join(path.dirname(adbPath), 'scrcpy.exe') : '';
  const candidates = [
    ...(sibling ? [sibling] : []),
    'C:\\scrcpy\\scrcpy.exe',
    'D:\\scrcpy\\scrcpy.exe',
    'E:\\scrcpy\\scrcpy.exe'
  ];
  cachedScrcpyPath = findExeInCommonDirs(candidates, 'scrcpy.exe', 'scrcpy') || '';
  return cachedScrcpyPath;
}

function runExe(exePath, args = [], timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    execFile(exePath, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || stdout || err.message || 'Command failed').trim();
        return reject(new Error(msg));
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function adbCmd(adbPath, serial, args = [], timeoutMs = 12000) {
  const fullArgs = serial ? ['-s', serial, ...args] : args;
  const { stdout } = await runExe(adbPath, fullArgs, timeoutMs);
  return stdout;
}

async function listMuMuDevices() {
  const { managerPath, adbPath } = findMuMuTools();
  if (!managerPath && !adbPath) {
    return {
      ok: false,
      managerFound: false,
      adbFound: false,
      totalInstances: 0,
      runningCount: 0,
      devices: [],
      instances: [],
      error: 'MuMu Player (MuMuManager.exe / adb.exe) পাওয়া যায়নি।'
    };
  }

  const instances = [];
  if (managerPath) {
    try {
      const { stdout } = await runExe(managerPath, ['info', '-v', 'all'], 10000);
      const parsed = JSON.parse(stdout);
      const entries = (parsed && typeof parsed === 'object' && parsed.index !== undefined)
        ? [parsed]
        : Object.values(parsed || {});
      for (const item of entries) {
        if (!item || typeof item !== 'object') continue;
        instances.push({
          index: String(item.index ?? ''),
          name: String(item.name || `MuMu-${item.index}`),
          androidVersion: String(item.android_version || ''),
          isProcessStarted: !!item.is_process_started,
          isAndroidStarted: !!item.is_android_started,
          playerState: String(item.player_state || ''),
          adbHost: String(item.adb_host_ip || '127.0.0.1'),
          adbPort: Number(item.adb_port || 0)
        });
      }
      instances.sort((a, b) => Number(a.index) - Number(b.index));
    } catch {}
  }

  const connectedSerials = new Set();
  const adbDetailsMap = new Map();
  if (adbPath) {
    for (const inst of instances) {
      if (inst.isProcessStarted && inst.adbPort > 0) {
        const target = `${inst.adbHost}:${inst.adbPort}`;
        await adbCmd(adbPath, null, ['connect', target], 4000).catch(() => {});
      }
    }
    try {
      const devOut = await adbCmd(adbPath, null, ['devices', '-l'], 5000);
      for (const line of devOut.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('List of devices')) continue;
        const parts = trimmed.split(/\s+/);
        if (parts[1] === 'device') {
          const serial = parts[0];
          connectedSerials.add(serial);
          const modelMatch = trimmed.match(/model:([^\s]+)/);
          const prodMatch = trimmed.match(/product:([^\s]+)/);
          adbDetailsMap.set(serial, {
            serial,
            model: (modelMatch?.[1] || prodMatch?.[1] || serial).replace(/_/g, ' ')
          });
        }
      }
    } catch {}
  }

  const devices = [];
  const mumuSerialSet = new Set();
  for (const inst of instances) {
    const serial = inst.adbPort > 0 ? `${inst.adbHost}:${inst.adbPort}` : '';
    if (serial) mumuSerialSet.add(serial);
    const adbReady = !!(serial && connectedSerials.has(serial));
    if (inst.isAndroidStarted || adbReady) {
      devices.push({
        index: inst.index,
        name: inst.name,
        serial,
        isRealDevice: false,
        adbReady,
        isAndroidStarted: inst.isAndroidStarted,
        playerState: inst.playerState,
        androidVersion: inst.androidVersion
      });
    }
  }

  const realDevices = [];
  // Also include any real USB / WiFi Android phones visible via `adb devices -l`
  let usbIdx = 1;
  for (const [serial, meta] of adbDetailsMap.entries()) {
    if (mumuSerialSet.has(serial)) continue;
    if (/^emulator-\d+$/i.test(serial)) continue;
    let androidVer = '';
    try {
      androidVer = (await adbCmd(adbPath, serial, ['shell', 'getprop ro.build.version.release'], 3500)).trim();
    } catch {}
    realDevices.push({
      index: `adb-${usbIdx++}`,
      name: `📱 ${meta.model}`,
      serial,
      isRealDevice: true,
      adbReady: true,
      isAndroidStarted: true,
      playerState: 'connected',
      androidVersion: androidVer
    });
  }

  const runningCount = instances.filter(i => i.isProcessStarted).length;
  const realDeviceCount = realDevices.length;
  const mumuDevices = [...devices];
  const allDevices = [...mumuDevices, ...realDevices];
  return {
    ok: mumuDevices.length > 0 || realDevices.length > 0,
    mumuOk: mumuDevices.length > 0,
    realOk: realDevices.length > 0,
    managerFound: !!managerPath,
    adbFound: !!adbPath,
    managerPath,
    adbPath,
    totalInstances: instances.length,
    runningCount,
    realDeviceCount,
    mumuDevices,
    realDevices,
    devices: allDevices,
    instances,
    error: mumuDevices.length
      ? ''
      : (runningCount > 0
          ? `${runningCount}টি MuMu Player বুট হচ্ছে — কয়েক সেকেন্ড পর আবার Detect দিন।`
          : 'কোনো চালু MuMu Player পাওয়া যায়নি। "Open MuMu" দিয়ে আগে চালু করুন।')
  };
}

async function arrangeMuMuWindows(screenBounds = null) {
  const { managerPath } = findMuMuTools();
  if (!managerPath) return false;
  try {
    const { stdout } = await runExe(managerPath, ['info', '-v', 'all'], 8000);
    const parsed = JSON.parse(stdout);
    const entries = (parsed && typeof parsed === 'object' && parsed.index !== undefined)
      ? [parsed]
      : Object.values(parsed || {});
    const running = entries
      .filter(i => i && i.is_process_started)
      .sort((a, b) => Number(a.index) - Number(b.index));
    if (!running.length) return false;

    const availX = Number(screenBounds?.x) || 0;
    const availY = Number(screenBounds?.y) || 0;
    const availW = Number(screenBounds?.width) || 1536;
    const availH = Number(screenBounds?.height) || 816;
    const count = running.length;
    // Always size windows to at least a 5-slot portrait grid so opening 1, 2, or 3 MuMu windows keeps the exact same slim 9:16 size
    const baseCols = Math.max(5, Math.min(6, entries.length || 5));
    const cols = count <= baseCols ? baseCols : Math.ceil(count / 2);
    const rows = Math.ceil(count / cols);
    const cellW = Math.max(240, Math.floor(availW / cols));
    const maxCellH = Math.floor(availH / rows);
    const idealH = Math.round(cellW * (16 / 9)) + 35;
    const cellH = Math.min(maxCellH, Math.max(420, idealH));

    await Promise.all(running.map((inst, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const px = Math.round(availX + col * cellW);
      const py = Math.round(availY + row * cellH);
      return runExe(managerPath, [
        'control', '-v', String(inst.index), 'layout_window',
        '-px', String(px), '-py', String(py),
        '-sw', String(cellW), '-sh', String(cellH)
      ], 6000).catch(() => {});
    }));
    return true;
  } catch {
    return false;
  }
}

async function launchMuMuInstances(vmIndex = 'all', screenBounds = null, count = 0) {
  const { managerPath } = findMuMuTools();
  if (!managerPath) {
    throw new Error('MuMuManager.exe পাওয়া যায়নি।');
  }
  let targetArg = String(vmIndex || 'all');
  let targetIndexes = [];
  const requestedCount = Math.round(Number(count) || 0);
  if (requestedCount > 0) {
    try {
      const { stdout: infoOut } = await runExe(managerPath, ['info', '-v', 'all'], 8000);
      const parsedInfo = JSON.parse(infoOut);
      const entries = (parsedInfo && typeof parsedInfo === 'object' && parsedInfo.index !== undefined)
        ? [parsedInfo]
        : Object.values(parsedInfo || {});
      const sorted = entries
        .filter(i => i && i.index !== undefined)
        .sort((a, b) => Number(a.index) - Number(b.index));
      const picked = sorted.slice(0, Math.min(requestedCount, sorted.length));
      targetIndexes = picked.map(i => String(i.index));
      const needLaunch = picked.filter(i => !i.is_process_started).map(i => String(i.index));
      if (needLaunch.length) {
        targetArg = needLaunch.join(',');
      } else if (targetIndexes.length) {
        await arrangeMuMuWindows(screenBounds).catch(() => {});
        return { ok: true, alreadyRunning: true, launchedCount: targetIndexes.length, launchedIndices: targetIndexes };
      }
    } catch {}
  }
  const { stdout } = await runExe(managerPath, ['control', '-v', targetArg, 'launch'], 25000);
  await new Promise(r => setTimeout(r, 1500));
  await arrangeMuMuWindows(screenBounds).catch(() => {});
  let parsed = {};
  try { parsed = JSON.parse(stdout); } catch {}
  return {
    ok: true,
    launchedCount: targetIndexes.length || undefined,
    launchedIndices: targetIndexes.length ? targetIndexes : undefined,
    result: parsed
  };
}

async function shutdownMuMuInstances(vmIndex = 'all') {
  const { managerPath } = findMuMuTools();
  if (!managerPath) {
    throw new Error('MuMuManager.exe পাওয়া যায়নি।');
  }
  const { stdout } = await runExe(managerPath, ['control', '-v', String(vmIndex || 'all'), 'shutdown'], 20000);
  let parsed = {};
  try { parsed = JSON.parse(stdout); } catch {}
  return { ok: true, result: parsed };
}

async function launchScrcpyMirrors(targetDevices = null, screenBounds = null) {
  let devs = Array.isArray(targetDevices) ? targetDevices : null;
  let { adbPath } = findMuMuTools();
  if (!devs) {
    const info = await listMuMuDevices();
    devs = info.realDevices || [];
    if (info.adbPath) adbPath = info.adbPath;
  }
  const realDevs = devs.filter(d => d && d.serial && (d.isRealDevice || !String(d.serial).startsWith('127.0.0.1:')));
  if (!realDevs.length) {
    return { ok: false, launchedCount: 0, alreadyOpenCount: 0, error: 'কোনো Real Android Phone (USB / ADB) পাওয়া যায়নি।' };
  }
  const scrcpyPath = findScrcpyPath(adbPath);
  if (!scrcpyPath) {
    return { ok: false, launchedCount: 0, alreadyOpenCount: 0, error: 'scrcpy.exe পাওয়া যায়নি। Downloads বা C:\\scrcpy-তে রাখুন।' };
  }

  let runningCmds = [];
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process -Filter "name=\'scrcpy.exe\'" | Select-Object -ExpandProperty CommandLine'],
      { windowsHide: true, timeout: 4000, encoding: 'utf8' }
    );
    runningCmds = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  } catch {}

  const availX = Number(screenBounds?.x) || 0;
  const availY = Number(screenBounds?.y) || 0;
  const availW = Number(screenBounds?.width) || 1536;
  const availH = Number(screenBounds?.height) || 816;
  const cols = Math.max(4, Math.min(6, realDevs.length <= 4 ? 4 : realDevs.length));
  const cellW = Math.max(260, Math.floor(availW / cols));
  const winH = Math.min(availH - 40, Math.max(520, Math.round(cellW * (18 / 9))));

  let launchedCount = 0;
  let alreadyOpenCount = 0;
  realDevs.forEach((dev, idx) => {
    const serial = String(dev.serial).trim();
    const isAlreadyOpen = runningCmds.some(cmd => cmd.includes(serial)) || (realDevs.length === 1 && runningCmds.length > 0);
    if (isAlreadyOpen) {
      alreadyOpenCount++;
      return;
    }
    const px = Math.round(availX + (idx % cols) * cellW);
    const py = Math.round(availY + Math.floor(idx / cols) * Math.min(winH, Math.floor(availH / 2)));
    const args = [
      '-s', serial,
      '--no-audio',
      '--window-title', `${dev.name || 'Phone'} (${serial})`,
      '--window-x', String(px),
      '--window-y', String(py),
      '--window-height', String(winH)
    ];
    try {
      const child = spawn(scrcpyPath, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        cwd: path.dirname(scrcpyPath),
        env: adbPath ? { ...process.env, ADB: adbPath } : process.env
      });
      child.unref();
      launchedCount++;
    } catch {}
  });

  if (launchedCount > 0) {
    await new Promise(r => setTimeout(r, 1200));
  }
  return { ok: true, launchedCount, alreadyOpenCount, scrcpyPath };
}

function decodeXmlEntities(str = '') {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function parseUiXmlNodes(xml = '') {
  const nodes = [];
  const nodeRegex = /<node\s+([^>]+?)\/?>/g;
  const attrRegex = /([a-zA-Z0-9_:-]+)="([^"]*)"/g;
  let m;
  while ((m = nodeRegex.exec(xml)) !== null) {
    const attrs = {};
    let am;
    attrRegex.lastIndex = 0;
    while ((am = attrRegex.exec(m[1])) !== null) {
      attrs[am[1]] = decodeXmlEntities(am[2]);
    }
    const bm = String(attrs.bounds || '').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    if (!bm) continue;
    const x1 = Number(bm[1]);
    const y1 = Number(bm[2]);
    const x2 = Number(bm[3]);
    const y2 = Number(bm[4]);
    const w = x2 - x1;
    const h = y2 - y1;
    if (w <= 0 || h <= 0) continue;
    nodes.push({
      text: attrs.text || '',
      desc: attrs['content-desc'] || '',
      hint: attrs.hint || '',
      cls: attrs.class || '',
      resId: attrs['resource-id'] || '',
      pkg: attrs.package || '',
      clickable: attrs.clickable === 'true',
      enabled: attrs.enabled !== 'false',
      checked: attrs.checked === 'true',
      bounds: { x1, y1, x2, y2, w, h, cx: Math.round((x1 + x2) / 2), cy: Math.round((y1 + y2) / 2) }
    });
  }
  return nodes;
}

function getAllTextLower(nodes = []) {
  return nodes
    .map(n => `${n.text} ${n.desc}`.trim())
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
}

function isMuMuCheckpointText(lower = '') {
  const t = String(lower || '').toLowerCase();
  if (!t) return false;
  // Never misclassify the SMS/WhatsApp OTP confirmation prompt ("To confirm your account, enter the 5-digit code...")
  const isOtpPrompt =
    t.includes('enter the confirmation code') ||
    t.includes('enter the 5-digit') ||
    t.includes('enter the 6-digit') ||
    (t.includes('confirmation code') && t.includes("i didn't receive the code"));
  if (
    isOtpPrompt &&
    !t.includes("confirm you're human") &&
    !t.includes("confirm that you're human") &&
    !t.includes('we suspended your account') &&
    !t.includes('your account has been suspended') &&
    !t.includes('your account has been disabled')
  ) {
    return false;
  }
  return (
    isCheckpointState('', t) ||
    t.includes('help us confirm') ||
    t.includes('suspended') ||
    t.includes('disabled') ||
    t.includes("you can't use facebook") ||
    t.includes('captcha') ||
    t.includes('enter the characters') ||
    /\bcheckpoint\b/i.test(t)
  );
}

function findBestNode(nodes, {
  exactTexts = [],
  partialTexts = [],
  classes = [],
  resIdIncludes = [],
  minY = 0,
  maxY = 99999,
  minW = 0
} = {}) {
  const matches = [];
  for (const n of nodes) {
    if (!n.enabled) continue;
    if (n.bounds.cy < minY || n.bounds.cy > maxY) continue;
    if (minW > 0 && n.bounds.w < minW) continue;
    if (classes.length && !classes.some(c => n.cls.includes(c))) continue;
    if (resIdIncludes.length && !resIdIncludes.some(r => n.resId.includes(r))) continue;

    if (exactTexts.length || partialTexts.length) {
      const cands = [n.text, n.desc, n.hint]
        .map(s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase())
        .filter(Boolean);
      let rank = -1;
      for (const c of cands) {
        if (exactTexts.some(t => c === t)) {
          rank = 0;
          break;
        }
      }
      if (rank === -1 && partialTexts.length) {
        for (const c of cands) {
          if (partialTexts.some(t => c.includes(t))) {
            rank = 1;
            break;
          }
        }
      }
      if (rank === -1) continue;
      matches.push({ node: n, rank, area: n.bounds.w * n.bounds.h });
    } else {
      matches.push({ node: n, rank: 0, area: n.bounds.w * n.bounds.h });
    }
  }
  if (!matches.length) return null;
  matches.sort((a, b) => (a.rank - b.rank) || (a.area - b.area));
  return matches[0].node;
}

function escapeAdbInputText(str) {
  return String(str || '').replace(/([\\"`$&|;<>(){}[\]!*?~'#])/g, '\\$1').replace(/ /g, '%s');
}

function isMuMuNetworkErrorText(lower = '') {
  const t = String(lower || '').toLowerCase();
  if (!t) return false;
  return (
    t.includes('webpage not available') ||
    t.includes('web page not available') ||
    t.includes('err_proxy_') ||
    t.includes('err_tunnel_') ||
    t.includes('err_connection_') ||
    t.includes('err_name_not_resolved') ||
    t.includes('err_timed_out') ||
    t.includes('this site can’t be reached') ||
    t.includes("this site can't be reached")
  );
}

function getWebViewportBounds(nodes = []) {
  const topBtn = findBestNode(nodes, { resIdIncludes: ['btnClear', 'btnCookie', 'btnRefresh', 'btnMenu'] });
  const botBtn = findBestNode(nodes, { resIdIncludes: ['btnCopyId', 'btnSaveCookies', 'btnSaveText'] });
  const contentMinY = topBtn ? (topBtn.bounds.y2 + 4) : 250;
  const contentMaxY = botBtn ? (botBtn.bounds.y1 - 4) : 2140;
  const signMinY = Math.round(contentMinY + Math.max(200, (contentMaxY - contentMinY) * 0.22));
  return { contentMinY, contentMaxY, signMinY };
}

async function scrollWebViewDown(adbPath, serial, dispId, nodes = []) {
  const { contentMinY, contentMaxY } = getWebViewportBounds(nodes);
  const rootW = nodes[0]?.bounds?.x2 || 900;
  const midX = Math.round(rootW * 0.5);
  const yStart = Math.round(contentMinY + (contentMaxY - contentMinY) * 0.72);
  const yEnd = Math.round(contentMinY + (contentMaxY - contentMinY) * 0.28);
  const pfx = dispCmdPrefix(dispId);
  await adbCmd(adbPath, serial, ['shell', `input ${pfx}swipe ${midX} ${yStart} ${midX} ${yEnd} 250`], 5000).catch(() => {});
  await new Promise(r => setTimeout(r, 550));
}

async function dismissMuMuCookieBanner(adbPath, serial, dispId, nodes = [], lower = '', log = null) {
  const t = String(lower || '').toLowerCase();
  if (!t) return false;
  if (t.includes('enter the confirmation code') || t.includes('enter the 5-digit')) return false;

  const { contentMinY, contentMaxY } = getWebViewportBounds(nodes);
  const explicitCookieExact = [
    'allow all cookies',
    'allow essential and optional cookies',
    'accept all cookies',
    'accept all',
    'allow cookies',
    'decline optional cookies',
    'only allow essential cookies',
    'use free of charge'
  ];

  let btn = findBestNode(nodes, { exactTexts: explicitCookieExact, minY: contentMinY, maxY: contentMaxY })
    || findBestNode(nodes, { partialTexts: ['allow all cookies', 'allow essential and optional cookies', 'accept all cookies'], minY: contentMinY, maxY: contentMaxY });

  const hasCookieScreen = !btn && (
    t.includes('allow the use of cookies') ||
    t.includes('use of cookies') ||
    t.includes('cookies from facebook') ||
    t.includes('cookies from meta') ||
    t.includes('essential and optional cookies') ||
    t.includes('free of charge with ads') ||
    t.includes('subscribe to use without ads')
  );

  if (hasCookieScreen) {
    await scrollWebViewDown(adbPath, serial, dispId, nodes);
    const afterNodes = await dumpMuMuUiNodes(adbPath, serial, 0).catch(() => []);
    const afterBounds = getWebViewportBounds(afterNodes);
    btn = findBestNode(afterNodes, { exactTexts: explicitCookieExact, minY: afterBounds.contentMinY, maxY: afterBounds.contentMaxY })
      || findBestNode(afterNodes, { classes: ['Button'], exactTexts: ['continue', 'allow', 'accept', 'ok'], minY: afterBounds.contentMinY, maxY: afterBounds.contentMaxY })
      || findBestNode(afterNodes, { partialTexts: ['allow all cookies', 'essential and optional', 'accept all'], minY: afterBounds.contentMinY, maxY: afterBounds.contentMaxY });
  }

  if (btn) {
    await tapMuMuNode(adbPath, serial, dispId, btn);
    if (log) log(`🍪 Cookie consent: tapped "${btn.text || btn.desc || 'Allow cookies'}"...`);
    await new Promise(r => setTimeout(r, 1200));
    return true;
  }
  return false;
}

function dispCmdPrefix(dispId) {
  return (dispId && String(dispId) !== '0') ? `-d ${dispId} ` : '';
}

async function detectFbxDisplayId(adbPath, serial, isRealDevice = false) {
  try {
    const out = await adbCmd(adbPath, serial, ['shell', 'dumpsys activity activities | grep -E "Display #|com\\.fbx\\.create"'], 6000);
    let curDisp = '0';
    for (const line of out.split(/\r?\n/)) {
      const dm = line.match(/Display #(\d+)/);
      if (dm) curDisp = dm[1];
      if (line.includes('com.fbx.create')) return curDisp;
    }
  } catch {}
  return isRealDevice ? '0' : '2';
}

async function dumpMuMuUiNodes(adbPath, serial, retries = 1) {
  const safeSerial = String(serial || 'dev').replace(/[^a-zA-Z0-9_-]/g, '_');
  const remotePath = `/sdcard/_mu_ui_${safeSerial}.xml`;
  for (let i = 0; i <= retries; i++) {
    // Run uiautomator dump separately from cat because Android 15 may exit with segfault right after writing the XML
    await adbCmd(adbPath, serial, ['shell', `uiautomator dump ${remotePath}`], 10000).catch(() => {});
    const raw = await adbCmd(adbPath, serial, ['shell', `cat ${remotePath}; rm -f ${remotePath}`], 6000).catch(() => '');
    const parsed = parseUiXmlNodes(raw);
    if (parsed.length > 0 || i === retries) return parsed;
    await new Promise(r => setTimeout(r, 300));
  }
  return [];
}

async function tapMuMuXY(adbPath, serial, dispId, x, y) {
  const jx = Math.floor(Math.random() * 5) - 2;
  const jy = Math.floor(Math.random() * 5) - 2;
  const pfx = dispCmdPrefix(dispId);
  await adbCmd(adbPath, serial, ['shell', `input ${pfx}tap ${Math.round(x + jx)} ${Math.round(y + jy)}`], 8000);
}

async function tapMuMuNode(adbPath, serial, dispId, node) {
  if (!node) return false;
  await tapMuMuXY(adbPath, serial, dispId, node.bounds.cx, node.bounds.cy);
  return true;
}

async function hideSoftKeyboardIfShown(adbPath, serial, dispId) {
  try {
    const out = await adbCmd(adbPath, serial, ['shell', 'dumpsys input_method | grep -E "mInputShown=true"'], 4000).catch(() => '');
    if (out.includes('mInputShown=true')) {
      const pfx = dispCmdPrefix(dispId);
      await adbCmd(adbPath, serial, ['shell', `input ${pfx}keyevent 4`], 4000).catch(() => {});
      await new Promise(r => setTimeout(r, 400));
      return true;
    }
  } catch {}
  return false;
}

async function typeMuMuField(adbPath, serial, dispId, node, value, postDelayMs = 250, { chunked = true } = {}) {
  if (!node || value === undefined || value === null) return false;
  const raw = String(value);
  const pfx = dispCmdPrefix(dispId);
  let typeSteps = `input ${pfx}text ""`;
  if (raw.length > 0) {
    if (!chunked && /^\+?\d+$/.test(raw) && raw.length > 6) {
      // Keep first 5 digits below FBX Create's >=7 auto-Next watcher, let IME settle, then flush tail with zero pause
      const head = raw.slice(0, 5);
      const tail = raw.slice(5);
      typeSteps = `input ${pfx}text ${escapeAdbInputText(head)} && sleep 0.05 && input ${pfx}text ${escapeAdbInputText(tail)}`;
    } else if (!chunked) {
      typeSteps = `input ${pfx}text ${escapeAdbInputText(raw)}`;
    } else {
      const chunks = [];
      for (let i = 0; i < raw.length; i += 3) {
        chunks.push(raw.slice(i, i + 3));
      }
      typeSteps = chunks.map(c => `input ${pfx}text ${escapeAdbInputText(c)}`).join(' && sleep 0.10 && ');
    }
  }
  await adbCmd(adbPath, serial, [
    'shell',
    `input ${pfx}tap ${node.bounds.cx} ${node.bounds.cy} && sleep 0.45 && ${typeSteps}`
  ], 15000);
  if (postDelayMs > 0) await new Promise(r => setTimeout(r, postDelayMs));
  return true;
}

async function clearMuMuEditText(adbPath, serial, dispId, node, backspaces = 18) {
  if (!node) return false;
  const pfx = dispCmdPrefix(dispId);
  const rx = Math.max(node.bounds.cx, Math.round(node.bounds.x2 - Math.min(24, node.bounds.w * 0.1)));
  const count = Math.max(8, Number(backspaces) || 18);
  await adbCmd(adbPath, serial, [
    'shell',
    `input ${pfx}tap ${rx} ${node.bounds.cy} && sleep 0.25 && input ${pfx}keyevent 123 && i=0; while [ $i -lt ${count} ]; do input ${pfx}keyevent 67; i=$((i+1)); done`
  ], 15000).catch(() => {});
  await new Promise(r => setTimeout(r, 200));
  return true;
}

function hasMovedPastMuMuScreen(lower = '', screenType = '') {
  const l = String(lower || '').toLowerCase();
  if (!screenType || !l) return false;
  const isPostSignup = (
    l.includes('log in with one tap') ||
    l.includes('save your login info') ||
    l.includes('confirm your mobile number') ||
    l.includes('choose how you want to confirm') ||
    l.includes('enter the confirmation code') ||
    l.includes('confirmation code') ||
    l.includes('enter the 5-digit') ||
    isMuMuCheckpointText(l)
  );
  if (screenType === 'phone') {
    return (
      isPostSignup ||
      l.includes('choose a password') ||
      l.includes('create a password') ||
      l.includes('new password') ||
      l.includes("what's your gender") ||
      (l.includes('female') && l.includes('male'))
    );
  }
  if (screenType === 'password') {
    return isPostSignup || l.includes('enter your phone number');
  }
  if (screenType === 'otp') {
    return (
      l.includes('turn on notifications') ||
      l.includes('add a profile picture') ||
      l.includes('find friends') ||
      l.includes("what's on your mind") ||
      l.includes('save your login info') ||
      l.includes('log in with one tap') ||
      isMuMuCheckpointText(l)
    );
  }
  return false;
}

async function typeAndVerifyMuMuField(adbPath, serial, dispId, node, value, { mode = 'digits', screenType = '', postDelayMs = 300, maxAttempts = 3, log = null } = {}) {
  const expectedStr = String(value || '');
  const expectedDigits = expectedStr.replace(/\D+/g, '');
  const pfx = dispCmdPrefix(dispId);
  const placeholders = new Set(['phone number', 'mobile number', 'new password', 'password', 'confirmation code', 'code']);
  const isDigitsMode = mode === 'digits';
  const useChunked = !isDigitsMode;

  const preRaw = String(node?.text || '').trim();
  const preIsPlaceholder = !preRaw || placeholders.has(preRaw.toLowerCase());
  if (!preIsPlaceholder) {
    const preCmp = isDigitsMode ? preRaw.replace(/\D+/g, '') : preRaw;
    const targetCmp = isDigitsMode ? expectedDigits : expectedStr;
    if (preCmp === targetCmp) {
      return { verified: true, actual: preCmp, nodes: [], editNode: node };
    }
    await clearMuMuEditText(adbPath, serial, dispId, node, Math.max(18, preRaw.length + 6));
  }

  await typeMuMuField(adbPath, serial, dispId, node, expectedStr, postDelayMs, { chunked: useChunked });

  let latestNodes = [];
  let latestEdit = node;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    latestNodes = await dumpMuMuUiNodes(adbPath, serial, 1).catch(() => []);
    if (!latestNodes.length) {
      await new Promise(r => setTimeout(r, 450));
      continue;
    }
    const latestLower = getAllTextLower(latestNodes);
    if (screenType && hasMovedPastMuMuScreen(latestLower, screenType)) {
      return { verified: true, screenChanged: true, nodes: latestNodes, editNode: null };
    }
    const { contentMinY, contentMaxY } = getWebViewportBounds(latestNodes);
    const editNode = findBestNode(latestNodes, { classes: ['EditText'], minY: contentMinY, maxY: contentMaxY })
      || findBestNode(latestNodes, { classes: ['EditText'] });
    if (!editNode) {
      // Wait briefly if WebView child hierarchy is still settling while soft keyboard animates
      await new Promise(r => setTimeout(r, 450));
      continue;
    }
    latestEdit = editNode;
    const rawActual = String(editNode.text || '').trim();
    const isPlaceholder = !rawActual || placeholders.has(rawActual.toLowerCase());
    const isMasked = !isDigitsMode && /^[•*]+$/.test(rawActual);
    const expectedCmp = isDigitsMode ? expectedDigits : expectedStr;
    const actualCmp = isPlaceholder ? '' : (isDigitsMode ? rawActual.replace(/\D+/g, '') : rawActual);
    const isComplete = isDigitsMode
      ? actualCmp === expectedCmp
      : (!isPlaceholder && rawActual.length >= expectedStr.length && (isMasked || rawActual === expectedStr));

    if (isComplete) {
      return { verified: true, actual: actualCmp, nodes: latestNodes, editNode };
    }
    if (log && isDigitsMode) {
      log(`⚠️ Field truncated/mismatch (got "${actualCmp || 'empty'}", need "${expectedCmp}") — auto-fixing (${attempt}/${maxAttempts})...`);
    }
    if (attempt >= maxAttempts) {
      return { verified: false, actual: actualCmp, nodes: latestNodes, editNode };
    }

    const canAppendTail = !isMasked && actualCmp.length > 0 && expectedCmp.startsWith(actualCmp);
    if (canAppendTail) {
      const tail = expectedCmp.slice(actualCmp.length);
      const rx = Math.max(editNode.bounds.cx, Math.round(editNode.bounds.x2 - Math.min(24, editNode.bounds.w * 0.1)));
      let appendInputCmd = `input ${pfx}text ${escapeAdbInputText(tail)}`;
      if (useChunked && tail.length > 3) {
        const tailChunks = [];
        for (let i = 0; i < tail.length; i += 3) tailChunks.push(tail.slice(i, i + 3));
        appendInputCmd = tailChunks.map(c => `input ${pfx}text ${escapeAdbInputText(c)}`).join(' && sleep 0.10 && ');
      }
      const appendCmd = `input ${pfx}tap ${rx} ${editNode.bounds.cy} && sleep 0.30 && input ${pfx}keyevent 123 && sleep 0.08 && ${appendInputCmd}`;
      await adbCmd(adbPath, serial, ['shell', appendCmd], 15000).catch(() => {});
      await new Promise(r => setTimeout(r, Math.max(250, postDelayMs)));
    } else {
      if (!isPlaceholder && rawActual.length > 0) {
        await clearMuMuEditText(adbPath, serial, dispId, editNode, Math.max(18, rawActual.length + 6));
      }
      await typeMuMuField(adbPath, serial, dispId, editNode, expectedStr, postDelayMs, { chunked: useChunked });
    }
  }
  return { verified: false, actual: '', nodes: latestNodes, editNode: latestEdit };
}

function readWinClipboard() {
  try {
    const { clipboard } = require('electron');
    if (clipboard && typeof clipboard.readText === 'function') {
      return String(clipboard.readText() || '').trim();
    }
  } catch {}
  try {
    return execFileSync('powershell', ['-NoProfile', '-Command', '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Raw'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3000
    }).trim();
  } catch {
    return '';
  }
}

let clipboardMutex = Promise.resolve();
function withClipboardLock(fn) {
  const run = clipboardMutex.then(fn, fn);
  clipboardMutex = run.catch(() => {});
  return run;
}

async function grabFbxUidAndCookies(adbPath, serial, dispId, nodes = [], isRealDevice = false, { uidOnly = false } = {}) {
  return withClipboardLock(async () => {
    const pfx = dispCmdPrefix(dispId);
    let prevClip = readWinClipboard();
    let uid = '';
    let cookies = '';

    const copyIdBtn = findBestNode(nodes, { resIdIncludes: ['btnCopyId'], exactTexts: ['copy id'] });
    const cidX = copyIdBtn ? copyIdBtn.bounds.cx : 407;
    const cidY = copyIdBtn ? copyIdBtn.bounds.cy : 1536;
    await adbCmd(adbPath, serial, ['shell', `input ${pfx}tap ${cidX} ${cidY}`], 6000).catch(() => {});
    for (let i = 0; i < 10; i++) {
      await new Promise(r => setTimeout(r, 220));
      const c = readWinClipboard();
      if (c && c !== prevClip && /^\d{10,18}$/.test(c)) {
        uid = c;
        prevClip = c;
        break;
      }
    }

    if (uidOnly) {
      return { uid, cookies: '' };
    }

    const cookieBtn = findBestNode(nodes, { resIdIncludes: ['btnCookie'], exactTexts: ['cookies'] });
    const ckX = cookieBtn ? cookieBtn.bounds.cx : 394;
    const ckY = cookieBtn ? cookieBtn.bounds.cy : 188;
    await adbCmd(adbPath, serial, ['shell', `input ${pfx}tap ${ckX} ${ckY}`], 6000).catch(() => {});
    for (let i = 0; i < 12; i++) {
      await new Promise(r => setTimeout(r, 220));
      const c = readWinClipboard();
      if (c && c !== prevClip && c.includes('=') && (c.includes('c_user=') || c.includes('datr=') || c.includes('xs='))) {
        cookies = c;
        prevClip = c;
        break;
      }
    }

    // Fallback for real USB Android phones when scrcpy clipboard sync is closed/inactive:
    // paste Android clipboard into FBX Create Menu's Load URL input box and read via UI XML
    if (!cookies && isRealDevice) {
      try {
        const menuBtn = findBestNode(nodes, { resIdIncludes: ['btnMenu'], exactTexts: ['menu'] });
        if (menuBtn) {
          await tapMuMuNode(adbPath, serial, dispId, menuBtn);
          await new Promise(r => setTimeout(r, 650));
          const mNodes = await dumpMuMuUiNodes(adbPath, serial, 0);
          const urlInput = findBestNode(mNodes, { classes: ['EditText'] });
          if (urlInput) {
            await tapMuMuNode(adbPath, serial, dispId, urlInput);
            await new Promise(r => setTimeout(r, 250));
            await adbCmd(adbPath, serial, ['shell', `input ${pfx}keyevent 279`], 5000).catch(() => {});
            await new Promise(r => setTimeout(r, 350));
            const pNodes = await dumpMuMuUiNodes(adbPath, serial, 0);
            const pastedEdit = findBestNode(pNodes, { classes: ['EditText'] });
            const pastedVal = String(pastedEdit?.text || '').trim();
            if (pastedVal.includes('=') && (pastedVal.includes('c_user=') || pastedVal.includes('datr=') || pastedVal.includes('xs='))) {
              cookies = pastedVal;
            }
          }
          await adbCmd(adbPath, serial, ['shell', `input ${pfx}keyevent 4`], 4000).catch(() => {});
        }
      } catch {}
    }

    if (!uid && cookies) {
      const m = cookies.match(/(?:^|;\s*)c_user=(\d+)/);
      if (m) uid = m[1];
    }
    return { uid, cookies };
  });
}

async function clearFbxWeb(adbPath, serial, dispId, nodes = []) {
  const pfx = dispCmdPrefix(dispId);
  const clearBtn = findBestNode(nodes, { resIdIncludes: ['btnClear'], exactTexts: ['clear web'] });
  const cx = clearBtn ? clearBtn.bounds.cx : 244;
  const cy = clearBtn ? clearBtn.bounds.cy : 188;
  await adbCmd(adbPath, serial, ['shell', `input ${pfx}tap ${cx} ${cy}`], 8000).catch(() => {});
  await new Promise(r => setTimeout(r, 1500));
}

async function runSingleMuMuAccount(job, item, device, deps) {
  const {
    generateRandomPassword,
    resolveTargetGender,
    parsedProxy = null,
    stickySessionsEnabled = false,
    applyProxyStickySession = null,
    waitIfPaused,
    pauseFbCreatorJob,
    saveAndSyncCreatorReport,
    isTemporaryIpBlockText,
    isFeatureLimitText,
    logJob
  } = deps;

  const { adbPath } = findMuMuTools();
  const serial = device?.serial || '';
  const isRealDevice = !!device?.isRealDevice;
  const devName = device?.name || serial;
  const cleanPhone = String(item.phone || '').trim();
  const useRandomPass = job.payload?.randomPassword === true;
  const cleanPassword = useRandomPass
    ? String((typeof generateRandomPassword === 'function' ? generateRandomPassword() : '') || job.payload?.password || '').trim()
    : String(job.payload?.password || '').trim();
  if (cleanPassword) item.password = cleanPassword;
  const sheetUrl = String(job.payload?.sheetUrl || '').trim();
  const prefix = job.total > 1 ? `[#${item.index}] ` : '';
  const log = (msg) => logJob(job, `${prefix}[${devName}] ${msg}`);
  let reportEntrySaved = false;
  let otpSubmitted = false;
  let dispId = isRealDevice ? '0' : '2';
  let activeBridge = null;
  let activeReversePort = 0;

  const checkStopOrPause = async () => {
    await waitIfPaused(job);
    if (job.stopRequested || job.controller.signal.aborted) {
      throw new Error('Cancelled by user');
    }
  };

  try {
    if (!adbPath || !serial) {
      throw new Error('ADB ডিভাইস (MuMu / Real Phone) পাওয়া যায়নি।');
    }
    item.state = 'running';
    const uniqueTag = crypto.randomBytes(3).toString('hex');
    const cleanTag = devName.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'device';
    item.profileName = isRealDevice ? `adb-${cleanTag}-${uniqueTag}` : `mumu-${cleanTag}-${uniqueTag}`;
    item.femaleName = isRealDevice ? `Phone (${devName})` : `MuMu (${devName})`;

    await checkStopOrPause();

    // 1. Launch FBX Create (mute media & kill MuMu store only on emulator; wake screen on real phone)
    if (isRealDevice) {
      await adbCmd(adbPath, serial, [
        'shell',
        'input keyevent 224 >/dev/null 2>&1; am start -n com.fbx.create/.MainActivity'
      ], 10000).catch(() => {});
    } else {
      await adbCmd(adbPath, serial, [
        'shell',
        'cmd media_session volume --stream 3 --set 0 >/dev/null 2>&1; media volume --stream 3 --set 0 >/dev/null 2>&1; am force-stop com.mumu.store >/dev/null 2>&1; am start -n com.fbx.create/.MainActivity'
      ], 10000).catch(() => {});
    }
    await new Promise(r => setTimeout(r, 1100));
    dispId = await detectFbxDisplayId(adbPath, serial, isRealDevice);

    // 1.5 Route per-account Sticky / Individual Proxy via local bridge + adb reverse BEFORE Menu -> Limited
    if (parsedProxy) {
      const itemProxy = (stickySessionsEnabled && typeof applyProxyStickySession === 'function')
        ? applyProxyStickySession(parsedProxy, `fb${item.index}x${crypto.randomBytes(3).toString('hex')}`)
        : parsedProxy;
      activeBridge = await createProxyBridge(itemProxy);
      if (!activeBridge || !activeBridge.port) {
        throw new Error('Could not start local proxy bridge for ADB device.');
      }
      activeReversePort = activeBridge.port;
      await adbCmd(adbPath, serial, ['reverse', `tcp:${activeReversePort}`, `tcp:${activeReversePort}`], 6000);
      await adbCmd(adbPath, serial, ['shell', `settings put global http_proxy 127.0.0.1:${activeReversePort}`], 6000);
      if (stickySessionsEnabled && itemProxy.username && itemProxy.username !== parsedProxy.username) {
        log(`🔒 Dedicated Sticky Proxy Routed: ${itemProxy.username} (127.0.0.1:${activeReversePort})`);
      } else {
        log(`🔒 Proxy Routed: ${itemProxy.scheme}://${itemProxy.host}:${itemProxy.port} (127.0.0.1:${activeReversePort})`);
      }
      await new Promise(r => setTimeout(r, 500));
    } else {
      const curProxy = await adbCmd(adbPath, serial, ['shell', 'settings get global http_proxy'], 4000).catch(() => '');
      if (/^127\.0\.0\.1:\d+/.test(curProxy.trim())) {
        await adbCmd(adbPath, serial, ['shell', 'settings put global http_proxy :0'], 4000).catch(() => {});
      }
    }

    let nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
    let lower = getAllTextLower(nodes);

    // Clear leftover page if not already on fresh login/signup page
    if (lower && !lower.includes('log in or sign up') && !lower.includes('create new account')) {
      log('🧹 Clearing previous FBX Create session...');
      await clearFbxWeb(adbPath, serial, dispId, nodes);
      nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
      lower = getAllTextLower(nodes);
    }

    // 2. Open Menu -> tap Limited
    log('📱 Opening FBX Create Menu → Limited...');
    let menuOpened = false;
    for (let mTry = 0; mTry < 3; mTry++) {
      await checkStopOrPause();
      const menuBtn = findBestNode(nodes, { resIdIncludes: ['btnMenu'], exactTexts: ['menu'] });
      if (menuBtn) {
        await tapMuMuNode(adbPath, serial, dispId, menuBtn);
      } else {
        const rootW = nodes[0]?.bounds?.x2 || 900;
        await tapMuMuXY(adbPath, serial, dispId, Math.round(rootW * 0.90), 72);
      }
      await new Promise(r => setTimeout(r, 650));
      nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
      if (findBestNode(nodes, { resIdIncludes: ['btnLimited'], exactTexts: ['limited'] })) {
        menuOpened = true;
        break;
      }
    }
    if (!menuOpened) {
      throw new Error('Could not open FBX Create Menu.');
    }

    const limitedBtn = findBestNode(nodes, { resIdIncludes: ['btnLimited'], exactTexts: ['limited'] });
    await tapMuMuNode(adbPath, serial, dispId, limitedBtn);
    log('⏳ Waiting for FBX Create AutoFill (Name → Age)...');
    await new Promise(r => setTimeout(r, 3200));

    // 3. Wait for FBX Create AutoFill -> Age Next -> OK dialog -> Phone screen
    let ageNextDone = false;
    let ageOkDone = false;
    let phoneReady = false;
    let dobStallCount = 0;
    const prepDeadline = Date.now() + 55000;

    while (Date.now() < prepDeadline) {
      await checkStopOrPause();
      nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
      lower = getAllTextLower(nodes);
      const { contentMinY, contentMaxY } = getWebViewportBounds(nodes);

      if (isMuMuNetworkErrorText(lower)) {
        item.failStage = 'Proxy / Network';
        throw new Error('Proxy / Network connection error while loading Facebook signup.');
      }
      if (await dismissMuMuCookieBanner(adbPath, serial, dispId, nodes, lower, log)) {
        continue;
      }
      if (isTemporaryIpBlockText(lower)) {
        log('🚨 Facebook IP Block detected ("You\'re Temporarily Blocked")!');
        if (!parsedProxy) {
          pauseFbCreatorJob(job.id, { autoReason: 'You\'re Temporarily Blocked (going too fast).', phone: cleanPhone });
          return 'auto_pause_requeue';
        }
        throw new Error('Proxy IP temporarily blocked ("You\'re Temporarily Blocked").');
      }
      if (isFeatureLimitText(lower)) {
        const okLim = findBestNode(nodes, { classes: ['Button', 'View', 'TextView'], exactTexts: ['ok', 'got it'], minY: contentMinY, maxY: contentMaxY });
        if (okLim) await tapMuMuNode(adbPath, serial, dispId, okLim);
        throw new Error('Rate limited ("We limit how often you can post, comment or do other things...").');
      }

      if (lower.includes('enter your phone number') || lower.includes('mobile number') || lower.includes('choose a password') || lower.includes("what's your gender")) {
        phoneReady = true;
        break;
      }

      if (lower.includes('setting your date of birth') && !ageOkDone) {
        const okBtn = findBestNode(nodes, { exactTexts: ['ok'], minY: contentMinY, maxY: contentMaxY });
        if (okBtn) {
          await tapMuMuNode(adbPath, serial, dispId, okBtn);
          ageOkDone = true;
          log('✅ Confirmed DOB dialog ("OK")...');
          await new Promise(r => setTimeout(r, 1100));
          continue;
        }
      }

      if (lower.includes('how old are you') && !ageNextDone) {
        const ageEdit = findBestNode(nodes, { classes: ['EditText'], minY: contentMinY, maxY: contentMaxY });
        let ageVal = (ageEdit?.text || '').trim();
        if (ageEdit && !ageVal) {
          // Wait briefly for FBX Create JS to fill Age; if still empty after ~4s, fill random age
          if (dobStallCount >= 3) {
            const rndAge = String(35 + Math.floor(Math.random() * 11));
            await typeMuMuField(adbPath, serial, dispId, ageEdit, rndAge, 250);
            ageVal = rndAge;
            nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
            lower = getAllTextLower(nodes);
            if (!lower.includes('how old are you')) continue;
          } else {
            dobStallCount++;
            await new Promise(r => setTimeout(r, 1000));
            continue;
          }
        }
        const { contentMinY: aMinY, contentMaxY: aMaxY } = getWebViewportBounds(nodes);
        const nextBtn = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue'], minY: aMinY, maxY: aMaxY })
          || findBestNode(nodes, { exactTexts: ['next', 'continue'], minY: aMinY, maxY: aMaxY });
        if (nextBtn) {
          await tapMuMuNode(adbPath, serial, dispId, nextBtn);
          ageNextDone = true;
          log(`✅ Age (${ageVal || 'filled'}) → tapped "Next"...`);
          await new Promise(r => setTimeout(r, 1400));
          continue;
        }
      }

      if (lower.includes("what's your date of birth") && !lower.includes('how old are you')) {
        dobStallCount++;
        if (dobStallCount >= 6) {
          const nextBtn = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue'], minY: contentMinY, maxY: contentMaxY });
          if (nextBtn) {
            await tapMuMuNode(adbPath, serial, dispId, nextBtn);
            await new Promise(r => setTimeout(r, 650));
          }
        }
      }

      await new Promise(r => setTimeout(r, 900));
    }

    if (!phoneReady) {
      throw new Error('Timed out waiting for Phone step after Limited AutoFill.');
    }

    // 4. Phone -> Optional Gender (auto-skipped if FBX Create already filled) -> Password -> Sign up
    let retriedTruncatedPhone = false;
    const runSignupFormLoop = async ({ initialPhoneDone = !cleanPhone } = {}) => {
      let phoneDone = initialPhoneDone;
      let phoneTypedThisStep = initialPhoneDone;
      let genderWaitedOnce = false;
      let genderDone = false;
      let passDone = !cleanPassword;
      let signUpClicked = false;

      for (let step = 0; step < 18; step++) {
      await checkStopOrPause();
      nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
      lower = getAllTextLower(nodes);
      const { contentMinY, contentMaxY, signMinY } = getWebViewportBounds(nodes);

      // FBX Create may auto-submit Sign up right after Password is typed — advance directly to Step 5 if already past Sign up
      if (
        lower.includes('log in with one tap') ||
        lower.includes('save your login info') ||
        lower.includes('confirm your mobile number') ||
        lower.includes('choose how you want to confirm') ||
        lower.includes('enter the confirmation code') ||
        lower.includes('enter the 5-digit') ||
        isMuMuCheckpointText(lower)
      ) {
        signUpClicked = true;
        break;
      }

      if (isMuMuNetworkErrorText(lower)) {
        item.failStage = 'Proxy / Network';
        throw new Error('Proxy / Network connection error during signup form.');
      }
      if (await dismissMuMuCookieBanner(adbPath, serial, dispId, nodes, lower, log)) {
        continue;
      }
      if (isTemporaryIpBlockText(lower)) {
        log('🚨 Facebook IP Block detected ("You\'re Temporarily Blocked")!');
        if (!parsedProxy) {
          pauseFbCreatorJob(job.id, { autoReason: 'You\'re Temporarily Blocked (going too fast).', phone: cleanPhone });
          return 'auto_pause_requeue';
        }
        throw new Error('Proxy IP temporarily blocked ("You\'re Temporarily Blocked").');
      }
      if (isFeatureLimitText(lower)) {
        const okLim = findBestNode(nodes, { exactTexts: ['ok', 'got it'], minY: contentMinY, maxY: contentMaxY });
        if (okLim) await tapMuMuNode(adbPath, serial, dispId, okLim);
        throw new Error('Rate limited ("We limit how often you can post, comment or do other things...").');
      }

      const phoneNotice = lower.match(/(recently used[^\n.]{0,45}|please enter a valid[^\n.]{0,50}|already in use[^\n.]{0,45}|already registered[^\n.]{0,45}|try a different number[^\n.]{0,45}|mobile number may be incorrect[^\n.]{0,50}|mobile number is invalid[^\n.]{0,45})/);
      if (phoneNotice && !phoneTypedThisStep) {
        if (/email/i.test(phoneNotice[0])) {
          const sw = findBestNode(nodes, { partialTexts: ['sign up with mobile', 'use mobile number', 'sign up with phone'], minY: contentMinY, maxY: contentMaxY });
          if (sw) {
            await tapMuMuNode(adbPath, serial, dispId, sw);
            phoneDone = false;
            await new Promise(r => setTimeout(r, 1100));
            continue;
          }
        }
        if (phoneDone) {
          const curPhoneEdit = findBestNode(nodes, { classes: ['EditText'], minY: contentMinY, maxY: contentMaxY });
          const curPhoneDigits = String(curPhoneEdit?.text || '').replace(/\D+/g, '');
          const expPhoneDigits = cleanPhone.replace(/\D+/g, '');
          if (!retriedTruncatedPhone && curPhoneEdit && expPhoneDigits && curPhoneDigits !== expPhoneDigits && /please enter a valid/i.test(phoneNotice[0])) {
            retriedTruncatedPhone = true;
            log(`⚠️ Detected partial phone ("${curPhoneDigits || 'empty'}" instead of "${expPhoneDigits}") — fixing...`);
            phoneDone = false;
            continue;
          }
          item.failStage = 'Number Rejected';
          throw new Error(`Number Rejected: ${phoneNotice[0].trim()}`);
        }
      }
      phoneTypedThisStep = false;

      if (!phoneDone && (lower.includes('enter your phone number') || lower.includes('mobile number') || lower.includes('phone number'))) {
        const swMob = findBestNode(nodes, { partialTexts: ['sign up with mobile', 'use mobile number'], minY: contentMinY, maxY: contentMaxY });
        if (swMob) {
          await tapMuMuNode(adbPath, serial, dispId, swMob);
          await new Promise(r => setTimeout(r, 1000));
          nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
        }
        const phoneEdit = findBestNode(nodes, { classes: ['EditText'], minY: contentMinY, maxY: contentMaxY });
        if (phoneEdit) {
          log(`Filling phone: "${cleanPhone}"...`);
          const phoneRes = await typeAndVerifyMuMuField(adbPath, serial, dispId, phoneEdit, cleanPhone, {
            mode: 'digits',
            screenType: 'phone',
            postDelayMs: 300,
            log
          });
          if (phoneRes.nodes && phoneRes.nodes.length) {
            nodes = phoneRes.nodes;
          }
          if (phoneRes.screenChanged) {
            phoneDone = true;
            phoneTypedThisStep = true;
            continue;
          }
          if (!phoneRes.verified) {
            log(`⚠️ Phone verification incomplete ("${phoneRes.actual || 'empty'}") — retrying phone input...`);
            await new Promise(r => setTimeout(r, 700));
            continue;
          }
          const activePhoneEdit = phoneRes.editNode || phoneEdit;
          phoneDone = true;
          phoneTypedThisStep = true;
          const { contentMinY: p0MinY, contentMaxY: p0MaxY } = getWebViewportBounds(nodes);
          let nxt = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue'], minY: p0MinY, maxY: p0MaxY })
            || findBestNode(nodes, { exactTexts: ['next', 'continue'], minY: p0MinY, maxY: p0MaxY });
          if (!nxt && await hideSoftKeyboardIfShown(adbPath, serial, dispId)) {
            nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
            const { contentMinY: pMinY, contentMaxY: pMaxY } = getWebViewportBounds(nodes);
            nxt = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue'], minY: pMinY, maxY: pMaxY })
              || findBestNode(nodes, { exactTexts: ['next', 'continue'], minY: pMinY, maxY: pMaxY })
              || findBestNode(nodes, { classes: ['Button'], minY: activePhoneEdit.bounds.y2 + 10, maxY: Math.min(pMaxY, activePhoneEdit.bounds.y2 + 350), minW: 200 });
          }
          if (nxt) {
            await tapMuMuNode(adbPath, serial, dispId, nxt);
            log('Phone → OK · tapped "Next"');
          }
          await new Promise(r => setTimeout(r, 1500));
          continue;
        }
      }

      const isPassScreen = lower.includes('choose a password') || lower.includes('create a password') || lower.includes('new password');
      const isGenderScreen = !isPassScreen && (lower.includes("what's your gender") || (lower.includes('female') && lower.includes('male')));
      if (!genderDone && isGenderScreen) {
        if (!genderWaitedOnce) {
          genderWaitedOnce = true;
          await new Promise(r => setTimeout(r, 1200));
          continue;
        }
        const chosenGender = typeof resolveTargetGender === 'function'
          ? resolveTargetGender(job.payload?.genderMode, 'random')
          : (Math.random() < 0.5 ? 'female' : 'male');
        const chosenGenderLabel = chosenGender === 'male' ? 'Male' : 'Female';
        const gNode = findBestNode(nodes, { classes: ['RadioButton'], exactTexts: [chosenGender], minY: contentMinY, maxY: contentMaxY })
          || findBestNode(nodes, { exactTexts: [chosenGender], minY: contentMinY, maxY: contentMaxY });
        if (gNode) {
          await tapMuMuNode(adbPath, serial, dispId, gNode);
          genderDone = true;
          item.gender = chosenGenderLabel;
          log(`Selected gender (${chosenGenderLabel}) → tapping "Next"...`);
          await new Promise(r => setTimeout(r, 250));
          const nxt = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue'], minY: contentMinY, maxY: contentMaxY });
          if (nxt) await tapMuMuNode(adbPath, serial, dispId, nxt);
          await new Promise(r => setTimeout(r, 1200));
          continue;
        }
      }

      if (isPassScreen) {
        const findSignUpButton = (ndList, yMin, yMax) =>
          findBestNode(ndList, { classes: ['Button'], exactTexts: ['sign up', 'submit', 'create account'], minY: yMin, maxY: yMax }) ||
          findBestNode(ndList, { exactTexts: ['sign up', 'submit', 'create account'], minY: yMin, maxY: yMax, minW: 180 });

        const passEdit = findBestNode(nodes, { classes: ['EditText'], minY: contentMinY, maxY: contentMaxY });
        if (!passDone && passEdit) {
          log(useRandomPass ? 'Filling unique random password...' : 'Filling configured password...');
          const passRes = await typeAndVerifyMuMuField(adbPath, serial, dispId, passEdit, cleanPassword, {
            mode: 'password',
            screenType: 'password',
            postDelayMs: 450,
            log
          });
          if (passRes.nodes && passRes.nodes.length) {
            nodes = passRes.nodes;
          }
          passDone = true;
          if (await hideSoftKeyboardIfShown(adbPath, serial, dispId)) {
            nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
          }
        } else if (passDone) {
          if (await hideSoftKeyboardIfShown(adbPath, serial, dispId)) {
            nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
          }
        }
        const { contentMaxY: signMaxY, signMinY: curSignMinY } = getWebViewportBounds(nodes);
        let signBtn = findSignUpButton(nodes, curSignMinY, signMaxY);
        if (passDone && !signBtn) {
          await scrollWebViewDown(adbPath, serial, dispId, nodes);
          nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
          const { contentMaxY: scrolledMaxY, signMinY: scrolledSignMinY } = getWebViewportBounds(nodes);
          signBtn = findSignUpButton(nodes, scrolledSignMinY, scrolledMaxY);
        }
        if (passDone && signBtn) {
          await tapMuMuNode(adbPath, serial, dispId, signBtn);
          signUpClicked = true;
          log('Clicked "Sign up". Waiting for next screen...');
          await new Promise(r => setTimeout(r, 3200));
          // Verify if still stuck on password screen; if so tap Sign up once more
          const chkNodes = await dumpMuMuUiNodes(adbPath, serial, 1);
          const chkLower = getAllTextLower(chkNodes);
          if (chkLower.includes('choose a password') || chkLower.includes('new password')) {
            const { signMinY: retrySignMinY, contentMaxY: retryMaxY } = getWebViewportBounds(chkNodes);
            const retrySign = findSignUpButton(chkNodes, retrySignMinY, retryMaxY);
            if (retrySign) {
              await tapMuMuNode(adbPath, serial, dispId, retrySign);
              await new Promise(r => setTimeout(r, 2500));
            }
          }
          break;
        }
      }

        await new Promise(r => setTimeout(r, 900));
      }

      if (!signUpClicked) {
        throw new Error('Could not reach / click Sign up button in FBX Create.');
      }
      return 'ok';
    };
    const initFormOutcome = await runSignupFormLoop();
    if (initFormOutcome === 'auto_pause_requeue') return 'auto_pause_requeue';

    // 5. Post-Signup: Log in with one tap (OK) -> Confirm mobile (Continue) -> OTP -> Logged In / Checkpoint
    let accountConfirmed = false;
    let detectedUid = '';
    const postDeadline = Date.now() + 150000;

    const handleMuMuCheckpoint = async (ckNodes = [], presetUid = '', reasonOverride = '') => {
      const ckLower = getAllTextLower(ckNodes);
      let finalCkUid = String(presetUid || '').trim();
      if (!finalCkUid) {
        const ckGrab = await grabFbxUidAndCookies(adbPath, serial, dispId, ckNodes, isRealDevice, { uidOnly: true }).catch(() => ({ uid: '' }));
        const uidMatch = ckLower.match(/\b(615\d{10,14}|1000\d{9,13})\b/);
        finalCkUid = ckGrab.uid || (uidMatch ? uidMatch[1] : '');
      }
      detectedUid = finalCkUid || detectedUid;
      item.uid = detectedUid || '';
      item.failStage = 'Checkpoint';
      item.failReason = reasonOverride || 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").';
      log(`⛔ [Checkpoint] ${item.failReason}${detectedUid ? ` (UID: ${detectedUid})` : ''}`);
      await saveAndSyncCreatorReport(sheetUrl, {
        number: cleanPhone.replace(/^\+/, ''),
        otp: item.otp,
        femaleName: item.femaleName,
        profileName: item.profileName,
        uid: detectedUid,
        pass: String(cleanPassword || item.password || '').trim(),
        twoFactor: '',
        status: 'failed',
        stage: 'Checkpoint',
        reason: item.failReason
      }, log);
      reportEntrySaved = true;
      item.state = 'failed';
      item.error = item.failReason;
      job.failed++;
      return 'checkpoint';
    };

    while (Date.now() < postDeadline) {
      await checkStopOrPause();
      nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
      lower = getAllTextLower(nodes);
      const { contentMinY, contentMaxY } = getWebViewportBounds(nodes);

      if (isMuMuNetworkErrorText(lower)) {
        item.failStage = 'Proxy / Network';
        throw new Error('Proxy / Network connection error after signup.');
      }
      if (await dismissMuMuCookieBanner(adbPath, serial, dispId, nodes, lower, log)) {
        continue;
      }
      if (isTemporaryIpBlockText(lower)) {
        log('🚨 Facebook IP Block detected ("You\'re Temporarily Blocked")!');
        if (!otpSubmitted && !parsedProxy) {
          pauseFbCreatorJob(job.id, { autoReason: 'You\'re Temporarily Blocked (going too fast).', phone: cleanPhone });
          return 'auto_pause_requeue';
        }
        if (!otpSubmitted) {
          throw new Error('Proxy IP temporarily blocked before OTP ("You\'re Temporarily Blocked").');
        }
        return await handleMuMuCheckpoint(nodes, '', 'Checkpoint / IP Block after OTP.');
      }

      if (!otpSubmitted) {
        if (isFeatureLimitText(lower)) {
          const okLim = findBestNode(nodes, { exactTexts: ['ok', 'got it'], minY: contentMinY, maxY: contentMaxY });
          if (okLim) await tapMuMuNode(adbPath, serial, dispId, okLim);
          throw new Error('Rate limited ("We limit how often you can post, comment or do other things...").');
        }
        const postPhoneNotice = lower.match(/(recently used[^\n.]{0,45}|please enter a valid[^\n.]{0,50}|already in use[^\n.]{0,45}|already registered[^\n.]{0,45}|try a different number[^\n.]{0,45}|mobile number may be incorrect[^\n.]{0,50}|mobile number is invalid[^\n.]{0,45})/);
        if (postPhoneNotice) {
          const bouncedPhoneEdit = findBestNode(nodes, { classes: ['EditText'], minY: contentMinY, maxY: contentMaxY });
          const bouncedDigits = String(bouncedPhoneEdit?.text || '').replace(/\D+/g, '');
          const expectedPhoneDigits = cleanPhone.replace(/\D+/g, '');
          if (
            !retriedTruncatedPhone &&
            bouncedPhoneEdit &&
            expectedPhoneDigits &&
            bouncedDigits !== expectedPhoneDigits &&
            /please enter a valid/i.test(postPhoneNotice[0])
          ) {
            retriedTruncatedPhone = true;
            log(`⚠️ Facebook bounced with partial phone ("${bouncedDigits || 'empty'}" instead of "${expectedPhoneDigits}") — fixing to full number & re-submitting...`);
            const fixRes = await typeAndVerifyMuMuField(adbPath, serial, dispId, bouncedPhoneEdit, cleanPhone, {
              mode: 'digits',
              screenType: 'phone',
              postDelayMs: 300,
              log
            });
            if (fixRes.nodes && fixRes.nodes.length) nodes = fixRes.nodes;
            if (!fixRes.screenChanged) {
              const { contentMinY: fMinY, contentMaxY: fMaxY } = getWebViewportBounds(nodes);
              let fNext = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue'], minY: fMinY, maxY: fMaxY })
                || findBestNode(nodes, { exactTexts: ['next', 'continue'], minY: fMinY, maxY: fMaxY });
              if (!fNext && await hideSoftKeyboardIfShown(adbPath, serial, dispId)) {
                nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
                const { contentMinY: f2MinY, contentMaxY: f2MaxY } = getWebViewportBounds(nodes);
                fNext = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue'], minY: f2MinY, maxY: f2MaxY })
                  || findBestNode(nodes, { exactTexts: ['next', 'continue'], minY: f2MinY, maxY: f2MaxY });
              }
              if (fNext) {
                await tapMuMuNode(adbPath, serial, dispId, fNext);
                log('Fixed Phone → OK · tapped "Next"');
              }
              await new Promise(r => setTimeout(r, 1500));
            }
            const retryFormOutcome = await runSignupFormLoop({ initialPhoneDone: true });
            if (retryFormOutcome === 'auto_pause_requeue') return 'auto_pause_requeue';
            continue;
          }
          item.failStage = 'Number Rejected';
          throw new Error(`Number Rejected: ${postPhoneNotice[0].trim()}`);
        }
      }

      if (isMuMuCheckpointText(lower)) {
        return await handleMuMuCheckpoint(nodes);
      }

      // Log in with one tap -> click OK
      if (lower.includes('log in with one tap') || lower.includes('save your login info') || lower.includes('save your password now')) {
        const okBtn = findBestNode(nodes, { classes: ['Button'], exactTexts: ['ok', 'save', 'save info'], minY: contentMinY, maxY: contentMaxY })
          || findBestNode(nodes, { exactTexts: ['ok', 'save', 'save info', 'not now'], minY: contentMinY, maxY: contentMaxY });
        if (okBtn) {
          await tapMuMuNode(adbPath, serial, dispId, okBtn);
          log(`👆 "Log in with one tap" detected — tapped "${okBtn.text || okBtn.desc || 'OK'}"...`);
          await new Promise(r => setTimeout(r, 1500));
          continue;
        }
      }

      // Confirm your mobile number -> tap Continue
      const isConfirmMethod = !lower.includes('enter the confirmation code') &&
        !lower.includes('enter the 5-digit') &&
        (lower.includes('confirm your mobile number') || lower.includes('choose how you want to confirm') || lower.includes('send code via whatsapp'));
      if (isConfirmMethod) {
        const contBtn = findBestNode(nodes, { classes: ['Button'], exactTexts: ['continue', 'send code', 'next'], minY: contentMinY, maxY: contentMaxY })
          || findBestNode(nodes, { exactTexts: ['continue', 'send code', 'next'], minY: contentMinY, maxY: contentMaxY });
        if (contBtn) {
          await tapMuMuNode(adbPath, serial, dispId, contBtn);
          log(`💬 Tapped "${contBtn.text || contBtn.desc || 'Continue'}" on confirmation method screen...`);
          await new Promise(r => setTimeout(r, 2000));
          continue;
        }
      }

      // Confirmation OTP screen
      const isOtpScreen = lower.includes('enter the confirmation code') || lower.includes('confirmation code') || lower.includes('enter the 5-digit') || lower.includes('enter the code');
      if (isOtpScreen && !otpSubmitted) {
        const currentOtp = String(item.otp || '').trim();
        if (!currentOtp) {
          await new Promise(r => setTimeout(r, 1200));
          continue;
        }
        const otpEdit = findBestNode(nodes, { classes: ['EditText'], minY: contentMinY, maxY: contentMaxY });
        if (otpEdit) {
          log(`Filling OTP code: "${currentOtp}"...`);
          const otpRes = await typeAndVerifyMuMuField(adbPath, serial, dispId, otpEdit, currentOtp, {
            mode: 'digits',
            screenType: 'otp',
            postDelayMs: 450,
            log
          });
          if (otpRes.nodes && otpRes.nodes.length) {
            nodes = otpRes.nodes;
          }
          if (otpRes.screenChanged) {
            otpSubmitted = true;
            continue;
          }
          if (!otpRes.verified) {
            log(`⚠️ OTP verification incomplete ("${otpRes.actual || 'empty'}") — retrying OTP input...`);
            await new Promise(r => setTimeout(r, 700));
            continue;
          }
          const activeOtpEdit = otpRes.editNode || otpEdit;
          otpSubmitted = true;

          if (job.payload?.pauseAfterOtp === true) {
            log(`⏸️ OTP "${currentOtp}" typed — auto-pausing before Next (manual tap or ▶️ Resume will continue)...`);
            pauseFbCreatorJob(job.id, {
              autoReason: `OTP "${currentOtp}" বসানো হয়েছে — ম্যানুয়ালি Next দিন অথবা ▶️ Resume চাপুন!`,
              autoType: 'otp_ready'
            });
            await waitIfPaused(job);
            if (job.stopRequested || job.controller.signal.aborted) {
              throw new Error('Cancelled by user');
            }
            nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
            lower = getAllTextLower(nodes);
            const stillOtp = lower.includes('enter the confirmation code') || lower.includes('confirmation code') || lower.includes('enter the 5-digit') || lower.includes('enter the code');
            if (!stillOtp) {
              log('✅ OTP already submitted manually during pause — continuing session verification...');
              continue;
            }
            log(`▶️ Resumed — tapping Next to confirm OTP "${currentOtp}"...`);
          }

          const { contentMinY: o0MinY, contentMaxY: o0MaxY } = getWebViewportBounds(nodes);
          let nextOtp = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue', 'confirm', 'submit'], minY: o0MinY, maxY: o0MaxY })
            || findBestNode(nodes, { exactTexts: ['next', 'continue', 'confirm', 'submit'], minY: o0MinY, maxY: o0MaxY });
          if (!nextOtp && await hideSoftKeyboardIfShown(adbPath, serial, dispId)) {
            nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
            const { contentMinY: oMinY, contentMaxY: oMaxY } = getWebViewportBounds(nodes);
            nextOtp = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue', 'confirm', 'submit'], minY: oMinY, maxY: oMaxY })
              || findBestNode(nodes, { exactTexts: ['next', 'continue', 'confirm', 'submit'], minY: oMinY, maxY: oMaxY })
              || findBestNode(nodes, { classes: ['Button'], minY: activeOtpEdit.bounds.y2 + 10, maxY: Math.min(oMaxY, activeOtpEdit.bounds.y2 + 350), minW: 200 });
          } else if (!nextOtp) {
            nextOtp = findBestNode(nodes, { classes: ['Button'], minY: activeOtpEdit.bounds.y2 + 10, maxY: Math.min(o0MaxY, activeOtpEdit.bounds.y2 + 350), minW: 200 });
          }
          if (nextOtp) {
            await tapMuMuNode(adbPath, serial, dispId, nextOtp);
            log(`✅ OTP "${currentOtp}" entered & tapped "${nextOtp.text || nextOtp.desc || 'Next'}"!`);
          }
          await new Promise(r => setTimeout(r, 3500));
          continue;
        }
      }

      if (otpSubmitted && (lower.includes("doesn't match") || lower.includes('invalid code') || lower.includes('incorrect code') || lower.includes('has expired'))) {
        item.failStage = 'OTP Invalid';
        throw new Error(`OTP "${item.otp}" is invalid or expired.`);
      }

      if (otpSubmitted && !isOtpScreen && !isMuMuCheckpointText(lower)) {
        const isLoggedOn =
          lower.includes('search facebook') ||
          lower.includes('feed, 1 of') ||
          lower.includes("what's on your mind") ||
          lower.includes('create story') ||
          lower.includes('facebook is better on the app') ||
          (lower.includes('download the facebook app') && (lower.includes('try the facebook app') || lower.includes('skip'))) ||
          lower.includes('turn on notifications') ||
          lower.includes('add a profile picture') ||
          lower.includes('add your friends') ||
          lower.includes('add 5 friends') ||
          lower.includes('upload your contacts');
        if (isLoggedOn) {
          accountConfirmed = true;
          break;
        }
      }

      await new Promise(r => setTimeout(r, 1200));
    }

    if (!accountConfirmed) {
      throw new Error('Timed out waiting for Facebook account confirmation in FBX Create.');
    }

    // 5.5 Verify session after NUX & Refresh so delayed Checkpoints are caught BEFORE Without 2FA / Success
    log('🔍 Verifying logged-in session (checking for delayed Checkpoint)...');
    for (let nuxPass = 0; nuxPass < 2; nuxPass++) {
      await checkStopOrPause();
      await new Promise(r => setTimeout(r, 1600));
      nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
      lower = getAllTextLower(nodes);
      if (isMuMuCheckpointText(lower)) {
        return await handleMuMuCheckpoint(nodes);
      }
      const { contentMinY: nuxMinY, contentMaxY: nuxMaxY } = getWebViewportBounds(nodes);
      const skipOrNotNow = findBestNode(nodes, {
        exactTexts: ['not now', 'skip'],
        minY: nuxMinY,
        maxY: nuxMaxY
      });
      if (skipOrNotNow) {
        await tapMuMuNode(adbPath, serial, dispId, skipOrNotNow);
        await new Promise(r => setTimeout(r, 1800));
      } else {
        break;
      }
    }

    // Reload current FB page via FBX Create "Refresh" button and confirm no Checkpoint appears
    nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
    lower = getAllTextLower(nodes);
    if (isMuMuCheckpointText(lower)) {
      return await handleMuMuCheckpoint(nodes);
    }
    const { contentMinY: topBarLimit } = getWebViewportBounds(nodes);
    const refreshBtn = findBestNode(nodes, {
      resIdIncludes: ['btnRefresh', 'refresh'],
      exactTexts: ['refresh'],
      maxY: Math.max(320, topBarLimit)
    });
    if (refreshBtn) {
      await tapMuMuNode(adbPath, serial, dispId, refreshBtn);
      await new Promise(r => setTimeout(r, 2600));
    } else {
      await new Promise(r => setTimeout(r, 2200));
    }

    for (let vPoll = 0; vPoll < 3; vPoll++) {
      await checkStopOrPause();
      nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
      lower = getAllTextLower(nodes);
      if (isMuMuCheckpointText(lower)) {
        return await handleMuMuCheckpoint(nodes);
      }
      if (lower.includes('log in or sign up') || lower.includes('forgotten password') || lower.includes('enter the confirmation code')) {
        item.failStage = 'Checkpoint';
        throw new Error('Session reverted to login/OTP screen during verification (account blocked/unconfirmed).');
      }
      if (vPoll < 2) await new Promise(r => setTimeout(r, 1200));
    }

    log(`✅ Account OTP confirmed & verified clean (no Checkpoint) on ${isRealDevice ? 'Real Phone (ADB)' : 'MuMu Player'}!`);

    // 6. Grab UID (Copy ID) & Cookies -> Local Save + Without 2FA Sheet + Tool Report
    nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
    const { uid, cookies } = await grabFbxUidAndCookies(adbPath, serial, dispId, nodes, isRealDevice);
    detectedUid = uid || detectedUid;
    item.uid = detectedUid || '';

    if (/(?:^|;\s*)checkpoint=/i.test(cookies || '') || (!detectedUid && !/c_user=\d+/i.test(cookies || ''))) {
      return await handleMuMuCheckpoint(
        nodes,
        detectedUid,
        /(?:^|;\s*)checkpoint=/i.test(cookies || '')
          ? 'Account blocked by Facebook Checkpoint (checkpoint cookie detected).'
          : 'No logged-in c_user cookie/UID received after verification (Checkpoint or rejected).'
      );
    }

    const dupMumuCheck = claimUniqueUidForNumber(detectedUid, cleanPhone, item.profileName);
    if (dupMumuCheck.duplicate) {
      item.failStage = 'Duplicate UID';
      item.failReason = `Facebook logged into existing UID ${detectedUid} (already used by ${dupMumuCheck.existingNumber}) — no new account created on ${cleanPhone}.`;
      log(`⛔ [Duplicate UID] ${item.failReason}`);
      await saveAndSyncCreatorReport(sheetUrl, {
        number: cleanPhone.replace(/^\+/, ''),
        otp: item.otp,
        femaleName: item.femaleName,
        profileName: item.profileName,
        uid: detectedUid,
        pass: String(cleanPassword || item.password || '').trim(),
        cookies: cookies || '',
        twoFactor: '',
        status: 'failed',
        stage: 'Duplicate UID',
        reason: item.failReason
      }, log);
      reportEntrySaved = true;
      item.state = 'failed';
      item.error = item.failReason;
      job.failed++;
      return 'failed';
    }

    const record = {
      number: cleanPhone.replace(/^\+/, ''),
      uid: detectedUid || 'N/A',
      pass: cleanPassword,
      twoFactor: 'N/A',
      mode: 'no_2fa',
      cookies: cookies || 'MuMu FBX Create (No Cookies)',
      profileName: item.profileName,
      page: 'No Create'
    };

    saveAccountLocally(record);
    log(`💾 Saved locally to created-accounts.csv (Number: ${record.number} | UID: ${record.uid})`);

    let sheetNote = 'Local CSV only';
    if (sheetUrl) {
      log('📤 Syncing account to Google Sheet [Without 2FA]...');
      const syncRes = await pushToLiveSheet(sheetUrl, record);
      if (syncRes.ok) {
        item.sheetSynced = true;
        sheetNote = `Synced to ${syncRes.tab || 'Without 2FA'}`;
        log(`✅ Google Sheet updated [${syncRes.tab || 'Without 2FA'}]! (UID: ${record.uid})`);
      } else if (!syncRes.skipped) {
        sheetNote = `Sheet sync error: ${syncRes.message}`;
        log(`⚠️ Google Sheet sync failed: ${syncRes.message}`);
      }
    }

    await saveAndSyncCreatorReport(sheetUrl, {
      number: record.number,
      otp: item.otp,
      femaleName: item.femaleName,
      profileName: item.profileName,
      uid: detectedUid || '',
      twoFactor: '',
      status: 'success',
      stage: 'Complete (No 2FA)',
      reason: `Created via ${isRealDevice ? 'Real Phone (ADB)' : 'MuMu Player'} (FBX Create) · ${sheetNote}.`
    }, log);
    reportEntrySaved = true;

    item.state = 'completed';
    item.created = true;
    job.completed++;
    return 'success';
  } catch (err) {
    const isCancel = /cancel/i.test(err.message) || job.stopRequested || job.controller.signal.aborted;
    const isRejected = item.failStage === 'Number Rejected' || /number rejected|valid|recently used|already in use|already registered|invalid/i.test(err.message);
    const isCheckpoint = item.failStage === 'Checkpoint' || /checkpoint/i.test(err.message);
    const stageLabel = isCancel
      ? 'Cancelled'
      : (isCheckpoint ? 'Checkpoint' : (isRejected ? 'Number Rejected' : (item.failStage || (/rate limited/i.test(err.message) ? 'Signup Form' : 'MuMu FBX Create'))));

    if (parsedProxy && !otpSubmitted && !isCancel && !isRejected && !isCheckpoint && !reportEntrySaved && ((item._mumuPreOtpRetries || 0) < 1)) {
      item._mumuPreOtpRetries = (item._mumuPreOtpRetries || 0) + 1;
      log(`🔄 [Pre-OTP Retry ${item._mumuPreOtpRetries}/1] ${err.message} — OTP unused! Clearing Web & rotating to NEW Sticky Proxy IP...`);
      return 'pre_otp_retry';
    }

    if (!reportEntrySaved) {
      item.state = isCancel ? 'cancelled' : 'failed';
      item.failStage = stageLabel;
      item.failReason = err.message;
      item.error = err.message;
      if (!isCancel) {
        job.failed++;
        log(`⛔ [${stageLabel}] ${err.message}`);
      }

      await saveAndSyncCreatorReport(sheetUrl, {
        number: cleanPhone.replace(/^\+/, ''),
        otp: item.otp,
        femaleName: item.femaleName || `${isRealDevice ? 'Phone' : 'MuMu'} (${devName})`,
        profileName: item.profileName || `${isRealDevice ? 'adb' : 'mumu'}-${devName}`,
        uid: item.uid || '',
        pass: String(cleanPassword || item.password || '').trim(),
        twoFactor: '',
        status: isCancel ? 'cancelled' : 'failed',
        stage: stageLabel,
        reason: err.message
      }, log);
    }
    return isCancel ? 'cancelled' : 'failed';
  } finally {
    if (adbPath && serial && !job.controller.signal.aborted && !job.stopRequested) {
      const finNodes = await dumpMuMuUiNodes(adbPath, serial, 0).catch(() => []);
      await clearFbxWeb(adbPath, serial, dispId, finNodes).catch(() => {});
      log('🧹 Clicked Clear Web — ready for next queued number (Menu → Limited).');
    }
    if (adbPath && serial && activeReversePort > 0) {
      await adbCmd(adbPath, serial, ['shell', 'settings put global http_proxy :0'], 4000).catch(() => {});
      await adbCmd(adbPath, serial, ['reverse', '--remove', `tcp:${activeReversePort}`], 4000).catch(() => {});
    }
    if (activeBridge) {
      try { activeBridge.close(); } catch {}
    }
  }
}

module.exports = {
  findMuMuTools,
  findScrcpyPath,
  listMuMuDevices,
  arrangeMuMuWindows,
  launchMuMuInstances,
  shutdownMuMuInstances,
  launchScrcpyMirrors,
  runSingleMuMuAccount,
  adbCmd,
  dumpMuMuUiNodes,
  tapMuMuNode,
  tapMuMuXY,
  typeMuMuField,
  hideSoftKeyboardIfShown,
  escapeAdbInputText,
  dispCmdPrefix
};
