const fs = require('fs');
const crypto = require('crypto');
const { execFile, execFileSync } = require('child_process');
const { saveAccountLocally, pushToLiveSheet } = require('./sheet-sync');
const { isCheckpointState } = require('./twofa-setup');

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
  'adb'
];

function findMuMuTools() {
  const managerPath = MUMU_MANAGER_CANDIDATES.find(p => fs.existsSync(p)) || '';
  const adbPath = MUMU_ADB_CANDIDATES.find(p => p === 'adb' || fs.existsSync(p)) || '';
  return { managerPath, adbPath };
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
  if (adbPath) {
    for (const inst of instances) {
      if (inst.isProcessStarted && inst.adbPort > 0) {
        const target = `${inst.adbHost}:${inst.adbPort}`;
        await adbCmd(adbPath, null, ['connect', target], 4000).catch(() => {});
      }
    }
    try {
      const devOut = await adbCmd(adbPath, null, ['devices'], 5000);
      for (const line of devOut.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('List of devices')) continue;
        const parts = trimmed.split(/\s+/);
        if (parts[1] === 'device') {
          connectedSerials.add(parts[0]);
        }
      }
    } catch {}
  }

  const devices = [];
  for (const inst of instances) {
    const serial = inst.adbPort > 0 ? `${inst.adbHost}:${inst.adbPort}` : '';
    const adbReady = !!(serial && connectedSerials.has(serial));
    if (inst.isAndroidStarted || adbReady) {
      devices.push({
        index: inst.index,
        name: inst.name,
        serial,
        adbReady,
        isAndroidStarted: inst.isAndroidStarted,
        playerState: inst.playerState,
        androidVersion: inst.androidVersion
      });
    }
  }

  const runningCount = instances.filter(i => i.isProcessStarted).length;
  return {
    ok: devices.length > 0,
    managerFound: !!managerPath,
    adbFound: !!adbPath,
    managerPath,
    adbPath,
    totalInstances: instances.length,
    runningCount,
    devices,
    instances,
    error: devices.length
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
    const cols = count <= 6 ? count : Math.ceil(count / 2);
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
  return (
    isCheckpointState('', t) ||
    t.includes('help us confirm') ||
    t.includes('confirm your account') ||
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
  maxY = 99999
} = {}) {
  const matches = [];
  for (const n of nodes) {
    if (!n.enabled) continue;
    if (n.bounds.cy < minY || n.bounds.cy > maxY) continue;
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

async function detectFbxDisplayId(adbPath, serial) {
  try {
    const out = await adbCmd(adbPath, serial, ['shell', 'dumpsys activity activities | grep -E "Display #|com\\.fbx\\.create"'], 6000);
    let curDisp = '0';
    for (const line of out.split(/\r?\n/)) {
      const dm = line.match(/Display #(\d+)/);
      if (dm) curDisp = dm[1];
      if (line.includes('com.fbx.create')) return curDisp;
    }
  } catch {}
  return '2';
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
  await adbCmd(adbPath, serial, ['shell', `input -d ${dispId} tap ${Math.round(x + jx)} ${Math.round(y + jy)}`], 8000);
}

async function tapMuMuNode(adbPath, serial, dispId, node) {
  if (!node) return false;
  await tapMuMuXY(adbPath, serial, dispId, node.bounds.cx, node.bounds.cy);
  return true;
}

async function typeMuMuField(adbPath, serial, dispId, node, value, postDelayMs = 250) {
  if (!node || value === undefined || value === null) return false;
  const escaped = escapeAdbInputText(String(value));
  await adbCmd(adbPath, serial, [
    'shell',
    `input -d ${dispId} tap ${node.bounds.cx} ${node.bounds.cy} && sleep 0.18 && input -d ${dispId} text ${escaped}`
  ], 12000);
  if (postDelayMs > 0) await new Promise(r => setTimeout(r, postDelayMs));
  return true;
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

async function grabFbxUidAndCookies(adbPath, serial, dispId, nodes = []) {
  return withClipboardLock(async () => {
    let prevClip = readWinClipboard();
    let uid = '';
    let cookies = '';

    const copyIdBtn = findBestNode(nodes, { resIdIncludes: ['btnCopyId'], exactTexts: ['copy id'] });
    const cidX = copyIdBtn ? copyIdBtn.bounds.cx : 407;
    const cidY = copyIdBtn ? copyIdBtn.bounds.cy : 1536;
    await adbCmd(adbPath, serial, ['shell', `input -d ${dispId} tap ${cidX} ${cidY}`], 6000).catch(() => {});
    for (let i = 0; i < 10; i++) {
      await new Promise(r => setTimeout(r, 220));
      const c = readWinClipboard();
      if (c && c !== prevClip && /^\d{10,18}$/.test(c)) {
        uid = c;
        prevClip = c;
        break;
      }
    }

    const cookieBtn = findBestNode(nodes, { resIdIncludes: ['btnCookie'], exactTexts: ['cookies'] });
    const ckX = cookieBtn ? cookieBtn.bounds.cx : 394;
    const ckY = cookieBtn ? cookieBtn.bounds.cy : 188;
    await adbCmd(adbPath, serial, ['shell', `input -d ${dispId} tap ${ckX} ${ckY}`], 6000).catch(() => {});
    for (let i = 0; i < 12; i++) {
      await new Promise(r => setTimeout(r, 220));
      const c = readWinClipboard();
      if (c && c !== prevClip && c.includes('=') && (c.includes('c_user=') || c.includes('datr=') || c.includes('xs='))) {
        cookies = c;
        prevClip = c;
        break;
      }
    }

    if (!uid && cookies) {
      const m = cookies.match(/(?:^|;\s*)c_user=(\d+)/);
      if (m) uid = m[1];
    }
    return { uid, cookies };
  });
}

async function clearFbxWeb(adbPath, serial, dispId, nodes = []) {
  const clearBtn = findBestNode(nodes, { resIdIncludes: ['btnClear'], exactTexts: ['clear web'] });
  const cx = clearBtn ? clearBtn.bounds.cx : 244;
  const cy = clearBtn ? clearBtn.bounds.cy : 188;
  await adbCmd(adbPath, serial, ['shell', `input -d ${dispId} tap ${cx} ${cy}`], 8000).catch(() => {});
  await new Promise(r => setTimeout(r, 1500));
}

async function runSingleMuMuAccount(job, item, device, deps) {
  const {
    waitIfPaused,
    pauseFbCreatorJob,
    saveAndSyncCreatorReport,
    isTemporaryIpBlockText,
    isFeatureLimitText,
    logJob
  } = deps;

  const { adbPath } = findMuMuTools();
  const serial = device?.serial || '';
  const devName = device?.name || serial;
  const cleanPhone = String(item.phone || '').trim();
  const cleanPassword = String(job.payload?.password || '').trim();
  const sheetUrl = String(job.payload?.sheetUrl || '').trim();
  const prefix = job.total > 1 ? `[#${item.index}] ` : '';
  const log = (msg) => logJob(job, `${prefix}[${devName}] ${msg}`);
  let reportEntrySaved = false;
  let dispId = '2';

  const checkStopOrPause = async () => {
    await waitIfPaused(job);
    if (job.stopRequested || job.controller.signal.aborted) {
      throw new Error('Cancelled by user');
    }
  };

  try {
    if (!adbPath || !serial) {
      throw new Error('MuMu ADB ডিভাইস পাওয়া যায়নি।');
    }
    item.state = 'running';
    const uniqueTag = crypto.randomBytes(3).toString('hex');
    item.profileName = `mumu-${devName.replace(/\s+/g, '-')}-${uniqueTag}`;
    item.femaleName = `MuMu (${devName})`;

    await checkStopOrPause();

    // 1. Mute media audio & launch FBX Create on its Virtual Display
    await adbCmd(adbPath, serial, [
      'shell',
      'cmd media_session volume --stream 3 --set 0 >/dev/null 2>&1; media volume --stream 3 --set 0 >/dev/null 2>&1; am force-stop com.mumu.store >/dev/null 2>&1; am start -n com.fbx.create/.MainActivity'
    ], 10000).catch(() => {});
    await new Promise(r => setTimeout(r, 1100));
    dispId = await detectFbxDisplayId(adbPath, serial);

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
        await tapMuMuXY(adbPath, serial, dispId, 814, 72);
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

      if (isTemporaryIpBlockText(lower)) {
        log('🚨 Facebook IP Block detected ("You\'re Temporarily Blocked")!');
        pauseFbCreatorJob(job.id, { autoReason: 'You\'re Temporarily Blocked (going too fast).', phone: cleanPhone });
        return 'auto_pause_requeue';
      }
      if (isFeatureLimitText(lower)) {
        const okLim = findBestNode(nodes, { classes: ['Button', 'View', 'TextView'], exactTexts: ['ok', 'got it'], minY: 250, maxY: 1450 });
        if (okLim) await tapMuMuNode(adbPath, serial, dispId, okLim);
        throw new Error('Rate limited ("We limit how often you can post, comment or do other things...").');
      }

      if (lower.includes('enter your phone number') || lower.includes('mobile number') || lower.includes('choose a password') || lower.includes("what's your gender")) {
        phoneReady = true;
        break;
      }

      if (lower.includes('setting your date of birth') && !ageOkDone) {
        const okBtn = findBestNode(nodes, { exactTexts: ['ok'], minY: 250, maxY: 1450 });
        if (okBtn) {
          await tapMuMuNode(adbPath, serial, dispId, okBtn);
          ageOkDone = true;
          log('✅ Confirmed DOB dialog ("OK")...');
          await new Promise(r => setTimeout(r, 1100));
          continue;
        }
      }

      if (lower.includes('how old are you') && !ageNextDone) {
        const ageEdit = findBestNode(nodes, { classes: ['EditText'], minY: 250, maxY: 1450 });
        const ageVal = (ageEdit?.text || '').trim();
        if (ageEdit && !ageVal) {
          // Wait briefly for FBX Create JS to fill Age; if still empty after ~4s, fill random age
          if (dobStallCount >= 3) {
            const rndAge = String(35 + Math.floor(Math.random() * 11));
            await typeMuMuField(adbPath, serial, dispId, ageEdit, rndAge, 250);
          } else {
            dobStallCount++;
            await new Promise(r => setTimeout(r, 1000));
            continue;
          }
        }
        const nextBtn = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue'], minY: 250, maxY: 1450 })
          || findBestNode(nodes, { exactTexts: ['next', 'continue'], minY: 250, maxY: 1450 });
        if (nextBtn) {
          await tapMuMuNode(adbPath, serial, dispId, nextBtn);
          ageNextDone = true;
          log(`✅ Age (${ageVal || 'filled'}) → tapped "Next"...`);
          await new Promise(r => setTimeout(r, 1100));
          continue;
        }
      }

      if (lower.includes("what's your date of birth") && !lower.includes('how old are you')) {
        dobStallCount++;
        if (dobStallCount >= 6) {
          const nextBtn = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue'], minY: 250, maxY: 1450 });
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
    let phoneDone = !cleanPhone;
    let phoneTypedThisStep = false;
    let genderWaitedOnce = false;
    let genderDone = false;
    let passDone = !cleanPassword;
    let signUpClicked = false;

    for (let step = 0; step < 18; step++) {
      await checkStopOrPause();
      nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
      lower = getAllTextLower(nodes);

      if (isTemporaryIpBlockText(lower)) {
        log('🚨 Facebook IP Block detected ("You\'re Temporarily Blocked")!');
        pauseFbCreatorJob(job.id, { autoReason: 'You\'re Temporarily Blocked (going too fast).', phone: cleanPhone });
        return 'auto_pause_requeue';
      }
      if (isFeatureLimitText(lower)) {
        const okLim = findBestNode(nodes, { exactTexts: ['ok', 'got it'], minY: 250, maxY: 1450 });
        if (okLim) await tapMuMuNode(adbPath, serial, dispId, okLim);
        throw new Error('Rate limited ("We limit how often you can post, comment or do other things...").');
      }

      const phoneNotice = lower.match(/(recently used[^\n.]{0,45}|please enter a valid[^\n.]{0,50}|already in use[^\n.]{0,45}|already registered[^\n.]{0,45}|try a different number[^\n.]{0,45}|mobile number may be incorrect[^\n.]{0,50}|mobile number is invalid[^\n.]{0,45})/);
      if (phoneNotice && !phoneTypedThisStep) {
        if (/email/i.test(phoneNotice[0])) {
          const sw = findBestNode(nodes, { partialTexts: ['sign up with mobile', 'use mobile number', 'sign up with phone'], minY: 250, maxY: 1450 });
          if (sw) {
            await tapMuMuNode(adbPath, serial, dispId, sw);
            phoneDone = false;
            await new Promise(r => setTimeout(r, 1100));
            continue;
          }
        }
        item.failStage = 'Number Rejected';
        throw new Error(`Number Rejected: ${phoneNotice[0].trim()}`);
      }
      phoneTypedThisStep = false;

      if (!phoneDone && (lower.includes('enter your phone number') || lower.includes('mobile number') || lower.includes('phone number'))) {
        const swMob = findBestNode(nodes, { partialTexts: ['sign up with mobile', 'use mobile number'], minY: 250, maxY: 1450 });
        if (swMob) {
          await tapMuMuNode(adbPath, serial, dispId, swMob);
          await new Promise(r => setTimeout(r, 1000));
          nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
        }
        const phoneEdit = findBestNode(nodes, { classes: ['EditText'], minY: 250, maxY: 1450 });
        if (phoneEdit) {
          log(`Filling phone: "${cleanPhone}"...`);
          await typeMuMuField(adbPath, serial, dispId, phoneEdit, cleanPhone, 250);
          phoneDone = true;
          phoneTypedThisStep = true;
          const nxt = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue'], minY: 250, maxY: 1450 })
            || findBestNode(nodes, { exactTexts: ['next', 'continue'], minY: 250, maxY: 1450 });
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
        const chosenGender = Math.random() < 0.5 ? 'female' : 'male';
        const gNode = findBestNode(nodes, { classes: ['RadioButton'], exactTexts: [chosenGender], minY: 250, maxY: 1450 })
          || findBestNode(nodes, { exactTexts: [chosenGender], minY: 250, maxY: 1450 });
        if (gNode) {
          await tapMuMuNode(adbPath, serial, dispId, gNode);
          genderDone = true;
          log(`Selected random gender (${chosenGender}) → tapping "Next"...`);
          await new Promise(r => setTimeout(r, 250));
          const nxt = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue'], minY: 250, maxY: 1450 });
          if (nxt) await tapMuMuNode(adbPath, serial, dispId, nxt);
          await new Promise(r => setTimeout(r, 1200));
          continue;
        }
      }

      if (isPassScreen) {
        const passEdit = findBestNode(nodes, { classes: ['EditText'], minY: 250, maxY: 1450 });
        if (!passDone && passEdit) {
          log('Filling configured password...');
          await typeMuMuField(adbPath, serial, dispId, passEdit, cleanPassword, 700);
          passDone = true;
        }
        const signBtn = findBestNode(nodes, { classes: ['Button'], exactTexts: ['sign up', 'submit', 'create account'], minY: 650, maxY: 1450 });
        if (passDone && signBtn) {
          await tapMuMuNode(adbPath, serial, dispId, signBtn);
          signUpClicked = true;
          log('Clicked "Sign up". Waiting for next screen...');
          await new Promise(r => setTimeout(r, 3200));
          // Verify if still stuck on password screen; if so tap Sign up once more
          const chkNodes = await dumpMuMuUiNodes(adbPath, serial, 1);
          const chkLower = getAllTextLower(chkNodes);
          if (chkLower.includes('choose a password') || chkLower.includes('new password')) {
            const retrySign = findBestNode(chkNodes, { classes: ['Button'], exactTexts: ['sign up', 'submit', 'create account'], minY: 650, maxY: 1450 });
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

    // 5. Post-Signup: Log in with one tap (OK) -> Confirm mobile (Continue) -> OTP -> Logged In / Checkpoint
    let otpSubmitted = false;
    let accountConfirmed = false;
    let detectedUid = '';
    const postDeadline = Date.now() + 150000;

    const handleMuMuCheckpoint = async (ckNodes = [], presetUid = '', reasonOverride = '') => {
      const ckLower = getAllTextLower(ckNodes);
      let finalCkUid = String(presetUid || '').trim();
      if (!finalCkUid) {
        const ckGrab = await grabFbxUidAndCookies(adbPath, serial, dispId, ckNodes).catch(() => ({ uid: '' }));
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

      if (isTemporaryIpBlockText(lower)) {
        log('🚨 Facebook IP Block detected ("You\'re Temporarily Blocked")!');
        if (!otpSubmitted) {
          pauseFbCreatorJob(job.id, { autoReason: 'You\'re Temporarily Blocked (going too fast).', phone: cleanPhone });
          return 'auto_pause_requeue';
        }
        return await handleMuMuCheckpoint(nodes, '', 'Checkpoint / IP Block after OTP.');
      }

      if (!otpSubmitted) {
        if (isFeatureLimitText(lower)) {
          const okLim = findBestNode(nodes, { exactTexts: ['ok', 'got it'], minY: 250, maxY: 1450 });
          if (okLim) await tapMuMuNode(adbPath, serial, dispId, okLim);
          throw new Error('Rate limited ("We limit how often you can post, comment or do other things...").');
        }
        const postPhoneNotice = lower.match(/(recently used[^\n.]{0,45}|please enter a valid[^\n.]{0,50}|already in use[^\n.]{0,45}|already registered[^\n.]{0,45}|try a different number[^\n.]{0,45}|mobile number may be incorrect[^\n.]{0,50}|mobile number is invalid[^\n.]{0,45})/);
        if (postPhoneNotice) {
          item.failStage = 'Number Rejected';
          throw new Error(`Number Rejected: ${postPhoneNotice[0].trim()}`);
        }
      }

      if (isMuMuCheckpointText(lower)) {
        return await handleMuMuCheckpoint(nodes);
      }

      // Log in with one tap -> click OK
      if (lower.includes('log in with one tap') || lower.includes('save your login info') || lower.includes('save your password now')) {
        const okBtn = findBestNode(nodes, { classes: ['Button'], exactTexts: ['ok', 'save', 'save info'], minY: 250, maxY: 1450 })
          || findBestNode(nodes, { exactTexts: ['ok', 'save', 'save info', 'not now'], minY: 250, maxY: 1450 });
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
        const contBtn = findBestNode(nodes, { classes: ['Button'], exactTexts: ['continue', 'send code', 'next'], minY: 250, maxY: 1450 })
          || findBestNode(nodes, { exactTexts: ['continue', 'send code', 'next'], minY: 250, maxY: 1450 });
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
        const otpEdit = findBestNode(nodes, { classes: ['EditText'], minY: 250, maxY: 1450 });
        if (otpEdit) {
          log(`Filling OTP code: "${currentOtp}"...`);
          await typeMuMuField(adbPath, serial, dispId, otpEdit, currentOtp, 600);
          otpSubmitted = true;
          const nextOtp = findBestNode(nodes, { classes: ['Button'], exactTexts: ['next', 'continue', 'confirm', 'submit'], minY: 250, maxY: 1450 })
            || findBestNode(nodes, { exactTexts: ['next', 'continue', 'confirm', 'submit'], minY: 250, maxY: 1450 });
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
      const skipOrNotNow = findBestNode(nodes, {
        exactTexts: ['not now', 'skip'],
        minY: 220,
        maxY: 1450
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
    const refreshBtn = findBestNode(nodes, {
      resIdIncludes: ['btnRefresh', 'refresh'],
      exactTexts: ['refresh'],
      maxY: 320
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

    log('✅ Account OTP confirmed & verified clean (no Checkpoint) on MuMu Player!');

    // 6. Grab UID (Copy ID) & Cookies -> Local Save + Without 2FA Sheet + Tool Report
    nodes = await dumpMuMuUiNodes(adbPath, serial, 1);
    const { uid, cookies } = await grabFbxUidAndCookies(adbPath, serial, dispId, nodes);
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
      reason: `Created via MuMu Player (FBX Create) · ${sheetNote}.`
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

    if (!reportEntrySaved) {
      item.state = isCancel ? 'cancelled' : 'failed';
      item.failStage = stageLabel;
      item.failReason = err.message;
      item.error = err.message;
      if (!isCancel) job.failed++;

      await saveAndSyncCreatorReport(sheetUrl, {
        number: cleanPhone.replace(/^\+/, ''),
        otp: item.otp,
        femaleName: item.femaleName || `MuMu (${devName})`,
        profileName: item.profileName || `mumu-${devName}`,
        uid: item.uid || '',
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
  }
}

module.exports = {
  findMuMuTools,
  listMuMuDevices,
  arrangeMuMuWindows,
  launchMuMuInstances,
  shutdownMuMuInstances,
  runSingleMuMuAccount
};
