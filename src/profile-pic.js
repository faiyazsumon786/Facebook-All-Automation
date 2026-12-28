const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { storageRoot } = require('./storage');

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.jfif']);
const TEMP_PICS_DIR = path.join(storageRoot, 'data', 'temp-pics');

function isImageFile(fileName) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

/**
 * Inspects a folder for available unused profile pictures (ignoring `used/` subfolder).
 */
function inspectPicFolder(folderPath) {
  const clean = String(folderPath || '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (!clean) {
    return { exists: false, folderPath: '', count: 0, usedCount: 0 };
  }
  const resolved = path.resolve(clean);
  if (!fs.existsSync(resolved)) {
    return { exists: false, folderPath: resolved, count: 0, usedCount: 0 };
  }
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return { exists: false, folderPath: resolved, count: 0, usedCount: 0 };
  }
  if (!stat.isDirectory()) {
    return { exists: false, folderPath: resolved, count: 0, usedCount: 0, error: 'Path is not a folder' };
  }

  const entries = fs.readdirSync(resolved, { withFileTypes: true });
  const ready = entries.filter(e => e.isFile() && !e.name.startsWith('.') && isImageFile(e.name));

  let usedCount = 0;
  const usedDir = path.join(resolved, 'used');
  if (fs.existsSync(usedDir)) {
    try {
      usedCount = fs.readdirSync(usedDir, { withFileTypes: true })
        .filter(e => e.isFile() && isImageFile(e.name)).length;
    } catch {}
  }

  return {
    exists: true,
    folderPath: resolved,
    count: ready.length,
    usedCount
  };
}

/**
 * Atomically claims one random image from `picFolder` and moves it to `picFolder/used/`
 * so parallel browsers never reuse or collide on the same photo.
 */
function claimRandomLocalPic(picFolder) {
  const clean = String(picFolder || '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (!clean) return null;
  const resolved = path.resolve(clean);
  if (!fs.existsSync(resolved)) return null;

  const files = fs.readdirSync(resolved, { withFileTypes: true })
    .filter(e => e.isFile() && !e.name.startsWith('.') && isImageFile(e.name))
    .map(e => e.name);

  if (!files.length) return null;

  const usedDir = path.join(resolved, 'used');
  fs.mkdirSync(usedDir, { recursive: true });

  // Try random selection a few times in case a parallel worker just claimed one
  for (let attempt = 0; attempt < Math.min(5, files.length); attempt++) {
    const pickName = files[Math.floor(Math.random() * files.length)];
    const srcPath = path.join(resolved, pickName);
    if (!fs.existsSync(srcPath)) continue;

    let destPath = path.join(usedDir, pickName);
    if (fs.existsSync(destPath)) {
      const ext = path.extname(pickName);
      const base = path.basename(pickName, ext);
      destPath = path.join(usedDir, `${base}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}${ext}`);
    }

    try {
      fs.renameSync(srcPath, destPath);
      return {
        filePath: destPath,
        source: 'local',
        sourceDir: resolved,
        originalName: pickName,
        isTemp: false
      };
    } catch {
      // Another parallel worker may have claimed it; retry another file
    }
  }
  return null;
}

function restoreUnusedLocalPic(picked) {
  if (!picked || picked.source !== 'local' || !picked.filePath || !picked.sourceDir) return false;
  try {
    if (!fs.existsSync(picked.filePath)) return false;
    let restorePath = path.join(picked.sourceDir, picked.originalName || path.basename(picked.filePath));
    if (fs.existsSync(restorePath)) {
      restorePath = path.join(picked.sourceDir, path.basename(picked.filePath));
    }
    fs.renameSync(picked.filePath, restorePath);
    return true;
  } catch {
    return false;
  }
}

let _aiPortraitBlockedUntil = 0;

/**
 * Downloads a fresh AI portrait as fallback when the local folder is empty or unset.
 */
async function fetchAiPortraitFallback() {
  if (Date.now() < _aiPortraitBlockedUntil) {
    throw new Error('AI portrait endpoint unavailable (cooling down)');
  }
  fs.mkdirSync(TEMP_PICS_DIR, { recursive: true });
  const outPath = path.join(TEMP_PICS_DIR, `ai_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.jpg`);

  let res;
  try {
    res = await fetch(`https://thispersondoesnotexist.com/?v=${Date.now()}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/134.0.0.0 Safari/537.36' },
      signal: AbortSignal.timeout(4000)
    });
  } catch (err) {
    _aiPortraitBlockedUntil = Date.now() + 5 * 60 * 1000;
    throw new Error(`AI portrait request failed (${err?.message || 'timeout'})`);
  }
  if (!res.ok) {
    _aiPortraitBlockedUntil = Date.now() + 5 * 60 * 1000;
    throw new Error(`AI portrait download failed (HTTP ${res.status})`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  // Validate JPEG signature (FF D8) and reasonable file size
  if (buf.length < 5000 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    _aiPortraitBlockedUntil = Date.now() + 5 * 60 * 1000;
    throw new Error('AI portrait endpoint returned invalid image data');
  }
  fs.writeFileSync(outPath, buf);
  return {
    filePath: outPath,
    source: 'ai',
    originalName: path.basename(outPath),
    isTemp: true
  };
}

/**
 * Hybrid selector: picks random unused image from user folder first; falls back to AI if enabled.
 */
async function pickAndPrepareProfilePic({ picFolder = '', aiFallback = true, log = () => {} } = {}) {
  const local = claimRandomLocalPic(picFolder);
  if (local) {
    log(`🖼️ Selected random photo from folder: "${local.originalName}" (moved to used/)`);
    return local;
  }

  if (picFolder && String(picFolder).trim()) {
    log('⚠️ No unused photos left in selected profile picture folder.');
  }

  if (!aiFallback) {
    return null;
  }

  log('🌐 Downloading fresh AI portrait fallback...');
  try {
    const ai = await fetchAiPortraitFallback();
    log(`✅ AI portrait ready (${path.basename(ai.filePath)})`);
    return ai;
  } catch (err) {
    log(`⚠️ AI portrait fallback skipped: ${err.message}`);
    return null;
  }
}

async function clickFirstMatchingElement(page, { exactTexts = [], partialTexts = [], selectors = '[role="button"], button, [role="menuitem"], a, [tabindex="0"]', scopeDialog = true }) {
  const rect = await page.evaluate(`((exactList, partialList, sel, useDialog) => {
    const prev = document.querySelector('[data-fc-pic-btn="1"]');
    if (prev) prev.removeAttribute('data-fc-pic-btn');
    const dialogs = useDialog
      ? Array.from(document.querySelectorAll('[role="dialog"]')).filter(d => d.offsetWidth > 100 && d.offsetHeight > 100)
      : [];
    const root = dialogs.length ? dialogs[dialogs.length - 1] : document;
    const els = Array.from(root.querySelectorAll(sel));
    const matches = [];
    for (const el of els) {
      if (!el.offsetWidth || !el.offsetHeight) continue;
      if (el.matches(':disabled') || el.closest('[aria-disabled="true"]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 20) continue;
      const txt = (el.getAttribute('aria-label') || el.innerText || el.value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      if (!txt) continue;
      const isExact = exactList.includes(txt);
      const isPartial = !isExact && partialList.some(p => txt.includes(p));
      if (isExact || isPartial) {
        matches.push({ el, isExact, area: r.width * r.height });
      }
    }
    if (!matches.length) return null;
    matches.sort((a, b) => (a.isExact === b.isExact ? a.area - b.area : (a.isExact ? -1 : 1)));
    const target = matches[0].el;
    target.setAttribute('data-fc-pic-btn', '1');
    target.scrollIntoView({ block: 'center' });
    const r = target.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (target.getAttribute('aria-label') || target.innerText || '').trim() };
  })(${JSON.stringify(exactTexts)}, ${JSON.stringify(partialTexts)}, ${JSON.stringify(selectors)}, ${!!scopeDialog})`).catch(() => null);

  if (!rect || rect.x <= 0) return null;
  if (typeof page.touchTap === 'function') {
    await page.touchTap(rect.x, rect.y).catch(() => {});
    await page.waitForTimeout(80);
  }
  if (typeof page.mouseMove === 'function') {
    await page.mouseMove(rect.x, rect.y).catch(() => {});
    await page.waitForTimeout(80);
  }
  await page.mouseClick(rect.x, rect.y).catch(() => {});
  await page.evaluate(() => {
    const b = document.querySelector('[data-fc-pic-btn="1"]');
    if (b) { b.removeAttribute('data-fc-pic-btn'); }
  }, 1500).catch(() => {});
  return rect.text || 'Button';
}

async function findAndClickProfileAvatarTrigger(page) {
  const rect = await page.evaluate(`(() => {
    const exactList = ['update profile picture', 'add profile picture', 'choose profile picture', 'profile picture actions', 'edit profile picture', 'change profile picture'];
    const partialList = ['update profile picture', 'add profile picture', 'choose profile picture', 'profile picture actions', 'change profile picture', 'edit profile picture', 'upload profile picture', 'add photo'];

    const els = Array.from(document.querySelectorAll('[role="button"], a, button, div[aria-label], svg[aria-label]'));
    const labelMatches = [];

    for (const el of els) {
      if (!el.offsetWidth && !el.getBoundingClientRect().width) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 22 || r.height < 22 || r.width > 340 || r.height > 340) continue;
      if (r.top < 40 || r.top > 820) continue;

      const childLabel = el.querySelector('[aria-label]')?.getAttribute('aria-label') || '';
      const rawLabel = el.getAttribute('aria-label') || childLabel || el.innerText || '';
      const txt = rawLabel.replace(/\\s+/g, ' ').trim().toLowerCase();
      if (!txt || txt.includes('cover') || txt.includes('story')) continue;

      const isExact = exactList.includes(txt);
      const isPartial = !isExact && partialList.some(p => txt.includes(p));
      if (isExact || isPartial) {
        const clickable = el.closest('[role="button"], a, button') || el;
        const cr = clickable.getBoundingClientRect();
        if (cr.width >= 22 && cr.height >= 22 && cr.width <= 340) {
          labelMatches.push({ el: clickable, isExact, area: cr.width * cr.height, label: rawLabel.trim() });
        }
      }
    }

    if (labelMatches.length) {
      labelMatches.sort((a, b) => (a.isExact === b.isExact ? a.area - b.area : (a.isExact ? -1 : 1)));
      const target = labelMatches[0].el;
      target.scrollIntoView({ block: 'center' });
      const r = target.getBoundingClientRect();
      // Click lower-center (68%) so any "Share a thought..." bubble at top is avoided
      return { x: r.left + r.width / 2, y: r.top + r.height * 0.68, text: labelMatches[0].label || 'Profile picture button' };
    }

    // Geometric anchor via profile <h1> name: desktop sits left of <h1>, mobile centers above <h1>
    const mainRoot = document.querySelector('[role="main"]') || document.body;
    const h1 = mainRoot.querySelector('h1');
    const h1Rect = h1 ? h1.getBoundingClientRect() : null;
    const isNarrowMobile = window.innerWidth <= 700;

    const avatarBoxes = Array.from(mainRoot.querySelectorAll('[role="button"], a, div[tabindex="0"]')).filter(el => {
      const r = el.getBoundingClientRect();
      const minSide = isNarrowMobile ? 76 : 110;
      if (r.width < minSide || r.width > 230 || r.height < minSide || r.height > 230) return false;
      if (Math.abs(r.width - r.height) > 22) return false;
      if (r.top < 70 || r.top > 640) return false;
      const lbl = (el.getAttribute('aria-label') || '').toLowerCase();
      if (lbl.includes('cover')) return false;
      if (!isNarrowMobile && h1Rect && h1Rect.width > 0) {
        if (r.left >= h1Rect.right) return false;
      }
      if (isNarrowMobile && h1Rect && h1Rect.top > 0 && r.top > h1Rect.bottom + 10) return false;
      return !!(el.querySelector('svg, image, img'));
    });

    if (avatarBoxes.length) {
      avatarBoxes.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
      const av = avatarBoxes[0];
      av.scrollIntoView({ block: 'center' });
      const r = av.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height * 0.68, text: 'Profile avatar circle' };
    }

    return null;
  })()`, 5000).catch(() => null);

  if (!rect || rect.x <= 0) return null;
  if (typeof page.mouseMove === 'function') {
    await page.mouseMove(rect.x, rect.y);
    await page.waitForTimeout(100);
  }
  await page.mouseClick(rect.x, rect.y);
  return rect.text || 'Profile picture';
}

async function dismissProfilePopups(page) {
  const clicked = await page.evaluate(`(() => {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(d => d.offsetWidth > 100 && d.offsetHeight > 100);
    for (let i = dialogs.length - 1; i >= 0; i--) {
      const dlg = dialogs[i];
      const txt = (dlg.innerText || '').toLowerCase();
      if (
        txt.includes('choose profile picture') ||
        txt.includes('update profile picture') ||
        txt.includes('select profile picture') ||
        txt.includes('add profile picture') ||
        txt.includes('upload photo') ||
        txt.includes('edit profile') ||
        txt.includes('crop')
      ) continue;
      const btns = Array.from(dlg.querySelectorAll('[role="button"], button'));
      const target = btns.find(b => {
        if (!b.offsetWidth || !b.offsetHeight) return false;
        const t = (b.getAttribute('aria-label') || b.innerText || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        return ['not now', 'ok', 'decline', 'skip', 'close'].includes(t);
      });
      if (target) {
        const r = target.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }
    return null;
  })()`, 3000).catch(() => null);
  if (clicked && clicked.x > 0) {
    await page.mouseClick(clicked.x, clicked.y).catch(() => {});
    await page.waitForTimeout(350);
    return true;
  }
  return false;
}

async function openProfilePictureDialogViaEditProfile(page, log) {
  const editBtn = await clickFirstMatchingElement(page, {
    exactTexts: ['edit profile'],
    partialTexts: ['edit profile'],
    selectors: '[role="button"], a, button',
    scopeDialog: false
  });
  if (!editBtn) return { opened: false };
  log(`Opened "${editBtn}" dialog to locate Profile picture row...`);

  // Poll up to 6.5s for "Edit profile" dialog + "Profile picture" row -> "Add"/"Edit"/"Update"
  let rowAction = null;
  const dlgDeadline = Date.now() + 6500;
  while (Date.now() < dlgDeadline) {
    rowAction = await page.evaluate(`(() => {
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(d => d.offsetWidth > 150 && d.offsetHeight > 150);
      const dlg = dialogs[dialogs.length - 1];
      if (!dlg) return null;

      const headings = Array.from(dlg.querySelectorAll('h2, h3, span, div')).filter(el => {
        const t = (el.innerText || '').trim().toLowerCase();
        return t === 'profile picture';
      });
      const coverHead = Array.from(dlg.querySelectorAll('h2, h3, span, div')).find(el => (el.innerText || '').trim().toLowerCase() === 'cover photo');
      const coverTop = coverHead ? coverHead.getBoundingClientRect().top : 99999;

      for (const h of headings) {
        const hr = h.getBoundingClientRect();
        if (!hr.width) continue;
        const btns = Array.from(dlg.querySelectorAll('[role="button"], button, a')).filter(b => {
          const br = b.getBoundingClientRect();
          const bt = (b.innerText || b.getAttribute('aria-label') || '').trim().toLowerCase();
          return br.width > 20 && Math.abs(br.top - hr.top) < 90 && br.top < coverTop && (bt === 'add' || bt === 'edit' || bt === 'update');
        });
        if (btns.length) {
          btns[0].scrollIntoView({ block: 'center' });
          const r = btns[0].getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: btns[0].innerText.trim() };
        }
      }
      return null;
    })()`, 3500).catch(() => null);
    if (rowAction) break;
    await page.waitForTimeout(450);
  }

  if (!rowAction) return { opened: false };

  await page.mouseClick(rowAction.x, rowAction.y);
  log(`Clicked "${rowAction.text}" next to Profile picture...`);
  await page.waitForTimeout(700);
  return { opened: true };
}

/**
 * Navigates to user's Facebook profile, opens the Profile Picture dialog,
 * attaches the image via CDP DOM.setFileInputFiles ONLY inside a verified Profile Picture dialog (never cover photo),
 * and clicks Save.
 */
async function uploadFacebookProfilePicture(page, imagePath, { uid = '', log = () => {}, signal = null } = {}) {
  if (!imagePath || !fs.existsSync(imagePath)) {
    return { ok: false, message: 'Profile image file not found' };
  }

  const curBeforeNav = await page.evaluate(() => (document.body?.innerText || '').toLowerCase(), 2500).catch(() => '');
  const alreadyOnSetUpPicNux = curBeforeNav.includes('update your profile picture') || curBeforeNav.includes('set up your profile');
  if (!alreadyOnSetUpPicNux) {
    const profileUrl = uid && /^\d+$/.test(String(uid))
      ? `https://www.facebook.com/profile.php?id=${uid}`
      : 'https://www.facebook.com/me';
    log(`Opening Facebook Profile page (${profileUrl}) to set profile picture...`);
    await page.goto(profileUrl, { waitUntil: 'commit', timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(800);
  } else {
    log('📸 Already on "Set up your profile / Update your profile picture" screen — uploading photo directly...');
  }

  if (signal?.aborted) throw new Error('Cancelled by user');

  const isProfilePicDialogOpen = async () => page.evaluate(`(() => {
    const url = location.href;
    if (/\\/profile\\/picture|\\/profile_picture|photo_chooser/i.test(url)) return true;
    const bodyLower = (document.body?.innerText || '').toLowerCase();
    if (bodyLower.includes('upload photo') && (bodyLower.includes('profile picture') || bodyLower.includes('set up your profile'))) return true;
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(d => d.offsetWidth > 100 && d.offsetHeight > 100);
    return dialogs.some(d => {
      const txt = (d.innerText || '').toLowerCase();
      return (
        txt.includes('choose profile picture') ||
        txt.includes('update profile picture') ||
        txt.includes('select profile picture') ||
        txt.includes('add profile picture') ||
        txt.includes('upload photo')
      ) && !txt.includes('edit cover photo') && !txt.includes('cover photo');
    });
  })()`, 3500).catch(() => false);

  // Step 1: Wait up to 45s for profile header OR "Set up your profile -> Update your profile picture" screen & click "Choose photo" / Avatar
  let openedTrigger = null;
  let editOpened = false;
  let onMobileSetupNux = false;
  const triggerDeadline = Date.now() + 45000;
  while (Date.now() < triggerDeadline) {
    if (signal?.aborted) throw new Error('Cancelled by user');
    const urlAndText = await page.evaluate(() => ({
      url: location.href,
      lower: (document.body?.innerText || '').toLowerCase()
    }), 4000).catch(() => ({ url: '', lower: '' }));

    if (
      /\/checkpoint(\/|\?|$)|\/login/i.test(urlAndText.url) ||
      urlAndText.lower.includes("confirm you're human") ||
      urlAndText.lower.includes('we suspended your account')
    ) {
      log('⚠️ Profile page hit checkpoint/login — skipping profile picture upload.');
      return { ok: false, checkpoint: true, message: 'Checkpoint or login required on profile page' };
    }

    await dismissProfilePopups(page);

    // Limited / Mobile profile setup intro screen ("Keep setting up your profile" -> "Get Started")
    if (urlAndText.lower.includes('keep setting up your profile') || (urlAndText.lower.includes('set up your profile') && urlAndText.lower.includes('get started') && !urlAndText.lower.includes('update your profile picture'))) {
      const getStartedBtn = await clickFirstMatchingElement(page, {
        exactTexts: ['get started'],
        partialTexts: ['get started'],
        selectors: '[role="button"], button, a, div[tabindex="0"]',
        scopeDialog: false
      });
      if (getStartedBtn) {
        log(`👆 Clicked "${getStartedBtn}" on "Keep setting up your profile" screen...`);
        await page.waitForTimeout(1000);
        continue;
      }
    }

    // Limited / Mobile post-OTP "Set up your profile" -> "Update your profile picture" -> "Choose photo" button
    if (urlAndText.lower.includes('update your profile picture') || urlAndText.lower.includes('upload photo')) {
      onMobileSetupNux = true;
      if (urlAndText.lower.includes('upload photo')) {
        openedTrigger = 'Upload photo sheet';
        break;
      }
      const chooseBtn = await clickFirstMatchingElement(page, {
        exactTexts: ['choose photo', 'add photo', 'upload photo'],
        partialTexts: ['choose photo'],
        selectors: '[role="button"], button, a, div[tabindex="0"]',
        scopeDialog: false
      });
      if (chooseBtn) {
        openedTrigger = chooseBtn;
        log(`Clicked "${chooseBtn}" on Set up your profile screen...`);
        await page.waitForTimeout(900);
        break;
      }
    }

    // Wait until profile UI elements appear (Desktop h1/role=main OR mobile m.facebook.com profile controls)
    const pageReady = await page.evaluate(`(() => {
      const main = document.querySelector('[role="main"]') || document.body;
      if (!main) return false;
      const txt = (main.innerText || '').toLowerCase();
      return !!main.querySelector('h1') || txt.includes('edit profile') || txt.includes('add to story') || txt.includes('update profile picture') || txt.includes('add profile picture');
    })()`, 3500).catch(() => false);

    if (pageReady) {
      openedTrigger = await findAndClickProfileAvatarTrigger(page);
      if (openedTrigger) {
        log(`Clicked "${openedTrigger}" on profile header...`);
        await page.waitForTimeout(750);
        break;
      }
      const editRes = await openProfilePictureDialogViaEditProfile(page, log);
      if (editRes.opened) {
        editOpened = true;
        break;
      }
    }
    await page.waitForTimeout(600);
  }

  if (!openedTrigger && !editOpened) {
    const diag = await page.evaluate(() => ({
      url: location.href,
      snippet: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 140)
    }), 3000).catch(() => ({ url: '', snippet: '' }));
    log(`⚠️ Profile page elements did not appear in time (URL: ${diag.url || 'unknown'}). Page: "${diag.snippet}"`);
    return { ok: false, message: 'Profile page did not finish loading or button not found' };
  }

  // Step 1b: If avatar click opened an action menu ("Choose/Update profile picture" or mobile "Upload photo"), poll briefly & click it
  if (!(await isProfilePicDialogOpen())) {
    const menuDeadline = Date.now() + 2800;
    while (Date.now() < menuDeadline) {
      const menuHit = await clickFirstMatchingElement(page, {
        exactTexts: ['choose profile picture', 'select profile picture', 'update profile picture', 'add profile picture', 'upload photo', 'select photo'],
        partialTexts: ['choose profile picture', 'select profile picture', 'update profile picture', 'upload photo'],
        selectors: '[role="menuitem"], [role="menu"] [role="button"], [role="dialog"] [role="button"], a[href*="profile/picture"], [tabindex="0"]',
        scopeDialog: false
      });
      if (menuHit) {
        log(`Selected "${menuHit}" from profile menu...`);
        await page.waitForTimeout(700);
        break;
      }
      if (await isProfilePicDialogOpen()) break;
      await page.waitForTimeout(400);
    }
  }

  // Step 1c: If clicking avatar still didn't open the dialog (e.g. brand-new empty avatar), use "Edit profile" -> "Profile picture" -> "Add/Edit"
  if (!editOpened && !onMobileSetupNux && !(await isProfilePicDialogOpen())) {
    const editRes = await openProfilePictureDialogViaEditProfile(page, log);
    if (editRes.opened) editOpened = true;
  }

  // Step 2: Prefer real CDP FileChooser intercept when tapping "Upload photo" (prevents attaching to unrelated hidden feed file inputs); fallback to dialog DOM input
  let attachedViaChooser = false;
  if (onMobileSetupNux || (await isProfilePicDialogOpen())) {
    const hasUploadPrompt = await page.evaluate(() => {
      const t = (document.body?.innerText || '').toLowerCase();
      return t.includes('upload photo') || t.includes('+ upload photo');
    }, 2500).catch(() => false);

    if (hasUploadPrompt && page?.session?.send && page?.session?.on) {
      let unsubChooser = null;
      try {
        await page.session.send('Page.enable', {}, 3000).catch(() => {});
        await page.session.send('DOM.enable', {}, 3000).catch(() => {});
        await page.session.send('Page.setInterceptFileChooserDialog', { enabled: true }, 3000);

        const chooserPromise = new Promise((resolve) => {
          const t = setTimeout(() => resolve(null), 4000);
          unsubChooser = page.session.on('Page.fileChooserOpened', (params) => {
            clearTimeout(t);
            resolve(params || null);
          });
        });

        const upBtn = await clickFirstMatchingElement(page, {
          exactTexts: ['upload photo', '+ upload photo', 'choose photo', 'add photo'],
          partialTexts: ['upload photo'],
          selectors: '[role="button"], button, a, div[tabindex="0"], span, div',
          scopeDialog: false
        });
        if (upBtn) log(`👆 Tapped "${upBtn}" — waiting for file chooser...`);

        const chooserEvent = await chooserPromise;
        if (chooserEvent && chooserEvent.backendNodeId) {
          await page.session.send('DOM.setFileInputFiles', {
            backendNodeId: chooserEvent.backendNodeId,
            files: [imagePath]
          }, 5000);
          attachedViaChooser = true;
          log('📤 Attached profile photo cleanly via FileChooser!');
        }
      } catch (fcErr) {
        log(`Note: FileChooser fallback check (${fcErr.message})`);
      } finally {
        try { unsubChooser?.(); } catch {}
        await page.session.send('Page.setInterceptFileChooserDialog', { enabled: false }, 2500).catch(() => {});
      }
    }
  }

  let inputMarked = attachedViaChooser;
  let uploadClickedCount = 0;
  for (let waitTry = 0; !attachedViaChooser && waitTry < 16; waitTry++) {
    if (signal?.aborted) throw new Error('Cancelled by user');
    if (waitTry === 7 && !editOpened && !onMobileSetupNux && !(await isProfilePicDialogOpen())) {
      const editRes = await openProfilePictureDialogViaEditProfile(page, log);
      if (editRes.opened) editOpened = true;
    }
    inputMarked = await page.evaluate(`((allowEditProfileFallback) => {
      const prev = document.querySelector('[data-fc-avatar-input="1"]');
      if (prev) prev.removeAttribute('data-fc-avatar-input');

      const url = location.href;
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(d => d.offsetWidth > 100 && d.offsetHeight > 100);
      let verifiedPicDialogOpen = /\\/profile\\/picture|\\/profile_picture|photo_chooser/i.test(url);

      for (let i = dialogs.length - 1; i >= 0; i--) {
        const dlg = dialogs[i];
        const txt = (dlg.innerText || '').toLowerCase();
        const isChoosePicDlg = txt.includes('choose profile picture') || txt.includes('update profile picture') || txt.includes('select profile picture') || txt.includes('add profile picture') || txt.includes('upload photo');
        if (isChoosePicDlg && !txt.includes('edit cover photo')) {
          verifiedPicDialogOpen = true;
          const inputs = Array.from(dlg.querySelectorAll('input[type="file"]'));
          const imgInput = inputs.find(el => (el.getAttribute('accept') || '').toLowerCase().includes('image')) || inputs[inputs.length - 1];
          if (imgInput) {
            imgInput.setAttribute('data-fc-avatar-input', '1');
            return true;
          }
        }
      }

      if (allowEditProfileFallback) {
        for (let i = dialogs.length - 1; i >= 0; i--) {
          const dlg = dialogs[i];
          const txt = (dlg.innerText || '').toLowerCase();
          if (txt.includes('edit profile') && txt.includes('profile picture')) {
            const coverHead = Array.from(dlg.querySelectorAll('h2, h3, span, div')).find(el => (el.innerText || '').trim().toLowerCase() === 'cover photo');
            const inputs = Array.from(dlg.querySelectorAll('input[type="file"]')).filter(inp => {
              if (!coverHead) return true;
              return !(coverHead.compareDocumentPosition(inp) & Node.DOCUMENT_POSITION_FOLLOWING);
            });
            const imgInput = inputs.find(el => (el.getAttribute('accept') || '').toLowerCase().includes('image')) || inputs[0];
            if (imgInput) {
              imgInput.setAttribute('data-fc-avatar-input', '1');
              return true;
            }
          }
        }
      }

      if (verifiedPicDialogOpen) {
        const allInputs = Array.from(document.querySelectorAll('input[type="file"]')).filter(el => {
          const lbl = (el.getAttribute('aria-label') || '').toLowerCase();
          const containerTxt = (el.closest('form, [role="dialog"], [role="main"]')?.innerText || '').toLowerCase();
          if (lbl.includes('cover') || containerTxt.includes('create post')) return false;
          return true;
        });
        const imgInput = allInputs.find(el => /image/i.test(el.getAttribute('accept') || '')) || allInputs[allInputs.length - 1];
        if (imgInput) {
          imgInput.setAttribute('data-fc-avatar-input', '1');
          return true;
        }
      }
      return false;
    })(${waitTry >= 4})`, 4000).catch(() => false);

    if (inputMarked) break;

    if (uploadClickedCount < 2 && (await isProfilePicDialogOpen())) {
      uploadClickedCount++;
      await page.evaluate(`(() => {
        if (!window.__fcOrigInputClick) window.__fcOrigInputClick = HTMLInputElement.prototype.click;
        HTMLInputElement.prototype.click = function() {
          if ((this.type || '').toLowerCase() === 'file') {
            try {
              const prev = document.querySelector('[data-fc-avatar-input="1"]');
              if (prev) prev.removeAttribute('data-fc-avatar-input');
              if (!this.isConnected && document.body) {
                this.style.display = 'none';
                document.body.appendChild(this);
              }
              this.setAttribute('data-fc-avatar-input', '1');
              window.__fcCapturedFileInput = true;
            } catch {}
            return;
          }
          return window.__fcOrigInputClick.apply(this, arguments);
        };
        setTimeout(() => { if (window.__fcOrigInputClick) HTMLInputElement.prototype.click = window.__fcOrigInputClick; }, 1800);
      })()`, 2000).catch(() => {});
      const upBtn = await clickFirstMatchingElement(page, {
        exactTexts: ['upload photo', '+ upload photo', 'choose photo', 'add photo'],
        partialTexts: ['upload photo'],
        selectors: '[role="button"], button, a, div[tabindex="0"], span, div',
        scopeDialog: false
      });
      if (upBtn) log(`Tapped "${upBtn}" to reveal file input...`);
    }
    await page.waitForTimeout(550);
  }

  if (!attachedViaChooser) {
    if (!inputMarked) {
      log('⚠️ Profile Picture upload dialog did not open — aborted safely (cover photo untouched).');
      return { ok: false, message: 'Profile picture dialog did not open' };
    }

    const attached = await page.setFileInputFiles('[data-fc-avatar-input="1"]', [imagePath]);
    if (!attached) {
      log('⚠️ Failed to attach photo file via CDP.');
      return { ok: false, message: 'DOM.setFileInputFiles failed' };
    }
  }

  log('📤 Uploaded profile photo into Profile Picture dialog — waiting for Save button...');
  await page.waitForTimeout(700);

  // Step 3: Wait up to 25s for enabled Save button inside Profile Picture dialog (or mobile page) and click it
  const saveDeadline = Date.now() + 25000;
  let savedClicked = null;
  while (Date.now() < saveDeadline) {
    if (signal?.aborted) throw new Error('Cancelled by user');
    savedClicked = await clickFirstMatchingElement(page, {
      exactTexts: ['save', 'save changes', 'use this photo', 'set as profile picture', 'use photo', 'done', 'update'],
      partialTexts: ['save', 'use this photo', 'set as profile picture'],
      selectors: '[role="button"], button, input[type="submit"]',
      scopeDialog: true
    });
    if (!savedClicked) {
      savedClicked = await clickFirstMatchingElement(page, {
        exactTexts: ['save', 'save changes', 'use this photo', 'set as profile picture', 'use photo', 'done', 'update'],
        partialTexts: [],
        selectors: '[role="button"], button, input[type="submit"]',
        scopeDialog: false
      });
    }
    if (savedClicked) break;
    await page.waitForTimeout(450);
  }

  if (!savedClicked) {
    log('⚠️ Profile photo uploaded to preview, but Save button did not activate in time.');
    return { ok: false, message: 'Save button not clicked' };
  }

  log(`Clicked "${savedClicked}" — waiting for Facebook to save profile picture...`);
  const closeDeadline = Date.now() + 6500;
  await page.waitForTimeout(900);
  while (Date.now() < closeDeadline) {
    if (!(await isProfilePicDialogOpen())) break;
    await page.waitForTimeout(450);
  }
  log('✅ Profile picture saved on Facebook!');
  return { ok: true };
}

module.exports = {
  inspectPicFolder,
  claimRandomLocalPic,
  restoreUnusedLocalPic,
  pickAndPrepareProfilePic,
  uploadFacebookProfilePicture
};
