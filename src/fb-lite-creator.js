const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { storageRoot } = require('./storage');
const { launchProfileObject } = require('./index');
const { saveAccountLocally, pushToLiveSheet, loadSheetUrl, formatLocalDateTime, claimUniqueUidForNumber } = require('./sheet-sync');
const { isCheckpointState } = require('./twofa-setup');
const { createProxyBridge } = require('./proxy-bridge');
const {
  adbCmd,
  dumpMuMuUiNodes,
  tapMuMuNode,
  tapMuMuXY,
  typeMuMuField,
  hideSoftKeyboardIfShown,
  escapeAdbInputText,
  dispCmdPrefix
} = require('./mumu-creator');

const FB_LITE_PKG = 'com.facebook.lite';
const SUPER_PROXY_PKG = 'com.scheler.superproxy';

function isLiteRateLimitOrBlockedText(lower = '') {
  const norm = String(lower || '').replace(/[\u2018\u2019]/g, '\'');
  return (
    norm.includes('we limit how often') ||
    norm.includes('try again later') ||
    norm.includes('something went wrong') ||
    norm.includes('too many attempts') ||
    norm.includes('we couldn\'t create an account') ||
    norm.includes('couldn\'t create an account') ||
    norm.includes('could not create an account') ||
    norm.includes('couldn\'t create your account') ||
    norm.includes('could not create your account') ||
    norm.includes('there was an error')
  );
}

async function isSuperProxyInstalled(adbPath, serial) {
  const out = await adbCmd(adbPath, serial, ['shell', `pm list packages ${SUPER_PROXY_PKG}`], 5000).catch(() => '');
  return out.includes(SUPER_PROXY_PKG);
}

async function isVpnActive(adbPath, serial) {
  const tun = await adbCmd(adbPath, serial, ['shell', 'ip addr show tun0 2>&1'], 4000).catch(() => '');
  if (/\binet\b/i.test(tun) && /\bUP\b/i.test(tun)) return true;
  const conn = await adbCmd(adbPath, serial, ['shell', 'dumpsys connectivity | grep -iE "type: VPN.*CONNECTED"'], 4000).catch(() => '');
  return /CONNECTED/i.test(conn);
}

async function getDeviceScreenSize(adbPath, serial) {
  const out = await adbCmd(adbPath, serial, ['shell', 'wm size'], 4000).catch(() => '');
  const m = out.match(/(\d+)x(\d+)/);
  if (m) return { w: Number(m[1]), h: Number(m[2]) };
  return { w: 1080, h: 2340 };
}

async function setSuperProxyVpn(adbPath, serial, enable, log = () => {}) {
  if (!enable) {
    await adbCmd(adbPath, serial, ['shell', `am force-stop ${SUPER_PROXY_PKG}`], 6000).catch(() => {});
    await new Promise(r => setTimeout(r, 700));
    const stillOn = await isVpnActive(adbPath, serial);
    log(stillOn ? '⚠️ Super Proxy VPN still appears active after force-stop.' : '🔌 Super Proxy VPN turned OFF (direct network active).');
    return !stillOn;
  }

  // Turn Super Proxy VPN ON
  const { w, h } = await getDeviceScreenSize(adbPath, serial);
  const startX = Math.round(w * 0.5);
  const startY = Math.round(h * 0.734); // Fallback pill center (540, 1718 on 1080x2340)

  await adbCmd(adbPath, serial, ['shell', `am start -n ${SUPER_PROXY_PKG}/.activity.MainActivity`], 6000).catch(() => {});
  await new Promise(r => setTimeout(r, 1200));

  for (let attempt = 0; attempt < 2; attempt++) {
    let spNodes = await dumpMuMuUiNodes(adbPath, serial, 0).catch(() => []);
    const spLower = getLiteTextLower(spNodes);

    // If Super Proxy opened on the Profiles list ("Default Profile" / "Add proxy") instead of the profile detail page, tap the first profile first!
    let startBtn = findLiteNode(spNodes, { classes: ['Button'], exact: ['start'] });
    const stopBtn = findLiteNode(spNodes, { classes: ['Button'], exact: ['stop'] });
    if (!startBtn && !stopBtn) {
      const profileRow = findLiteNode(spNodes, { partial: ['default profile', 'proxies.', 'http'], maxY: Math.round(h * 0.55) });
      if (profileRow) {
        await tapMuMuNode(adbPath, serial, '0', profileRow);
      } else if (spLower.includes('add proxy') || spLower.includes('proxies')) {
        await tapMuMuXY(adbPath, serial, '0', Math.round(w * 0.5), Math.round(h * 0.16));
      }
      await new Promise(r => setTimeout(r, 900));
      spNodes = await dumpMuMuUiNodes(adbPath, serial, 0).catch(() => []);
      startBtn = findLiteNode(spNodes, { classes: ['Button'], exact: ['start'] });
    }

    if (stopBtn && (await isVpnActive(adbPath, serial))) {
      log('🔌 Super Proxy VPN is already active (tun0 active).');
      return true;
    }

    if (startBtn) {
      await tapMuMuNode(adbPath, serial, '0', startBtn);
    } else if (!stopBtn) {
      await tapMuMuXY(adbPath, serial, '0', startX, startY);
    }

    await new Promise(r => setTimeout(r, 1200));
    // Confirm Android VPN connection request dialog if popped up
    const dlgNodes = await dumpMuMuUiNodes(adbPath, serial, 0).catch(() => []);
    if (dlgNodes.length) {
      const okVpn = dlgNodes.find(n => /android:id\/button1/i.test(n.resId || ''))
        || dlgNodes.find(n => /^ok$/i.test(String(n.text || n.desc || '').trim()));
      if (okVpn) {
        await tapMuMuNode(adbPath, serial, '0', okVpn);
        await new Promise(r => setTimeout(r, 1000));
      }
    }
    for (let wIdx = 0; wIdx < 16; wIdx++) {
      if (await isVpnActive(adbPath, serial)) {
        log('🔌 Super Proxy VPN turned ON (tun0 active).');
        return true;
      }
      await new Promise(r => setTimeout(r, 500));
    }
  }
  log('⚠️ Could not confirm Super Proxy VPN ON after Start tap.');
  return false;
}

function findLiteNode(nodes = [], { exact = [], partial = [], classes = [], pkg = '', clickableOnly = false, minY = 0, maxY = 99999 } = {}) {
  const exactSet = new Set(exact.map(s => String(s).toLowerCase()));
  const partialList = partial.map(s => String(s).toLowerCase());
  const classList = classes.map(s => String(s).toLowerCase());
  const matches = [];

  for (const n of nodes) {
    if (!n || n.bounds.cy < minY || n.bounds.cy > maxY) continue;
    if (pkg && n.pkg !== pkg) continue;
    if (clickableOnly && !n.clickable) continue;
    if (classList.length && !classList.some(c => (n.cls || '').toLowerCase().includes(c))) continue;

    const candidates = [n.text, n.desc].map(v => String(v || '').trim().toLowerCase()).filter(Boolean);
    if (exactSet.size > 0) {
      if (!candidates.some(c => exactSet.has(c))) continue;
    } else if (partialList.length > 0) {
      if (!candidates.some(c => partialList.some(p => c.includes(p)))) continue;
    }
    const rank = n.clickable ? 0 : 1;
    matches.push({ node: n, rank, area: n.bounds.w * n.bounds.h });
  }
  if (!matches.length) return null;
  matches.sort((a, b) => (a.rank - b.rank) || (a.area - b.area));
  return matches[0].node;
}

function getLiteTextLower(nodes = []) {
  return nodes
    .map(n => `${n.text || ''} ${n.desc || ''}`.trim())
    .filter(Boolean)
    .join(' | ')
    .toLowerCase();
}

function isLiteCheckpointText(lower = '') {
  return (
    lower.includes('confirm you') && lower.includes('human')
  ) || lower.includes('we suspended your account')
    || lower.includes('account has been disabled')
    || lower.includes('submit an appeal')
    || lower.includes('days left to appeal')
    || lower.includes('upload an id')
    || lower.includes('upload a photo of yourself')
    || lower.includes('we need more information');
}

function isLiteInvalidNumberText(lower = '') {
  return (
    lower.includes('input mobile number is invalid') ||
    lower.includes('looks like your mobile number may be incorrect') ||
    lower.includes('enter a valid mobile number') ||
    lower.includes('enter a valid phone number') ||
    lower.includes('already in use') ||
    lower.includes('already registered') ||
    lower.includes('recently used') ||
    lower.includes('cannot be used')
  );
}

function isLiteOnboardingPostOtpScreen(nodes = [], lower = '') {
  if (isLiteCheckpointText(lower)) return false;
  if (
    lower.includes('to find friends faster') ||
    lower.includes('allow access to contacts') ||
    lower.includes('add an email address') ||
    lower.includes('add email') ||
    lower.includes('save your login info') ||
    lower.includes('turn on notifications') ||
    lower.includes('create a post') ||
    lower.includes('what\'s on your mind')
  ) {
    return true;
  }
  // Contacts/NUX screen in Facebook Lite renders Bloks ViewGroups without text:
  // top-right Skip + bottom primary button (scaled proportionally across Phone & MuMu resolutions)
  const rootW = nodes[0]?.bounds?.x2 || 1080;
  const rootH = nodes[0]?.bounds?.y2 || 2340;
  const liteNodes = nodes.filter(n => n.pkg === FB_LITE_PKG);
  const hasTopRightBtn = liteNodes.some(n => n.bounds.x1 >= rootW * 0.72 && n.bounds.y1 <= rootH * 0.12 && n.bounds.w <= rootW * 0.28);
  const hasBottomWideBtn = liteNodes.some(n => n.bounds.y1 >= rootH * 0.80 && n.bounds.w >= rootW * 0.65 && n.bounds.h >= 45);
  const hasEdit = liteNodes.some(n => /edittext/i.test(n.cls || ''));
  const hasSignupWords = lower.includes('confirmation code') ||
    lower.includes('agree to facebook') ||
    lower.includes('create a password') ||
    lower.includes('mobile number') ||
    lower.includes('create new account') ||
    lower.includes('forgotten password');
  return !hasEdit && !hasSignupWords && liteNodes.length >= 3 && (hasTopRightBtn && hasBottomWideBtn);
}

async function detectLiteDisplayId(adbPath, serial, isRealDevice = false) {
  if (isRealDevice) return '0';
  try {
    const out = await adbCmd(adbPath, serial, ['shell', `dumpsys activity activities | grep -E "Display #|${FB_LITE_PKG}"`], 5000);
    let curDisp = '0';
    for (const line of out.split(/\r?\n/)) {
      const dm = line.match(/Display #(\d+)/);
      if (dm) curDisp = dm[1];
      if (line.includes(FB_LITE_PKG)) return curDisp;
    }
  } catch {}
  return '0';
}

async function clearAndLaunchFbLite(adbPath, serial, isRealDevice = false) {
  await adbCmd(adbPath, serial, ['shell', `pm clear ${FB_LITE_PKG}`], 12000).catch(() => {});
  await new Promise(r => setTimeout(r, 400));
  // Ensure screen is awake
  const pwr = await adbCmd(adbPath, serial, ['shell', 'dumpsys power | grep mWakefulness'], 4000).catch(() => '');
  if (/Asleep|Dozing/i.test(pwr)) {
    await adbCmd(adbPath, serial, ['shell', 'input keyevent 224'], 4000).catch(() => {});
    await new Promise(r => setTimeout(r, 300));
  }
  await adbCmd(adbPath, serial, ['shell', `monkey -p ${FB_LITE_PKG} -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1`], 10000).catch(() => {});
  // Wait for 5-dot Meta splash animation to finish so uiautomator dump never hangs waiting for idle animation
  await new Promise(r => setTimeout(r, 3800));
  const dispId = await detectLiteDisplayId(adbPath, serial, isRealDevice);
  const pfx = dispCmdPrefix(dispId);
  for (let i = 0; i < 8; i++) {
    const focus = await adbCmd(adbPath, serial, ['shell', 'dumpsys window windows | grep -E "mCurrentFocus|mFocusedApp"'], 3500).catch(() => '');
    if (focus.includes('com.google.android.gms')) {
      // Google account picker popped up immediately — dismiss with Back right away!
      await adbCmd(adbPath, serial, ['shell', `input ${pfx}keyevent 4`], 3500).catch(() => {});
      await new Promise(r => setTimeout(r, 350));
      break;
    }
    if (focus.includes(FB_LITE_PKG)) break;
    await new Promise(r => setTimeout(r, 400));
  }
  return dispId;
}

async function clearLiteEditAndType(adbPath, serial, dispId, editNode, value, { maxClear = 32, forceClear = false } = {}) {
  const pfx = dispCmdPrefix(dispId);
  await tapMuMuNode(adbPath, serial, dispId, editNode);
  await new Promise(r => setTimeout(r, 220));
  const existing = String(editNode.text || '').trim();
  if (forceClear || existing.length > 0) {
    const dels = Array(Math.min(maxClear, Math.max(18, existing.length + 8))).fill('67').join(' ');
    await adbCmd(adbPath, serial, ['shell', `input ${pfx}keyevent 123 && input ${pfx}keyevent ${dels}`], 8000).catch(() => {});
    await new Promise(r => setTimeout(r, 180));
  }
  if (value !== undefined && value !== null && String(value).length > 0) {
    await adbCmd(adbPath, serial, ['shell', `input ${pfx}text ${escapeAdbInputText(String(value))}`], 12000);
    await new Promise(r => setTimeout(r, 260));
  }
}

async function readAndroidClipboardText(adbPath, serial) {
  try {
    const sdkRaw = await adbCmd(adbPath, serial, ['shell', 'getprop ro.build.version.sdk'], 3500).catch(() => '29');
    const sdk = parseInt(String(sdkRaw || '29').trim(), 10) || 29;
    // Android 10+ (API 29+) IClipboard: 1=setPrimaryClip, 2=clearPrimaryClip, 3=getPrimaryClip
    // Android <= 9 (API <= 28) IClipboard: 1=setPrimaryClip, 2=getPrimaryClip
    const txCode = sdk >= 29 ? '3' : '2';
    const raw = await adbCmd(
      adbPath,
      serial,
      ['shell', `service call clipboard ${txCode} s16 com.android.shell i32 0`],
      4500
    ).catch(() => '');
    if (!raw || !raw.includes('Parcel(')) return '';

    const chars = [];
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/0x[0-9a-fA-F]+:\s+([0-9a-fA-F]{8}(?:\s+[0-9a-fA-F]{8})*)/);
      if (!m) continue;
      for (const wordHex of m[1].trim().split(/\s+/)) {
        const val = parseInt(wordHex, 16);
        if (!Number.isFinite(val)) continue;
        const c1 = val & 0xffff;
        const c2 = (val >>> 16) & 0xffff;
        if (c1 >= 32 && c1 <= 126) chars.push(String.fromCharCode(c1));
        else if (c1 === 0 && chars.length > 0) chars.push(' ');
        if (c2 >= 32 && c2 <= 126) chars.push(String.fromCharCode(c2));
        else if (c2 === 0 && chars.length > 0) chars.push(' ');
      }
    }
    return chars.join('').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}

function extractUidFromTextOrUrl(text = '') {
  const s = String(text || '');
  if (!s) return '';
  const mId = s.match(/(?:profile\.php\?[^#\s]*?[?&]id=|fb:\/\/profile\/)(\d{6,25})/i);
  if (mId) return mId[1];
  const mUrl = s.match(/facebook\.com\/(?:profile\.php\?id=)?(\d{8,25})\b/i);
  if (mUrl) return mUrl[1];
  return '';
}

async function extractUidInsideFbLiteOnDevice({
  adbPath,
  serial,
  dispId = '0',
  fullName = '',
  log = () => {}
}) {
  const pfx = dispCmdPrefix(dispId);
  const tapNode = (node) => tapMuMuNode(adbPath, serial, dispId, node);
  const startedAt = Date.now();
  const maxWaitMs = 40000;
  let deepLinkTried = false;
  let menuTapped = false;
  let profileOpened = false;
  let moreTappedCount = 0;
  let copyTappedCount = 0;
  let pasteFallbackTried = false;
  let lastAction = '';

  const fullNameLower = String(fullName || '').trim().toLowerCase();

  while (Date.now() - startedAt < maxWaitMs) {
    const nodes = await dumpMuMuUiNodes(adbPath, serial, 0);
    if (!nodes.length) {
      await new Promise(r => setTimeout(r, 550));
      continue;
    }
    const lower = getLiteTextLower(nodes);

    if (isLiteCheckpointText(lower)) {
      return { checkpoint: true, reason: 'Facebook Lite hit Checkpoint right after OTP confirmation.' };
    }

    // Direct match if profile link or numeric UID URL is already visible on screen
    for (const n of nodes) {
      const uidDirect = extractUidFromTextOrUrl(n.text) || extractUidFromTextOrUrl(n.desc);
      if (uidDirect) {
        return { uid: uidDirect };
      }
    }

    // Dismiss Google Smart Lock overlay
    const hasGmsOverlay = nodes.some(n => n.pkg === 'com.google.android.gms')
      || (lower.includes('choose an account') && (lower.includes('to continue to lite') || lower.includes('sign in with google')))
      || lower.includes('none of the above');
    if (hasGmsOverlay) {
      const gmsCancel = findLiteNode(nodes, { pkg: 'com.google.android.gms', exact: ['cancel', 'close', 'dismiss', 'none of the above'] })
        || findLiteNode(nodes, { exact: ['cancel', 'none of the above'] });
      if (gmsCancel) await tapNode(gmsCancel);
      else await adbCmd(adbPath, serial, ['shell', `input ${pfx}keyevent 4`], 3500).catch(() => {});
      await new Promise(r => setTimeout(r, 350));
      continue;
    }

    // Deny Android runtime permission popups
    if (nodes.some(n => /permissioncontroller|packageinstaller/i.test(n.pkg || '')) || lower.includes('allow lite to access')) {
      const permDeny = nodes.find(n => /permission_deny/i.test(n.resId || ''))
        || findLiteNode(nodes, { exact: ['deny', 'don\'t allow', 'deny & don\'t ask again'] });
      if (permDeny) {
        await tapNode(permDeny);
        await new Promise(r => setTimeout(r, 300));
        continue;
      }
    }

    // Check if an EditText currently has a pasted Facebook link (paste fallback)
    for (const n of nodes) {
      if (/edittext/i.test(n.cls || '') && /facebook\.com/i.test(String(n.text || ''))) {
        const pastedUid = extractUidFromTextOrUrl(n.text);
        if (pastedUid) return { uid: pastedUid };
      }
    }

    // Step A: Profile Settings / More menu -> tap "Copy link" / "Copy link to profile"
    const copyLinkBtn = findLiteNode(nodes, { exact: ['copy link to profile', 'copy link'] })
      || findLiteNode(nodes, { partial: ['copy link to profile', 'copy link'] });
    if (copyLinkBtn && copyTappedCount < 2) {
      copyTappedCount++;
      lastAction = 'copy_link';
      await tapNode(copyLinkBtn);
      log('🔗 Tapped "Copy link to profile"...');
      await new Promise(r => setTimeout(r, 650));

      const clipText = await readAndroidClipboardText(adbPath, serial);
      const clipUid = extractUidFromTextOrUrl(clipText);
      if (clipUid) {
        return { uid: clipUid };
      }

      // Fallback on Android ROMs where clipboard parcel read is empty: go to Search box & paste (KEYCODE_PASTE = 279)
      if (!pasteFallbackTried) {
        pasteFallbackTried = true;
        await adbCmd(adbPath, serial, ['shell', `input ${pfx}keyevent 4`], 3500).catch(() => {});
        await new Promise(r => setTimeout(r, 450));
        const sNodes = await dumpMuMuUiNodes(adbPath, serial, 0);
        const searchBtn = findLiteNode(sNodes, { exact: ['search', 'search facebook'] })
          || findLiteNode(sNodes, { partial: ['search'] });
        if (searchBtn) {
          await tapNode(searchBtn);
          await new Promise(r => setTimeout(r, 600));
          await adbCmd(adbPath, serial, ['shell', `input ${pfx}keyevent 279`], 4000).catch(() => {});
          await new Promise(r => setTimeout(r, 450));
          const pNodes = await dumpMuMuUiNodes(adbPath, serial, 0);
          for (const pn of pNodes) {
            const u = extractUidFromTextOrUrl(pn.text) || extractUidFromTextOrUrl(pn.desc);
            if (u) return { uid: u };
          }
        }
      }
      continue;
    }

    // Step B: On Profile screen ("Edit profile" / "Add to story") -> tap "..." / More button next to it
    const editProfNode = findLiteNode(nodes, { exact: ['edit profile'] })
      || findLiteNode(nodes, { partial: ['edit profile'] });
    const addStoryNode = findLiteNode(nodes, { exact: ['add to story'] });
    if ((editProfNode || addStoryNode) && moreTappedCount < 3) {
      profileOpened = true;
      moreTappedCount++;
      lastAction = 'profile_more';
      const refNode = editProfNode || addStoryNode;
      const rootW = nodes[0]?.bounds?.x2 || 1080;
      const bandMinY = refNode.bounds.y1 - 24;
      const bandMaxY = refNode.bounds.y2 + 24;
      const moreBtn = findLiteNode(nodes, { exact: ['more', 'profile settings', 'see more', '...'] })
        || findLiteNode(nodes, { partial: ['more options', 'profile settings', 'three dots'] })
        || nodes.find(n =>
          n.pkg === FB_LITE_PKG &&
          n.clickable &&
          n.bounds.x1 >= refNode.bounds.x2 - 8 &&
          n.bounds.cy >= bandMinY &&
          n.bounds.cy <= bandMaxY &&
          n.bounds.w <= Math.round(rootW * 0.22)
        );
      if (moreBtn) {
        await tapNode(moreBtn);
        log('⋯ Opened Profile More / Settings menu...');
        await new Promise(r => setTimeout(r, 850));
        continue;
      }
    }

    // Step C: Onboarding NUX screens ("Skip" / "Not now" / "OK" / "Save")
    const skipBtn = findLiteNode(nodes, { exact: ['skip', 'not now'] })
      || findLiteNode(nodes, { classes: ['Button'], partial: ['skip', 'not now'] });
    if (skipBtn && !lower.includes('edit profile')) {
      lastAction = 'skip_nux';
      await tapNode(skipBtn);
      log('⏭️ Skipped post-OTP onboarding step...');
      await new Promise(r => setTimeout(r, 850));
      continue;
    }

    const okSaveBtn = findLiteNode(nodes, { classes: ['Button', 'TextView'], exact: ['ok', 'save'] });
    if (okSaveBtn && (lower.includes('save your login') || lower.includes('one-tap') || lower.includes('login info') || lower.includes('turn on notifications'))) {
      await tapNode(okSaveBtn);
      await new Promise(r => setTimeout(r, 850));
      continue;
    }

    // Bloks Contacts NUX screen (top-right Skip + bottom-wide primary button with no text labels)
    if (isLiteOnboardingPostOtpScreen(nodes, lower) && !lower.includes('what\'s on your mind') && !menuTapped && !profileOpened) {
      const rootW = nodes[0]?.bounds?.x2 || 1080;
      const rootH = nodes[0]?.bounds?.y2 || 2340;
      const topRightSkip = nodes.find(n =>
        n.pkg === FB_LITE_PKG &&
        n.bounds.x1 >= rootW * 0.72 &&
        n.bounds.y1 <= rootH * 0.14 &&
        n.bounds.w <= rootW * 0.28 &&
        (n.clickable || /viewgroup|button|textview/i.test(n.cls || ''))
      );
      if (topRightSkip) {
        lastAction = 'bloks_skip';
        await tapNode(topRightSkip);
        log('⏭️ Skipped Contacts / Email NUX screen...');
        await new Promise(r => setTimeout(r, 950));
        continue;
      }
    }

    // Step D: If inside Menu screen -> tap profile card ("See your profile" / "View your profile" / fullName)
    if (lower.includes('settings & privacy') || lower.includes('log out') || lower.includes('see your profile') || lower.includes('view your profile') || (fullNameLower && lower.includes(fullNameLower))) {
      const myProfBtn = findLiteNode(nodes, { partial: ['see your profile', 'view your profile'] })
        || (fullNameLower ? findLiteNode(nodes, { partial: [fullNameLower] }) : null);
      if (myProfBtn && !profileOpened) {
        lastAction = 'open_profile_from_menu';
        await tapNode(myProfBtn);
        log('👤 Opening profile from Facebook Lite menu...');
        await new Promise(r => setTimeout(r, 1100));
        continue;
      }
    }

    // Step E: On Home Feed -> open own Profile (via fb://profile deep link or Menu/Profile icon)
    const onHomeFeed = lower.includes('what\'s on your mind') || lower.includes('create a post') || lower.includes('reels') || lower.includes('stories');
    if (onHomeFeed && !deepLinkTried) {
      deepLinkTried = true;
      lastAction = 'deeplink_profile';
      await adbCmd(adbPath, serial, ['shell', `am start -a android.intent.action.VIEW -d "fb://profile" ${FB_LITE_PKG} >/dev/null 2>&1`], 6000).catch(() => {});
      log('👤 Opening Facebook Lite Profile to read UID...');
      await new Promise(r => setTimeout(r, 1300));
      continue;
    }

    if ((onHomeFeed || deepLinkTried) && !menuTapped) {
      const menuBtn = findLiteNode(nodes, { exact: ['menu', 'navigation menu', 'open navigation menu'] })
        || findLiteNode(nodes, { partial: ['go to profile', 'your profile', 'navigation menu'] });
      if (menuBtn) {
        menuTapped = true;
        lastAction = 'open_menu';
        await tapNode(menuBtn);
        await new Promise(r => setTimeout(r, 900));
        continue;
      }
      // Fallback: tap top-right Menu tab icon on Facebook Lite nav bar
      const rootW = nodes[0]?.bounds?.x2 || 1080;
      const rootH = nodes[0]?.bounds?.y2 || 2340;
      const topRightMenu = nodes.find(n =>
        n.pkg === FB_LITE_PKG &&
        n.clickable &&
        n.bounds.x1 >= rootW * 0.80 &&
        n.bounds.y1 >= rootH * 0.06 &&
        n.bounds.y2 <= rootH * 0.16 &&
        n.bounds.w <= rootW * 0.22
      );
      if (topRightMenu) {
        menuTapped = true;
        lastAction = 'open_menu_topright';
        await tapNode(topRightMenu);
        await new Promise(r => setTimeout(r, 900));
        continue;
      }
    }

    await new Promise(r => setTimeout(r, 650));
  }

  // Save final XML snapshot for quick diagnosis if UID could not be read
  try {
    const dbgXml = await adbCmd(adbPath, serial, ['exec-out', 'uiautomator dump /dev/tty'], 5000).catch(() => '');
    if (dbgXml && dbgXml.includes('<hierarchy')) {
      const dbgPath = path.join(storageRoot, 'data', 'lite-uid-debug.xml');
      fs.mkdirSync(path.dirname(dbgPath), { recursive: true });
      fs.writeFileSync(dbgPath, dbgXml, 'utf8');
    }
  } catch {}

  return { uid: '', lastAction };
}

async function runSingleFbLiteAccount(job, item, device, helpers = {}) {
  const {
    adbPath,
    slotIndex = 0,
    phoneIdOnly = false,
    parsedProxy = null,
    stickySessionsEnabled = false,
    applyProxyStickySession,
    generateRandomPersonName,
    resolveCreatorNameAndGender,
    generateRandomPassword,
    waitIfPaused,
    pauseFbCreatorJob,
    saveAndSyncCreatorReport,
    enqueueBgExtraction,
    logJob
  } = helpers;

  const serial = device.serial;
  const isRealDevice = !!device.isRealDevice;
  const devLabel = device.name || serial;
  const log = (msg) => logJob(job, `[#${item.index + 1}] [${devLabel}] ${msg}`);
  const sheetUrl = job.payload?.sheetUrl || loadSheetUrl() || '';

  let dispId = '0';
  let activeBridge = null;
  let activeReversePort = 0;
  let routedItemProxy = null;
  let agreeProxyActivated = false;
  let agreeVpnEnabledByUs = false;
  let agreePhaseActive = false;
  let postAgreeProxyDisabled = false;

  const rawPhone = String(item.phone || '').trim().replace(/[^\d+]/g, '');
  if (!rawPhone) {
    throw new Error('No mobile number provided in queue.');
  }
  const phoneForLite = rawPhone.startsWith('+') ? rawPhone : `+${rawPhone}`;
  const cleanNumForSheet = phoneForLite.replace(/^\+/, '');

  const person = typeof resolveCreatorNameAndGender === 'function'
    ? resolveCreatorNameAndGender({
        itemIndex: item.index,
        payload: job.payload,
        defaultAutoGender: 'random',
        prevName: String(item.femaleName || '').trim()
      })
    : (() => {
        const g = Math.random() < 0.5 ? 'male' : 'female';
        const p = generateRandomPersonName(g);
        return { ...p, gender: g, genderLabel: g === 'male' ? 'Male' : 'Female', usedCustomName: false };
      })();
  const fullName = person.fullName;
  const genderLabel = person.genderLabel || (person.gender === 'male' ? 'Male' : 'Female');
  item.gender = genderLabel;
  let password = (job.payload?.randomPassword && typeof generateRandomPassword === 'function')
    ? generateRandomPassword()
    : (String(job.payload?.password || '').trim() || 'Sumon@17');

  item.password = password;
  item.femaleName = fullName;
  item.profileName = `fb-lite-${crypto.randomBytes(3).toString('hex')}`;
  item.state = 'running';

  let otpSubmitted = false;
  let reportEntrySaved = false;

  const failLiteAccount = async (stage, reason, uid = '') => {
    item.state = 'failed';
    item.failStage = stage;
    item.failReason = reason;
    item.error = reason;
    if (uid) item.uid = uid;
    job.failed++;
    log(`⛔ [${stage}] ${reason}`);
    if (!reportEntrySaved) {
      await saveAndSyncCreatorReport(sheetUrl, {
        number: cleanNumForSheet,
        otp: item.otp,
        femaleName: fullName,
        profileName: item.profileName,
        uid: uid || '',
        pass: password,
        twoFactor: '',
        status: 'failed',
        stage,
        reason
      }, log);
      reportEntrySaved = true;
    }
    return 'failed';
  };

  const routeToolProxyOnDevice = async (sessionTagPrefix = 'lite') => {
    if (!parsedProxy) return false;
    if (activeReversePort > 0 && activeBridge) return true;
    routedItemProxy = (stickySessionsEnabled && typeof applyProxyStickySession === 'function')
      ? applyProxyStickySession(parsedProxy, `${sessionTagPrefix}${item.index}x${crypto.randomBytes(3).toString('hex')}`)
      : parsedProxy;
    activeBridge = await createProxyBridge(routedItemProxy);
    if (!activeBridge || !activeBridge.port) {
      throw new Error('Could not start local proxy bridge for ADB device.');
    }
    activeReversePort = activeBridge.port;
    await adbCmd(adbPath, serial, ['reverse', `tcp:${activeReversePort}`, `tcp:${activeReversePort}`], 6000);
    await adbCmd(adbPath, serial, ['shell', `settings put global http_proxy 127.0.0.1:${activeReversePort}`], 6000);
    if (stickySessionsEnabled && routedItemProxy.username && routedItemProxy.username !== parsedProxy.username) {
      log(`🔒 Dedicated Sticky Proxy Routed: ${routedItemProxy.username} (127.0.0.1:${activeReversePort})`);
    } else {
      log(`🔒 Proxy Routed: ${routedItemProxy.scheme}://${routedItemProxy.host}:${routedItemProxy.port} (127.0.0.1:${activeReversePort})`);
    }
    await new Promise(r => setTimeout(r, 350));
    return true;
  };

  const disableDeviceProxyInPlace = async (reason = '') => {
    let disabledAny = false;
    if (activeReversePort > 0 || activeBridge) {
      const prevPort = activeReversePort;
      activeReversePort = 0;
      await adbCmd(adbPath, serial, ['shell', 'settings put global http_proxy :0'], 4000).catch(() => {});
      if (prevPort > 0) {
        await adbCmd(adbPath, serial, ['reverse', '--remove', `tcp:${prevPort}`], 4000).catch(() => {});
      }
      if (activeBridge) {
        try { activeBridge.close(); } catch {}
        activeBridge = null;
      }
      disabledAny = true;
    }
    if (isRealDevice && (await isVpnActive(adbPath, serial))) {
      await setSuperProxyVpn(adbPath, serial, false, log);
      agreeVpnEnabledByUs = false;
      disabledAny = true;
    }
    if (disabledAny && reason) {
      log(`🔌 [${reason}] Proxy OFF করা হয়েছে — এই পেজ থেকেই পরের ধাপ চালানো হচ্ছে...`);
    }
    return disabledAny;
  };

  const enableProxyInPlaceForAgree = async (reason = 'Stuck on I agree') => {
    if (parsedProxy) {
      log(`🔒 [${reason}] "I agree" পার হতে Proxy ON করা হচ্ছে (পেজ রিসেট ছাড়াই)...`);
      await routeToolProxyOnDevice('liteagree');
      return true;
    }
    if (await isSuperProxyInstalled(adbPath, serial)) {
      const alreadyOn = await isVpnActive(adbPath, serial);
      if (alreadyOn) {
        log(`🔌 [${reason}] Super Proxy VPN আগেই ON আছে — একই পেজ থেকে আবার চেষ্টা করা হচ্ছে...`);
        return false;
      }
      log(`🔌 [${reason}] "I agree" আটকে যাওয়ায় Super Proxy VPN ON করা হচ্ছে (পেজ রিসেট ছাড়াই)...`);
      const turnedOn = await setSuperProxyVpn(adbPath, serial, true, log);
      if (turnedOn) agreeVpnEnabledByUs = true;
      // Switch right back to Facebook Lite's exact existing task without clearing state
      await adbCmd(
        adbPath,
        serial,
        ['shell', `am start --activity-reorder-to-front -n ${FB_LITE_PKG}/.MainActivity >/dev/null 2>&1`],
        6000
      ).catch(() => {});
      await new Promise(r => setTimeout(r, 950));
      return turnedOn;
    }
    return false;
  };

  const tryPreOtpRecovery = async (reason) => {
    if (otpSubmitted) return null;

    // On Real Phone without tool proxy: if we already tried Direct + Proxy ON at "I agree", don't loop again with VPN ON
    if (isRealDevice && !parsedProxy && agreeProxyActivated) {
      return null;
    }

    // 1. If device has Super Proxy VPN app (non-real Android / pre-agree bounce), toggle VPN OFF/ON
    const togglesUsed = Number(item._liteVpnToggles || 0);
    if (!parsedProxy && togglesUsed < 2) {
      const hasSp = await isSuperProxyInstalled(adbPath, serial);
      if (hasSp) {
        const vpnOn = await isVpnActive(adbPath, serial);
        item._liteVpnToggles = togglesUsed + 1;
        if (vpnOn) {
          log(`🔄 [${reason}] Super Proxy VPN is ON — turning Super Proxy OFF & retrying SAME number (${phoneForLite})...`);
          await setSuperProxyVpn(adbPath, serial, false, log);
        } else {
          if (isRealDevice) {
            return null;
          }
          log(`🔄 [${reason}] Super Proxy VPN is OFF — turning Super Proxy ON & retrying SAME number (${phoneForLite})...`);
          await setSuperProxyVpn(adbPath, serial, true, log);
        }
        await adbCmd(adbPath, serial, ['shell', `pm clear ${FB_LITE_PKG}`], 8000).catch(() => {});
        return 'pre_otp_retry_same';
      }
    }

    // 2. If Tool Sticky Proxy is active (e.g. MuMu Player), rotate to a NEW Sticky Proxy IP & retry SAME number
    const proxyRetries = Number(item._liteProxyRetries || 0);
    if (parsedProxy && proxyRetries < 1) {
      item._liteProxyRetries = proxyRetries + 1;
      log(`🔄 [${reason}] OTP unused — clearing Lite & rotating to NEW Sticky Proxy IP for SAME number (${phoneForLite})...`);
      await adbCmd(adbPath, serial, ['shell', `pm clear ${FB_LITE_PKG}`], 8000).catch(() => {});
      return 'pre_otp_retry_same';
    }

    return null;
  };

  try {
    const pkgList = await adbCmd(adbPath, serial, ['shell', `pm list packages ${FB_LITE_PKG}`], 6000).catch(() => '');
    if (!pkgList.includes(FB_LITE_PKG)) {
      throw new Error(`Facebook Lite (${FB_LITE_PKG}) is not installed on ${devLabel}.`);
    }

    // Real Phone starts with Proxy OFF ("always proxy use kora jabe na") and only enables it if stuck at "I agree".
    // MuMu Player routes per-instance Sticky Proxy upfront so parallel emulators don't collide on 1 PC IP.
    if (parsedProxy && !isRealDevice) {
      await routeToolProxyOnDevice('lite');
    } else {
      const curProxy = await adbCmd(adbPath, serial, ['shell', 'settings get global http_proxy'], 4000).catch(() => '');
      if (/^127\.0\.0\.1:\d+/.test(curProxy.trim())) {
        await adbCmd(adbPath, serial, ['shell', 'settings put global http_proxy :0'], 4000).catch(() => {});
      }
      if (isRealDevice && (await isVpnActive(adbPath, serial))) {
        log('🔌 Real Phone: শুরুতে Super Proxy VPN OFF করা হচ্ছে (দরকার হলে শুধু I agree-তে অন হবে)...');
        await setSuperProxyVpn(adbPath, serial, false, log);
      }
    }

    log(`🧹 Clearing Facebook Lite data & launching fresh (${phoneForLite} | ${fullName} | ${genderLabel})...`);
    dispId = await clearAndLaunchFbLite(adbPath, serial, isRealDevice);
    const tapNode = (n) => tapMuMuNode(adbPath, serial, dispId, n);
    const pfx = dispCmdPrefix(dispId);

    let nameFilled = false;
    let dobNextClicks = 0;
    let ageFilled = false;
    let genderSelected = false;
    let phoneFilled = false;
    let phoneAttempts = 0;
    let passFilled = false;
    let passAssociatedRetries = 0;
    let agreeClicks = 0;
    let lastAgreeAt = 0;
    let smsSelected = false;
    let otpNextRetried = false;
    let lastOtpActionAt = 0;
    let postOtpSeenCount = 0;
    let screenBounceRetried = false;
    let launcherMissCount = 0;

    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      await waitIfPaused(job);
      if (job.stopRequested || job.controller.signal.aborted) {
        throw new Error('Cancelled by user');
      }

      let nodes = await dumpMuMuUiNodes(adbPath, serial, 0);
      if (!nodes.length) {
        await new Promise(r => setTimeout(r, 450));
        continue;
      }

      const lower = getLiteTextLower(nodes);

      // Recover automatically if Facebook Lite crashed / minimized back to Android Home Launcher
      const hasKnownApp = nodes.some(n =>
        n.pkg === FB_LITE_PKG ||
        n.pkg === 'com.google.android.gms' ||
        /permissioncontroller|packageinstaller/i.test(n.pkg || '') ||
        n.pkg === SUPER_PROXY_PKG
      );
      if (!hasKnownApp) {
        launcherMissCount++;
        if (launcherMissCount >= 2) {
          launcherMissCount = 0;
          log('🔄 Facebook Lite closed to Home — restoring task...');
          await adbCmd(
            adbPath,
            serial,
            ['shell', `am start --activity-reorder-to-front -n ${FB_LITE_PKG}/.MainActivity >/dev/null 2>&1 || monkey -p ${FB_LITE_PKG} -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1`],
            8000
          ).catch(() => {});
          await new Promise(r => setTimeout(r, 2200));
          continue;
        }
        await new Promise(r => setTimeout(r, 700));
        continue;
      }
      launcherMissCount = 0;

      // 0. Check Checkpoint / Blocked
      if (isLiteCheckpointText(lower)) {
        return await failLiteAccount('Checkpoint', 'Account blocked by Facebook Lite Checkpoint ("Confirm you\'re human" / Suspended).');
      }

      // 1. Always immediately close Google Smart Lock / Account picker popup (com.google.android.gms)
      const hasGmsOverlay = nodes.some(n => n.pkg === 'com.google.android.gms')
        || (lower.includes('choose an account') && (lower.includes('to continue to lite') || lower.includes('sign in with google')))
        || lower.includes('none of the above');
      if (hasGmsOverlay) {
        if (otpSubmitted) {
          postOtpSeenCount++;
          if (postOtpSeenCount >= 2) {
            log(`✅ Account OTP confirmed on Facebook Lite (${phoneForLite})!`);
            break;
          }
        }
        const gmsCancel = findLiteNode(nodes, { pkg: 'com.google.android.gms', exact: ['cancel', 'close', 'dismiss', 'none of the above'] })
          || findLiteNode(nodes, { pkg: 'com.google.android.gms', partial: ['cancel', 'close', 'dismiss', 'none of the above'] })
          || findLiteNode(nodes, { exact: ['cancel', 'none of the above'] });
        if (gmsCancel) {
          await tapNode(gmsCancel);
        } else {
          await adbCmd(adbPath, serial, ['shell', `input ${pfx}keyevent 4`], 4000).catch(() => {});
        }
        log('✖️ Closed Google account popup immediately...');
        await new Promise(r => setTimeout(r, 280));
        continue;
      }

      // 2. Dismiss Android runtime permission dialogs (DENY / Don't allow across all Android permission packages)
      const isPermPopup = nodes.some(n => /permissioncontroller|packageinstaller/i.test(n.pkg || ''))
        || lower.includes('allow lite to access');
      if (isPermPopup) {
        const permDeny = nodes.find(n => /permission_deny/i.test(n.resId || ''))
          || findLiteNode(nodes, { exact: ['deny', 'don\'t allow', 'deny & don\'t ask again'] })
          || findLiteNode(nodes, { partial: ['don\'t allow', 'deny'] });
        if (permDeny) {
          const permPrompt = nodes.find(n => /allow|access/i.test(n.text || '') && (n.text || '').length > 10)?.text || '';
          await tapNode(permDeny);
          log(`🚫 Denied permission${permPrompt ? `: "${permPrompt}"` : ''}...`);
          await new Promise(r => setTimeout(r, 280));
          continue;
        }
      }

      // If "I agree" moved to ANY next screen/portion, turn Proxy OFF immediately right where we are!
      const isCurrentlyOnAgreeScreen = lower.includes('agree to facebook\'s terms') || !!findLiteNode(nodes, { classes: ['Button'], exact: ['i agree'] });
      if (agreePhaseActive && !isCurrentlyOnAgreeScreen && !postAgreeProxyDisabled && nodes.some(n => n.pkg === FB_LITE_PKG)) {
        const landedNextScreen =
          lower.includes('confirm your mobile') ||
          lower.includes('choose how you want to confirm') ||
          lower.includes('send code via sms') ||
          lower.includes('confirmation code') ||
          lower.includes('what\'s your mobile') ||
          lower.includes('unable to confirm') ||
          isLiteCheckpointText(lower) ||
          isLiteOnboardingPostOtpScreen(nodes, lower) ||
          lower.trim().length > 18;
        if (landedNextScreen) {
          postAgreeProxyDisabled = true;
          if (isRealDevice) {
            await disableDeviceProxyInPlace('I agree পার হয়েছে');
          }
        }
      }

      // 3. Check Post-OTP Success (Contacts / Add Email / NUX / Home)
      if (otpSubmitted) {
        if (isLiteCheckpointText(lower)) {
          return await failLiteAccount('Checkpoint', 'Facebook Lite hit Checkpoint after OTP.');
        }

        const isStillOtp = lower.includes('enter the confirmation code') || lower.includes('confirmation code');
        if (isStillOtp) {
          if (lower.includes('incorrect') || lower.includes('invalid') || lower.includes('doesn\'t match') || lower.includes('didn\'t match') || lower.includes('expired')) {
            return await failLiteAccount('OTP Rejected', `Facebook Lite rejected OTP "${item.otp}".`);
          }
          if (!otpNextRetried && Date.now() - lastOtpActionAt > 7500) {
            otpNextRetried = true;
            const retryNext = findLiteNode(nodes, { classes: ['Button'], exact: ['next', 'continue', 'confirm'] });
            if (retryNext) {
              await tapNode(retryNext);
              lastOtpActionAt = Date.now();
              log('🔁 OTP screen still open — re-tapped "Next"...');
            }
          }
          await new Promise(r => setTimeout(r, 700));
          continue;
        }

        if (isLiteRateLimitOrBlockedText(lower)) {
          return await failLiteAccount('Checkpoint', 'Facebook Lite showed block/error after OTP.');
        }

        const stillOnSignupForm = lower.includes('agree to facebook') ||
          lower.includes('create a password') ||
          lower.includes('what\'s your') ||
          lower.includes('confirm your mobile') ||
          lower.includes('create new account') ||
          lower.includes('forgotten password');

        if (isLiteOnboardingPostOtpScreen(nodes, lower)) {
          log(`✅ Account OTP confirmed on Facebook Lite (${phoneForLite})!`);
          break;
        }

        if (!stillOnSignupForm && nodes.some(n => n.pkg === FB_LITE_PKG)) {
          postOtpSeenCount++;
          if (postOtpSeenCount >= 2) {
            log(`✅ Account OTP confirmed on Facebook Lite (${phoneForLite})!`);
            break;
          }
        }

        // Wait during dark loading / transition
        await new Promise(r => setTimeout(r, 800));
        continue;
      }

      // 4. Launch Screen -> Create new account
      const createBtn = findLiteNode(nodes, { classes: ['Button'], exact: ['create new account'] });
      if (createBtn && !nameFilled) {
        await tapNode(createBtn);
        log('📱 Tapped "Create new account"...');
        await new Promise(r => setTimeout(r, 750));
        continue;
      }

      // 5. Meta Welcome -> Get Started
      const getStartedBtn = findLiteNode(nodes, { classes: ['Button'], exact: ['get started'] });
      if (getStartedBtn) {
        await tapNode(getStartedBtn);
        log('📱 Tapped "Get Started"...');
        await new Promise(r => setTimeout(r, 750));
        continue;
      }

      // 6. Email auto-fill prompt -> SKIP
      const skipEmailBtn = findLiteNode(nodes, { classes: ['Button'], exact: ['skip'] });
      if (skipEmailBtn && (lower.includes('choose an email') || lower.includes('auto-fill'))) {
        await tapNode(skipEmailBtn);
        log('⏭️ Skipped email auto-fill dialog...');
        await new Promise(r => setTimeout(r, 450));
        continue;
      }

      // 7. What's your name?
      if (lower.includes('what\'s your name')) {
        const edits = nodes.filter(n => /edittext/i.test(n.cls || ''));
        if (edits.length >= 2) {
          if (!nameFilled) {
            log(`✍️ Typing name: "${person.firstName} ${person.lastName}"...`);
            await clearLiteEditAndType(adbPath, serial, dispId, edits[0], person.firstName);
            await clearLiteEditAndType(adbPath, serial, dispId, edits[1], person.lastName);
            nameFilled = true;
          }
          const nextBtn = findLiteNode(nodes, { classes: ['Button'], exact: ['next'] });
          if (nextBtn) {
            await tapNode(nextBtn);
            await new Promise(r => setTimeout(r, 550));
            continue;
          }
        }
      }

      // 8. What's your date of birth / What's your birthday? -> Tap Next twice quickly to switch to "How old are you?"
      if ((lower.includes('what\'s your date of birth') || lower.includes('what\'s your birthday')) && !lower.includes('how old are you')) {
        const cancelPicker = findLiteNode(nodes, { classes: ['Button'], exact: ['cancel'] });
        if (cancelPicker && lower.includes('set date')) {
          await tapNode(cancelPicker);
          await new Promise(r => setTimeout(r, 350));
          continue;
        }
        const nextBtn = findLiteNode(nodes, { classes: ['Button'], exact: ['next'] });
        if (nextBtn && dobNextClicks < 3) {
          dobNextClicks++;
          await tapNode(nextBtn);
          if (dobNextClicks === 1) log('⏩ Switching Birthday → fast Age screen...');
          await new Promise(r => setTimeout(r, 500));
          continue;
        }
        // Fallback if DatePicker is required (e.g. Set date button after 3 clicks)
        const dobField = findLiteNode(nodes, { partial: ['date of birth', 'birthday'], clickableOnly: true });
        if (dobField && dobNextClicks >= 3) {
          await tapNode(dobField);
          await new Promise(r => setTimeout(r, 600));
          const rw = nodes[0]?.bounds?.x2 || 1080;
          const rh = nodes[0]?.bounds?.y2 || 2340;
          const yX = Math.round(rw * 0.71);
          const mX = Math.round(rw * 0.49);
          const dX = Math.round(rw * 0.27);
          const y1 = Math.round(rh * 0.427);
          const y2 = Math.round(rh * 0.632);
          await adbCmd(adbPath, serial, ['shell', `input ${pfx}swipe ${yX} ${y1} ${yX} ${y2} 60; sleep 0.25; input ${pfx}swipe ${yX} ${y1} ${yX} ${y2} 60; sleep 0.25; input ${pfx}swipe ${mX} ${y1} ${mX} ${y2} 70; sleep 0.25; input ${pfx}swipe ${dX} ${y1} ${dX} ${y2} 70; sleep 0.3`], 9000).catch(() => {});
          const dNodes = await dumpMuMuUiNodes(adbPath, serial, 0);
          const setBtn = findLiteNode(dNodes, { classes: ['Button'], exact: ['set'] });
          if (setBtn) await tapNode(setBtn);
          await new Promise(r => setTimeout(r, 450));
          const n2 = await dumpMuMuUiNodes(adbPath, serial, 0);
          const nb = findLiteNode(n2, { classes: ['Button'], exact: ['next'] });
          if (nb) await tapNode(nb);
          await new Promise(r => setTimeout(r, 600));
          continue;
        }
      }

      // 9. Age / DOB / One-tap confirmation dialog ("You're setting your date of birth..." / "OK")
      const okDialogBtn = findLiteNode(nodes, { classes: ['Button', 'TextView'], exact: ['ok'] })
        || nodes.find(n => /android:id\/button1/i.test(n.resId || '') && /^ok$/i.test(String(n.text || n.desc || '').trim()));
      const isOkDialog = okDialogBtn && (
        lower.includes('setting your date of birth') ||
        lower.includes('setting your birthday') ||
        lower.includes('no one will see this') ||
        lower.includes('use this age') ||
        lower.includes('years old') ||
        lower.includes('log in with one tap') ||
        lower.includes('save your login info') ||
        (!lower.includes('choose an email') && findLiteNode(nodes, { classes: ['Button', 'TextView'], exact: ['cancel'] }))
      );
      if (isOkDialog) {
        await tapNode(okDialogBtn);
        log('✅ Confirmed dialog ("OK")...');
        await new Promise(r => setTimeout(r, 550));
        continue;
      }

      // 10. How old are you?
      if (lower.includes('how old are you')) {
        const ageEdit = nodes.find(n => /edittext/i.test(n.cls || ''));
        if (ageEdit) {
          if (!ageFilled) {
            const ageVal = String(21 + Math.floor(Math.random() * 8));
            await clearLiteEditAndType(adbPath, serial, dispId, ageEdit, ageVal);
            ageFilled = true;
            log(`✅ Entered Age (${ageVal})...`);
          }
          const nextBtn = findLiteNode(nodes, { classes: ['Button'], exact: ['next'] });
          if (nextBtn) {
            await tapNode(nextBtn);
            await new Promise(r => setTimeout(r, 550));
            continue;
          }
        }
      }

      // 11. What's your gender?
      if (lower.includes('what\'s your gender')) {
        const targetGender = person.gender === 'male' ? 'male' : 'female';
        const genderBtn = findLiteNode(nodes, { classes: ['RadioButton'], exact: [targetGender] })
          || findLiteNode(nodes, { exact: [targetGender], clickableOnly: true });
        if (genderBtn && !genderSelected) {
          await tapNode(genderBtn);
          genderSelected = true;
          log(`✅ Selected gender (${genderLabel})...`);
          await new Promise(r => setTimeout(r, 250));
        }
        const nextBtn = findLiteNode(nodes, { classes: ['Button'], exact: ['next'] });
        if (nextBtn) {
          await tapNode(nextBtn);
          await new Promise(r => setTimeout(r, 550));
          continue;
        }
      }

      // 12. What's your mobile number?
      if (lower.includes('what\'s your mobile number')) {
        if (passFilled || agreeClicks > 0 || lower.includes('unable to confirm your account')) {
          if (!screenBounceRetried) {
            screenBounceRetried = true;
            phoneFilled = false;
            phoneAttempts = 0;
            passFilled = false;
            agreeClicks = 0;
            smsSelected = false;
            log(`🔁 "We're unable to confirm your account" — retrying SAME number (${phoneForLite}) on screen...`);
          } else {
            const retryOutcome = await tryPreOtpRecovery('Unable to confirm number');
            if (retryOutcome) return retryOutcome;
            return await failLiteAccount('Number Rejected', `Facebook Lite unable to confirm account with ${phoneForLite}.`);
          }
        }
        if (isLiteInvalidNumberText(lower) && phoneFilled) {
          if (phoneAttempts >= 2) {
            const retryOutcome = await tryPreOtpRecovery('Number Rejected');
            if (retryOutcome) return retryOutcome;
            return await failLiteAccount('Number Rejected', `Number rejected by Facebook Lite: ${phoneForLite}`);
          }
          phoneFilled = false;
        }
        if (phoneAttempts >= 3) {
          const retryOutcome = await tryPreOtpRecovery('Mobile screen stuck');
          if (retryOutcome) return retryOutcome;
          return await failLiteAccount('Number Rejected', `Could not advance past Mobile Number screen (${phoneForLite}).`);
        }
        const phoneEdit = nodes.find(n => /edittext/i.test(n.cls || ''));
        if (phoneEdit) {
          const curVal = String(phoneEdit.text || '').trim().replace(/\s+/g, '');
          if (curVal !== phoneForLite) {
            phoneAttempts++;
            log(`📲 Typing mobile number: "${phoneForLite}"...`);
            const clrBtn = findLiteNode(nodes, { exact: ['clear mobile number text'] })
              || nodes.find(n => (n.desc || '').toLowerCase().includes('clear mobile number'));
            if (clrBtn) {
              await tapNode(clrBtn);
              await new Promise(r => setTimeout(r, 200));
            }
            await clearLiteEditAndType(adbPath, serial, dispId, phoneEdit, phoneForLite);
            const vNodes = await dumpMuMuUiNodes(adbPath, serial, 0);
            const vEdit = vNodes.find(n => /edittext/i.test(n.cls || ''));
            const vText = String(vEdit?.text || '').trim().replace(/\s+/g, '');
            if (vText !== phoneForLite) {
              log(`⚠️ Phone check mismatch ("${vText}") — retrying input...`);
              continue;
            }
            phoneFilled = true;
            nodes = vNodes;
          } else {
            phoneFilled = true;
          }
          const nextBtn = findLiteNode(nodes, { classes: ['Button'], exact: ['next'] });
          if (nextBtn) {
            await tapNode(nextBtn);
            await new Promise(r => setTimeout(r, 1000));
            continue;
          }
        }
      }

      // 13. Create a password (+ handle "You already have a Meta account" & "Password already associated with this mobile number")
      if (lower.includes('already have a meta account') || lower.includes('already have an account')) {
        const contCreateBtn = findLiteNode(nodes, { classes: ['Button'], exact: ['continue creating account', 'create new account'] })
          || findLiteNode(nodes, { classes: ['Button'], partial: ['continue creating'] });
        if (contCreateBtn) {
          await tapNode(contCreateBtn);
          log('🆕 "You already have a Meta account" → tapped "Continue creating account"...');
          await new Promise(r => setTimeout(r, 1000));
          continue;
        }
      }

      if (lower.includes('create a password')) {
        if ((lower.includes('already associated') || lower.includes('password already')) && passFilled) {
          if (passAssociatedRetries >= 2) {
            return await failLiteAccount('Number Rejected', `Password already associated with ${phoneForLite} even after randomizing.`);
          }
          passAssociatedRetries++;
          password = (typeof generateRandomPassword === 'function')
            ? generateRandomPassword()
            : `Mx${crypto.randomBytes(3).toString('hex')}@9`;
          passFilled = false;
          log(`🔑 "Password already associated" — switching to unique random password (${passAssociatedRetries}/2): ${password}...`);
        }
        const passEdit = nodes.find(n => /edittext/i.test(n.cls || ''));
        if (passEdit) {
          if (!passFilled) {
            log('🔑 Typing password...');
            await clearLiteEditAndType(adbPath, serial, dispId, passEdit, password, { forceClear: passAssociatedRetries > 0 });
            passFilled = true;
          }
          const nextBtn = findLiteNode(nodes, { classes: ['Button'], exact: ['next'] });
          if (nextBtn) {
            await tapNode(nextBtn);
            await new Promise(r => setTimeout(r, 1100));
            continue;
          }
        }
      }

      // 14. Agree to Facebook's terms and policies
      if (lower.includes('agree to facebook\'s terms') || findLiteNode(nodes, { classes: ['Button'], exact: ['i agree'] })) {
        agreePhaseActive = true;
        if (agreeClicks === 0) postAgreeProxyDisabled = false;
        const agreeErrorShown = isLiteRateLimitOrBlockedText(lower);

        // Turn Proxy / VPN ON ONLY when an actual error appears after "I agree" (never interrupt normal loading!)
        if (isRealDevice && !agreeProxyActivated && agreeErrorShown) {
          agreeProxyActivated = true;
          const proxySwitchedOn = await enableProxyInPlaceForAgree('I agree error');
          if (proxySwitchedOn) {
            postAgreeProxyDisabled = false;
            const afterNodes = await dumpMuMuUiNodes(adbPath, serial, 0).catch(() => []);
            const rootH = afterNodes[0]?.bounds?.y2 || 2340;
            const snackOk = findLiteNode(afterNodes, { classes: ['Button', 'TextView'], exact: ['ok'], minY: Math.round(rootH * 0.65) });
            if (snackOk) {
              await tapNode(snackOk);
              await new Promise(r => setTimeout(r, 450));
            }
            agreeClicks = 0;
            lastAgreeAt = 0;
            continue;
          }
          // Reset timer even if proxy activation couldn't confirm so UI wait doesn't falsely insta-timeout
          lastAgreeAt = Date.now();
        }

        if (agreeErrorShown) {
          if (isRealDevice) {
            await disableDeviceProxyInPlace('Terms error');
          }
          const retryOutcome = await tryPreOtpRecovery('We couldn\'t create an account');
          if (retryOutcome) return retryOutcome;
          return await failLiteAccount('Rate Limited', 'Facebook Lite error on Terms / Agree screen ("We couldn\'t create an account for you").');
        }
        const agreeBtn = findLiteNode(nodes, { classes: ['Button'], exact: ['i agree'] });
        if (agreeBtn) {
          if (agreeClicks === 0 || (agreeClicks === 1 && Date.now() - lastAgreeAt > 16000)) {
            agreeClicks++;
            lastAgreeAt = Date.now();
            await tapNode(agreeBtn);
            log(`👆 Tapped "I agree" (${agreeClicks}/2)... waiting for confirmation screen...`);
            await new Promise(r => setTimeout(r, 2200));
            continue;
          }
          if (agreeClicks >= 2 && Date.now() - lastAgreeAt > 26000) {
            if (isRealDevice) {
              await disableDeviceProxyInPlace('I agree timeout');
            }
            const retryOutcome = await tryPreOtpRecovery('Stuck on I agree');
            if (retryOutcome) return retryOutcome;
            return await failLiteAccount('Signup Stuck', 'Stuck on "Agree to Facebook\'s terms" after tapping I agree (number/IP rejected silently).');
          }
          await new Promise(r => setTimeout(r, 700));
          continue;
        }
        if (agreeClicks > 0 && Date.now() - lastAgreeAt > 30000) {
          if (isRealDevice) {
            await disableDeviceProxyInPlace('I agree loading timeout');
          }
          const retryOutcome = await tryPreOtpRecovery('Stuck loading after I agree');
          if (retryOutcome) return retryOutcome;
          return await failLiteAccount('Signup Stuck', 'Stuck on "Agree to Facebook\'s terms" after tapping I agree.');
        }
      }

      // 15. Confirm your mobile number -> Select "Send code via SMS" -> Continue
      if (lower.includes('confirm your mobile number') || lower.includes('choose how you want to confirm')) {
        if (!smsSelected) {
          const smsBtn = findLiteNode(nodes, { classes: ['Button'], partial: ['send code via sms'] })
            || findLiteNode(nodes, { partial: ['send code via sms'], clickableOnly: true });
          if (smsBtn) {
            await tapNode(smsBtn);
            smsSelected = true;
            log('💬 Selected "Send code via SMS"...');
            await new Promise(r => setTimeout(r, 350));
          }
        }
        const contBtn = findLiteNode(nodes, { classes: ['Button'], exact: ['continue', 'next'] });
        if (contBtn) {
          await tapNode(contBtn);
          log('▶️ Tapped "Continue" on Confirm mobile screen...');
          await new Promise(r => setTimeout(r, 1200));
          continue;
        }
      }

      // 16. Enter the confirmation code (OTP)
      if (lower.includes('enter the confirmation code') || lower.includes('confirmation code')) {
        const otpVal = String(item.otp || '').trim();
        if (!otpVal) {
          await new Promise(r => setTimeout(r, 900));
          continue;
        }
        const otpEdit = nodes.find(n => /edittext/i.test(n.cls || ''));
        if (otpEdit) {
          const curOtp = String(otpEdit.text || '').trim();
          if (curOtp !== otpVal) {
            log(`🔢 Typing OTP code: "${otpVal}"...`);
            await clearLiteEditAndType(adbPath, serial, dispId, otpEdit, otpVal);
            const vNodes = await dumpMuMuUiNodes(adbPath, serial, 0);
            const vEdit = vNodes.find(n => /edittext/i.test(n.cls || ''));
            if (String(vEdit?.text || '').trim() !== otpVal) {
              continue;
            }
            nodes = vNodes;
          }

          if (job.payload?.pauseAfterOtp === true) {
            log(`⏸️ OTP "${otpVal}" typed — auto-pausing before Next (manual tap or Resume will continue)...`);
            pauseFbCreatorJob(job.id, {
              autoReason: `OTP "${otpVal}" বসানো হয়েছে — ম্যানুয়ালি Next দিন অথবা ▶️ Resume চাপুন!`,
              autoType: 'otp_ready'
            });
            await waitIfPaused(job);
            if (job.stopRequested || job.controller.signal.aborted) {
              throw new Error('Cancelled by user');
            }
            nodes = await dumpMuMuUiNodes(adbPath, serial, 0);
            const postPauseLower = getLiteTextLower(nodes);
            if (!postPauseLower.includes('confirmation code')) {
              otpSubmitted = true;
              continue;
            }
          }

          const nextOtpBtn = findLiteNode(nodes, { classes: ['Button'], exact: ['next', 'continue', 'confirm'] });
          if (nextOtpBtn) {
            await tapNode(nextOtpBtn);
            otpSubmitted = true;
            lastOtpActionAt = Date.now();
            log(`✅ OTP "${otpVal}" entered & tapped "Next"! Waiting for confirmation...`);
            await new Promise(r => setTimeout(r, 2200));
            continue;
          }
        }
      }

      // Generic rate-limit check
      if (isLiteRateLimitOrBlockedText(lower)) {
        const retryOutcome = await tryPreOtpRecovery('Rate Limited');
        if (retryOutcome) return retryOutcome;
        return await failLiteAccount('Rate Limited', 'Facebook Lite displayed a rate-limit or error message.');
      }

      await new Promise(r => setTimeout(r, 600));
    }

    if (!otpSubmitted) {
      return await failLiteAccount('Timeout', 'Timed out waiting to complete Facebook Lite signup flow.');
    }

    // Account OTP confirmed!
    if (phoneIdOnly) {
      log('🔍 Extracting UID directly from Facebook Lite on phone (No browser login / No cookies)...');
      const extractRes = await extractUidInsideFbLiteOnDevice({
        adbPath,
        serial,
        dispId,
        fullName,
        log
      });

      await adbCmd(adbPath, serial, ['shell', `pm clear ${FB_LITE_PKG}`], 10000).catch(() => {});
      log('🧹 Cleared Facebook Lite app data & cache.');

      if (extractRes.checkpoint) {
        return await failLiteAccount('Checkpoint', extractRes.reason || 'Checkpoint detected after OTP.');
      }

      const uid = String(extractRes.uid || '').trim();
      const effectiveSheetUrl = String(sheetUrl || loadSheetUrl() || '').trim();
      const record = {
        number: cleanNumForSheet,
        uid,
        pass: password,
        twoFactor: '',
        mode: 'phone_id',
        cookies: '',
        profileName: item.profileName,
        createdAt: formatLocalDateTime(),
        page: ''
      };

      saveAccountLocally(record);
      if (uid) {
        log(`💾 Saved locally to phone-created-accounts.csv (Number: ${cleanNumForSheet} | UID: ${uid} | Pass: ${password})`);
      } else {
        log(`⚠️ Could not read UID inside Facebook Lite UI (saved Number & Pass locally · see data/lite-uid-debug.xml if needed).`);
      }

      let sheetNote = 'Local CSV only';
      if (effectiveSheetUrl) {
        const syncRes = await pushToLiveSheet(effectiveSheetUrl, record);
        if (syncRes?.ok) {
          item.sheetSynced = true;
          sheetNote = `Synced to ${syncRes.tab || 'Phone ID'}`;
          log(`✅ Google Sheet updated [${syncRes.tab || 'Phone ID'}]! (Row ${syncRes.row || '?'} · Number: ${cleanNumForSheet} · UID: ${uid || 'N/A'})`);
          if (syncRes.needsScriptUpdate) {
            log('⚠️ আপনার Google Apps Script পুরনো ভার্সন হওয়ায় রো টি "Without 2FA" ট্যাবে গেছে — নতুন "Phone ID" (Number | UID | Pass) ট্যাবের জন্য ⚙️ Script বাটন থেকে কোড কপি করে Apps Script-এ New Deployment করুন!');
          }
        } else {
          sheetNote = `Sheet sync error: ${syncRes?.message || 'unknown'}`;
          log(`⚠️ Google Sheet sync failed: ${syncRes?.message || 'unknown'}`);
        }
      }

      await saveAndSyncCreatorReport(effectiveSheetUrl, {
        number: cleanNumForSheet,
        otp: item.otp,
        femaleName: fullName,
        profileName: item.profileName,
        uid,
        twoFactor: '',
        status: 'success',
        stage: 'Phone ID (No Cookie)',
        reason: `Created via Real Phone (Facebook Lite) · ${sheetNote}.`
      }, log);

      if (uid) item.uid = uid;
      item.state = 'completed';
      item.created = true;
      job.completed++;
      return 'success';
    }

    await adbCmd(adbPath, serial, ['shell', `pm clear ${FB_LITE_PKG}`], 10000).catch(() => {});
    log(`🧹 Cleared Facebook Lite app data & cache — queueing Background Cookie + Sheet Sync...`);

    const bgProxy = routedItemProxy || ((parsedProxy && stickySessionsEnabled && typeof applyProxyStickySession === 'function')
      ? applyProxyStickySession(parsedProxy, `litebg${item.index + 1}`)
      : parsedProxy);

    if (typeof enqueueBgExtraction === 'function') {
      enqueueBgExtraction({
        job,
        item,
        phone: phoneForLite,
        cleanNumber: cleanNumForSheet,
        password,
        fullName,
        gender: person.gender,
        proxy: bgProxy,
        baseProxy: parsedProxy,
        applyProxyStickySession: stickySessionsEnabled ? applyProxyStickySession : null,
        sheetUrl,
        saveAndSyncCreatorReport,
        logJob
      });
      return 'bg_queued';
    }

    return 'success';
  } catch (err) {
    const isCancel = /cancel/i.test(err.message) || job.stopRequested || job.controller.signal.aborted;
    if (isCancel) {
      item.state = 'cancelled';
      item.error = err.message;
      log(`⏹️ Cancelled: ${err.message}`);
      return 'cancelled';
    }
    return await failLiteAccount('FB Lite ADB', err.message);
  } finally {
    if (adbPath && serial && activeReversePort > 0) {
      await adbCmd(adbPath, serial, ['shell', 'settings put global http_proxy :0'], 4000).catch(() => {});
      await adbCmd(adbPath, serial, ['reverse', '--remove', `tcp:${activeReversePort}`], 4000).catch(() => {});
    }
    if (adbPath && serial && isRealDevice && agreeVpnEnabledByUs) {
      await setSuperProxyVpn(adbPath, serial, false, log).catch(() => {});
    }
    if (activeBridge) {
      try { activeBridge.close(); } catch {}
    }
  }
}

async function extractFbLiteCookiesInBackground({
  job,
  item,
  phone,
  cleanNumber,
  password,
  fullName,
  proxy = null,
  baseProxy = null,
  applyProxyStickySession = null,
  sheetUrl = '',
  saveAndSyncCreatorReport,
  logJob
}) {
  const log = (msg) => logJob(job, `[#${item.index + 1}] [BG Cookie] ${msg}`);
  const effectiveSheetUrl = String(sheetUrl || loadSheetUrl() || '').trim();
  const useFresh = job.payload?.browserProfileMode === 'fresh';

  const runSingleBgAttempt = async (attemptProxy, attemptIdx) => {
    const tempDirName = `_bg_lite_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const tempDataDir = path.join(storageRoot, 'data', tempDirName);
    let res = null;
    try {
      const profileObj = {
        name: tempDirName,
        nativeGuestMode: !useFresh,
        skipUserAgentFlag: false,
        skipCdpUaOverride: false,
        isMobile: true,
        browserPlatform: 'Android',
        screenResolution: '1080_2340',
        dpr: 2.625,
        windowPosition: { x: -32000, y: -32000 },
        proxy: attemptProxy || null,
        openUrl: 'https://m.facebook.com/login.php'
      };

      res = await launchProfileObject(profileObj, {});
      const page = res.page;
      await page.waitForTimeout(2800);

      // Dismiss mobile cookie banner if present so login inputs are unobstructed
      await page.evaluate(`(() => {
        const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
        const cb = btns.find(b => /decline optional cookies|only allow essential|allow all cookies|accept all/i.test((b.innerText || b.getAttribute('aria-label') || '').trim()));
        if (cb) cb.click();
      })()`).catch(() => {});
      await page.waitForTimeout(400);

      const coords = await page.evaluate(`(() => {
        function rc(el) {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height) return null;
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
        const email = document.querySelector('input[name="email"], input[id="m_login_email"], input[id="email"], #email, input[type="text"]');
        const pass = document.querySelector('input[name="pass"], input[id="m_login_password"], input[id="pass"], #pass, input[type="password"]');
        const btn = document.querySelector('button[name="login"], #loginbutton, [data-testid="royal_login_button"], [role="button"][aria-label*="Log in" i], button[value="Log In"], button[type="submit"]')
          || Array.from(document.querySelectorAll('div[role="button"], button')).find(b => /^log\\s*in$/i.test((b.innerText || '').trim()));
        return {
          email: rc(email),
          pass: rc(pass),
          btn: rc(btn),
          url: location.href,
          text: (document.body?.innerText || '').slice(0, 300)
        };
      })()`).catch(() => ({}));

      if (!coords.email || !coords.pass || !coords.btn) {
        return {
          retryable: true,
          finalUrl: coords.url || '',
          bodyLower: String(coords.text || '').toLowerCase(),
          fbCookies: [],
          cUser: null,
          xs: null,
          cpCookie: null,
          errorMsg: `Login form not loaded (${coords.url || 'blank'})`
        };
      }

      await page.mouseClick(coords.email.x, coords.email.y);
      await page.waitForTimeout(200);
      await page.keyboardType(phone, 30);
      await page.waitForTimeout(250);
      await page.mouseClick(coords.pass.x, coords.pass.y);
      await page.waitForTimeout(200);
      await page.keyboardType(password, 30);
      await page.waitForTimeout(300);
      await page.mouseClick(coords.btn.x, coords.btn.y);

      let finalUrl = '';
      let bodyText = '';
      let bodyLower = '';
      let fbCookies = [];
      let cUser = null;
      let xs = null;
      let cpCookie = null;
      let sawLoggedInCookies = false;

      for (let i = 0; i < 12; i++) {
        await page.waitForTimeout(1500);
        const snap = await page.evaluate(`(() => ({
          url: location.href,
          text: (document.body?.innerText || '').slice(0, 1000)
        }))()`).catch(() => ({ url: '', text: '' }));
        finalUrl = snap.url || '';
        bodyText = snap.text || '';
        bodyLower = bodyText.toLowerCase();

        const cookieRes = await page.session.send('Network.getCookies').catch(() => ({ cookies: [] }));
        fbCookies = (cookieRes.cookies || []).filter(c => c.domain && c.domain.includes('facebook.com'));
        cUser = fbCookies.find(c => c.name === 'c_user');
        xs = fbCookies.find(c => c.name === 'xs');
        cpCookie = fbCookies.find(c => c.name === 'checkpoint');

        if (/checkpoint|two_step_verification|two_factor|suspended|disabled|locked/i.test(finalUrl) || cpCookie || isCheckpointState(finalUrl, bodyLower)) {
          break;
        }
        if (/wrong credentials|invalid username|password that you've entered is incorrect/i.test(bodyLower)) {
          break;
        }
        if (cUser && xs && !/\/login\.php/i.test(finalUrl)) {
          sawLoggedInCookies = true;
          break;
        }
      }

      // Strict post-login verification: settle + visit /me so delayed Checkpoints are NEVER exported to Without 2FA
      if (sawLoggedInCookies && !cpCookie && !isCheckpointState(finalUrl, bodyLower)) {
        await page.waitForTimeout(2500);
        await page.evaluate(`(() => {
          const btns = Array.from(document.querySelectorAll('button, [role="button"], a'));
          const notNow = btns.find(b => /^(not now|skip|ok)$/i.test((b.innerText || b.getAttribute('aria-label') || '').trim()));
          if (notNow && /save your login|remember password|log in with one tap/i.test(document.body?.innerText || '')) {
            notNow.click();
          }
        })()`).catch(() => {});
        await page.goto('https://m.facebook.com/me', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
        await page.waitForTimeout(3000);

        const verifySnap = await page.evaluate(`(() => ({
          url: location.href,
          text: (document.body?.innerText || '').slice(0, 1200)
        }))()`).catch(() => ({ url: '', text: '' }));
        finalUrl = verifySnap.url || finalUrl;
        bodyText = verifySnap.text || bodyText;
        bodyLower = bodyText.toLowerCase();

        const cookieRes2 = await page.session.send('Network.getCookies').catch(() => ({ cookies: [] }));
        fbCookies = (cookieRes2.cookies || []).filter(c => c.domain && c.domain.includes('facebook.com'));
        cUser = fbCookies.find(c => c.name === 'c_user');
        xs = fbCookies.find(c => c.name === 'xs');
        cpCookie = fbCookies.find(c => c.name === 'checkpoint');
      }

      const isNetErr = /^chrome-error:/i.test(finalUrl) || /err_proxy|err_tunnel|502 bad gateway|this site can.?t be reached/i.test(bodyLower);
      return {
        retryable: isNetErr || (!cUser && !xs && !cpCookie && !isCheckpointState(finalUrl, bodyLower) && !/wrong credentials|incorrect/i.test(bodyLower)),
        finalUrl,
        bodyLower,
        fbCookies,
        cUser,
        xs,
        cpCookie,
        errorMsg: isNetErr ? `Network/Proxy error (${finalUrl})` : ''
      };
    } finally {
      try { await res?.browser?.close?.(); } catch {}
      try { if (res?.proc) res.proc.kill(); } catch {}
      await new Promise(r => setTimeout(r, 350));
      try { await fs.promises.rm(tempDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }); } catch {}
    }
  };

  try {
    if (job.stopRequested || job.controller.signal.aborted) {
      item.state = 'cancelled';
      return 'cancelled';
    }

    // Give the freshly confirmed Facebook Lite account ~4.5s to settle before BG Mobile browser login
    await new Promise(r => setTimeout(r, 4500));
    log(`🌐 Extracting UID & Cookies quietly in background (Android Mobile Chrome) for ${phone}...`);

    let attemptRes = await runSingleBgAttempt(proxy, 0);
    if (attemptRes.retryable && !job.stopRequested && !job.controller.signal.aborted) {
      const fallbackProxy = (baseProxy && typeof applyProxyStickySession === 'function')
        ? applyProxyStickySession(baseProxy, `bgfix${item.index}x${crypto.randomBytes(2).toString('hex')}`)
        : null;
      log(`🔄 [BG Retry] First BG attempt failed (${attemptRes.errorMsg || attemptRes.finalUrl || 'no cookie'}) — retrying via ${fallbackProxy ? 'NEW Sticky Proxy IP' : 'Direct Network'}...`);
      attemptRes = await runSingleBgAttempt(fallbackProxy, 1);
    }

    const { finalUrl, bodyLower, fbCookies, cUser, xs, cpCookie } = attemptRes;

    const uid = cUser?.value || '';
    const isCp = /checkpoint|two_step_verification|two_factor|suspended|disabled|locked/i.test(finalUrl)
      || !!cpCookie
      || isCheckpointState(finalUrl, bodyLower)
      || /\bappeal\b|180 days|confirm you('|’)re human|we suspended your account/i.test(bodyLower);
    if (isCp) {
      const cpCookies = Array.isArray(fbCookies) && fbCookies.length
        ? (fbCookies.map(c => `${c.name}=${c.value}`).join('; ') + ';')
        : '';
      item.state = 'failed';
      item.uid = uid;
      if (cpCookies) item.cookies = cpCookies;
      item.failStage = 'Checkpoint';
      item.failReason = 'Account hit Facebook Checkpoint during background cookie extraction.';
      item.error = item.failReason;
      job.failed++;
      log(`⛔ Checkpoint detected during BG Cookie login${uid ? ` (UID: ${uid})` : ''} — syncing to Checkpoint Id tab...`);
      await saveAndSyncCreatorReport(effectiveSheetUrl, {
        number: cleanNumber,
        otp: item.otp,
        femaleName: fullName,
        profileName: item.profileName,
        uid,
        pass: String(password || item.password || '').trim(),
        cookies: cpCookies,
        twoFactor: '',
        status: 'failed',
        stage: 'Checkpoint',
        reason: item.failReason
      }, log);
      return 'failed';
    }

    if (!uid || !xs) {
      const snippet = String(bodyLower || '').replace(/\s+/g, ' ').trim().slice(0, 140);
      item.state = 'failed';
      item.failStage = 'BG Cookie Login';
      item.failReason = `Could not extract c_user/xs cookies (Pass: ${password} | URL: ${finalUrl || 'n/a'}${snippet ? ` | ${snippet}` : ''}).`;
      item.error = item.failReason;
      job.failed++;
      log(`⚠️ ${item.failReason}`);
      await saveAndSyncCreatorReport(effectiveSheetUrl, {
        number: cleanNumber,
        otp: item.otp,
        femaleName: fullName,
        profileName: item.profileName,
        uid: '',
        pass: String(password || item.password || '').trim(),
        twoFactor: '',
        status: 'failed',
        stage: 'BG Cookie Login',
        reason: item.failReason
      }, log);
      return 'failed';
    }

    const cookieStr = fbCookies.map(c => `${c.name}=${c.value}`).join('; ') + ';';
    const profileName = item.profileName || `fb-lite-${uid.slice(-6)}`;

    const dupLiteCheck = claimUniqueUidForNumber(uid, cleanNumber, profileName);
    if (dupLiteCheck.duplicate) {
      item.state = 'failed';
      item.uid = uid;
      item.failStage = 'Duplicate UID';
      item.failReason = `Facebook logged into existing UID ${uid} (already used by ${dupLiteCheck.existingNumber}) — no new account created on ${cleanNumber}.`;
      item.error = item.failReason;
      job.failed++;
      log(`⛔ [Duplicate UID] ${item.failReason}`);
      await saveAndSyncCreatorReport(effectiveSheetUrl, {
        number: cleanNumber,
        otp: item.otp,
        femaleName: fullName,
        profileName,
        uid,
        pass: String(password || item.password || '').trim(),
        cookies: cookieStr,
        twoFactor: '',
        status: 'failed',
        stage: 'Duplicate UID',
        reason: item.failReason
      }, log);
      return 'failed';
    }

    // Save profile JSON so it appears cleanly in Profiles tab too
    try {
      const profilesDir = path.join(storageRoot, 'profiles');
      fs.mkdirSync(profilesDir, { recursive: true });
      const profileJson = {
        name: profileName,
        createdAt: new Date().toISOString(),
        folder: job.payload?.folder || 'New Id',
        nativeGuestMode: !useFresh,
        skipUserAgentFlag: !useFresh,
        skipCdpUaOverride: !useFresh,
        phone: cleanNumber,
        password,
        uid,
        importCookie: cookieStr,
        composerLogin: { state: 'logged_in', checkedAt: Date.now(), message: 'Created via Facebook Lite + BG Extractor' }
      };
      fs.writeFileSync(path.join(profilesDir, `${profileName}.json`), JSON.stringify(profileJson, null, 2));
    } catch {}

    const record = {
      number: cleanNumber,
      uid,
      pass: password,
      twoFactor: '',
      mode: 'no_2fa',
      cookies: cookieStr,
      profileName,
      createdAt: formatLocalDateTime(),
      page: 'No Create'
    };

    saveAccountLocally(record);
    log(`💾 Saved locally to created-accounts.csv (UID: ${uid} | Cookies: ${fbCookies.length})`);

    let sheetNote = 'Local CSV only';
    if (effectiveSheetUrl) {
      const syncRes = await pushToLiveSheet(effectiveSheetUrl, record);
      if (syncRes?.ok) {
        item.sheetSynced = true;
        sheetNote = `Synced to ${syncRes.tab || 'Without 2FA'}`;
        log(`✅ Google Sheet updated [${syncRes.tab || 'Without 2FA'}]! (Row ${syncRes.row || '?'} · UID: ${uid})`);
      } else {
        sheetNote = `Sheet sync error: ${syncRes?.message || 'unknown'}`;
        log(`⚠️ Google Sheet sync failed: ${syncRes?.message || 'unknown'}`);
      }
    }

    await saveAndSyncCreatorReport(effectiveSheetUrl, {
      number: cleanNumber,
      otp: item.otp,
      femaleName: fullName,
      profileName,
      uid,
      twoFactor: '',
      status: 'success',
      stage: 'Complete (No 2FA)',
      reason: `Created via Real Phone (Facebook Lite) + BG Cookies · ${sheetNote}.`
    }, log);

    item.uid = uid;
    item.state = 'completed';
    item.created = true;
    job.completed++;
    return 'success';
  } catch (err) {
    item.state = 'failed';
    item.failStage = 'BG Cookie Login';
    item.failReason = `${err.message} (Pass: ${password})`;
    item.error = item.failReason;
    job.failed++;
    log(`❌ BG extraction failed: ${item.failReason}`);
    await saveAndSyncCreatorReport(effectiveSheetUrl, {
      number: cleanNumber,
      otp: item.otp,
      femaleName: fullName,
      profileName: item.profileName,
      uid: '',
      pass: String(password || item.password || '').trim(),
      twoFactor: '',
      status: 'failed',
      stage: 'BG Cookie Login',
      reason: item.failReason
    }, log);
    return 'failed';
  }
}

module.exports = {
  runSingleFbLiteAccount,
  extractFbLiteCookiesInBackground
};
