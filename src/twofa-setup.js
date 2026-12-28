const { generateTOTP } = require('./auto-login');

const ACCOUNTS_CENTER_2FA_URL = 'https://accountscenter.facebook.com/password_and_security/two_factor';

async function extractFacebookCookiesAndUid(page) {
  if (!page || !page.session) return { uid: '', cookies: '' };
  let allCookies = [];
  try {
    const res = await page.session.send('Network.getCookies', {
      urls: [
        'https://www.facebook.com/',
        'https://web.facebook.com/',
        'https://m.facebook.com/',
        'https://limited.facebook.com/',
        'https://accountscenter.facebook.com/'
      ]
    }).catch(() => ({ cookies: [] }));
    allCookies = res.cookies || [];
  } catch {}

  if (!allCookies.length) {
    try {
      const res = await page.session.send('Storage.getCookies').catch(() => ({ cookies: [] }));
      allCookies = res.cookies || [];
    } catch {}
  }

  const seen = new Map();
  for (const c of allCookies) {
    if (c.domain && c.domain.includes('facebook.com') && c.name && c.value !== undefined) {
      seen.set(c.name, c.value);
    }
  }

  const uid = seen.get('c_user') ? String(seen.get('c_user')) : '';
  const cookieList = [];
  for (const [name, value] of seen.entries()) {
    cookieList.push(`${name}=${value}`);
  }
  const cookies = cookieList.length ? cookieList.join('; ') + ';' : '';
  return { uid, cookies };
}

function isCheckpointState(url = '', lower = '') {
  return (
    /\/checkpoint/i.test(url) ||
    /\/suspended|\/disabled|\/locked/i.test(url) ||
    lower.includes("confirm you're human") ||
    lower.includes("confirm that you're human") ||
    lower.includes("verify you're human") ||
    lower.includes("let us know you're human") ||
    lower.includes('we suspended your account') ||
    lower.includes('suspended your account') ||
    lower.includes('your account has been suspended') ||
    lower.includes('your account has been disabled') ||
    lower.includes('disabled your account') ||
    lower.includes('your account has been locked') ||
    lower.includes('account has been locked') ||
    lower.includes('locked your account') ||
    lower.includes('180 days') ||
    lower.includes('days left to appeal') ||
    lower.includes('submit an appeal') ||
    lower.includes('disagree with decision') ||
    lower.includes('request a review') ||
    lower.includes('upload a photo of yourself') ||
    lower.includes('take a video selfie') ||
    lower.includes('record a video selfie') ||
    lower.includes("help us confirm it's you") ||
    lower.includes('confirm your identity') ||
    lower.includes('unusual activity') ||
    lower.includes('security check') ||
    lower.includes('choose all images')
  );
}

function isSaveDevicePromptState(url = '', lower = '') {
  return (
    /\/login\/save-device/i.test(url) ||
    lower.includes('log in with one tap') ||
    lower.includes('save your password now') ||
    lower.includes('save your login info')
  );
}

function isOnboardingNuxState(lower = '') {
  const t = String(lower || '').toLowerCase();
  // Once the main Facebook feed composer/story bar is visible, inline cards like "Find your friends" are feed cards, not a blocking NUX step.
  if (t.includes("what's on your mind") && t.includes('create story')) {
    return false;
  }
  return (
    t.includes('add a profile picture') ||
    t.includes('turn on notifications') ||
    t.includes('find your friends') ||
    t.includes('upload your contacts')
  );
}

async function clickOverlayActionTarget(page, { exactTexts = ['not now'], partialTexts = [], hrefToken = '', minWidth = 24, maxTextLen = 24, submitForm = false, attrName = 'data-fc-action' } = {}) {
  const targetInfo = await page.evaluate(`((exactList, partialList, hTok, minW, maxLen, attr) => {
    const candidates = [];
    const sel = hTok
      ? 'a[href*="' + hTok + '"], button, [role="button"], a, input[type="submit"], input[type="button"], [tabindex], span, div'
      : 'a, button, [role="button"], input[type="submit"], input[type="button"], [tabindex], span, div';
    for (const raw of document.querySelectorAll(sel)) {
      if (!raw.offsetWidth || !raw.offsetHeight || raw.closest('[aria-hidden="true"], [hidden]')) continue;
      if (raw.disabled || raw.getAttribute('aria-disabled') === 'true') continue;
      const txt = (raw.innerText || raw.value || raw.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      const href = (raw.getAttribute('href') || '').toLowerCase();
      const isExact = exactList.includes(txt);
      const isPartial = !isExact && txt.length <= maxLen && partialList.some(p => txt.includes(p));
      const isHref = !!(hTok && href.includes(hTok));
      if (isExact || isPartial || isHref) {
        const clickable = raw.closest('a, button, [role="button"], input[type="submit"], input[type="button"]') || raw;
        const r = clickable.getBoundingClientRect();
        if (r.width >= minW && r.height >= 16 && r.right > 0 && r.left < window.innerWidth) {
          const isInteractive = clickable.matches('a, button, [role="button"], input[type="submit"], input[type="button"]');
          candidates.push({ el: clickable, exact: isExact, isInteractive, area: r.width * r.height });
        }
      }
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      if (a.exact !== b.exact) return a.exact ? -1 : 1;
      if (a.isInteractive !== b.isInteractive) return a.isInteractive ? -1 : 1;
      return a.area - b.area;
    });
    const chosen = candidates[0].el;
    chosen.setAttribute(attr, '1');
    chosen.scrollIntoView({ block: 'center' });
    const r = chosen.getBoundingClientRect();
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      tag: chosen.tagName,
      text: (chosen.innerText || chosen.value || '').trim()
    };
  })(${JSON.stringify(exactTexts)}, ${JSON.stringify(partialTexts)}, ${JSON.stringify(hrefToken)}, ${minWidth}, ${maxTextLen}, ${JSON.stringify(attrName)})`).catch(() => null);

  if (targetInfo && targetInfo.x > 0) {
    if (typeof page.touchTap === 'function') {
      await page.touchTap(targetInfo.x, targetInfo.y);
      await page.waitForTimeout(110);
    }
    if (typeof page.mouseMove === 'function') {
      await page.mouseMove(targetInfo.x, targetInfo.y);
      await page.waitForTimeout(80);
    }
    await page.mouseClick(targetInfo.x, targetInfo.y);
    await page.waitForTimeout(220);
  }

  await page.evaluate(`((attr, tx, ty, allowSubmit, hTok) => {
    const el = document.querySelector('[' + attr + '="1"]');
    const hit = (tx > 0 && ty > 0) ? document.elementFromPoint(tx, ty) : null;
    for (const node of [hit, el]) {
      if (!node) continue;
      for (const evType of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        try {
          const EvCtor = evType.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
          node.dispatchEvent(new EvCtor(evType, { bubbles: true, cancelable: true, view: window, clientX: tx || 0, clientY: ty || 0 }));
        } catch {}
      }
      try { if (typeof node.click === 'function') node.click(); } catch {}
    }
    if (el) {
      if (allowSubmit) {
        const form = el.closest('form');
        if (form) {
          try {
            if (typeof form.requestSubmit === 'function' && el.matches('button, input[type="submit"]')) form.requestSubmit(el);
            else form.submit();
            return;
          } catch {}
        }
        if (el.tagName === 'A' && el.href) { location.href = el.href; return; }
      }
      el.removeAttribute(attr);
    } else if (allowSubmit && hTok) {
      const link = document.querySelector('a[href*="' + hTok + '"]');
      if (link && link.href) location.href = link.href;
    }
  })(${JSON.stringify(attrName)}, ${Math.round(targetInfo?.x || 0)}, ${Math.round(targetInfo?.y || 0)}, ${!!submitForm}, ${JSON.stringify(hrefToken)})`).catch(() => {});

  return targetInfo;
}

async function dismissSaveDeviceWithNotNow(page, log) {
  if (typeof log === 'function') log('👆 Save-device ("Log in with one tap") prompt detected — clicking "Not Now"...');
  let dismissed = false;
  for (let attempt = 0; attempt < 6; attempt++) {
    let usedLabel = 'Not Now';
    let targetInfo = await clickOverlayActionTarget(page, {
      exactTexts: ['not now', 'skip', 'cancel', 'no thanks'],
      partialTexts: ['not now'],
      hrefToken: 'save-device/cancel',
      minWidth: 30,
      maxTextLen: 20,
      submitForm: attempt >= 1,
      attrName: 'data-fc-notnow'
    });
    if (!targetInfo) {
      const okTarget = await clickOverlayActionTarget(page, {
        exactTexts: ['ok', 'save', 'save info', 'yes'],
        partialTexts: ['save info'],
        hrefToken: 'save-device/save',
        minWidth: 30,
        maxTextLen: 20,
        submitForm: attempt >= 1,
        attrName: 'data-fc-saveok'
      });
      if (okTarget) {
        usedLabel = 'OK';
        targetInfo = okTarget;
      }
    }
    if (attempt === 0 && targetInfo && typeof log === 'function') {
      log(`👆 Tapping "${usedLabel}" (${targetInfo.tag} @ ${Math.round(targetInfo.x)},${Math.round(targetInfo.y)})...`);
    }

    await page.waitForTimeout(1100);
    const curSaveCheck = await page.evaluate(() => ({
      url: location.href,
      lower: (document.body?.innerText || '').toLowerCase()
    }), 3000).catch(() => ({ url: '', lower: '' }));
    if (!isSaveDevicePromptState(curSaveCheck.url, curSaveCheck.lower)) {
      if (typeof log === 'function') log(`✅ Clicked "${usedLabel}" & moved past save-device prompt — continuing...`);
      dismissed = true;
      break;
    }
    if (attempt === 5 && typeof log === 'function') {
      log(`⚠️ Still on "${curSaveCheck.url}" after 6 ${usedLabel} click attempts (target=${targetInfo ? `${targetInfo.tag}:${Math.round(targetInfo.x)},${Math.round(targetInfo.y)}` : 'not found'}).`);
    }
  }
  return dismissed;
}

async function dismissOnboardingNux(page, log) {
  const cur = await page.evaluate(() => ({
    url: location.href,
    lower: (document.body?.innerText || '').toLowerCase()
  }), 3000).catch(() => ({ url: '', lower: '' }));
  if (!isOnboardingNuxState(cur.lower)) return false;

  if (typeof log === 'function') log('👆 Post-signup screen ("Add a profile picture" / onboarding) detected — clicking "Skip"...');
  for (let attempt = 0; attempt < 3; attempt++) {
    await clickOverlayActionTarget(page, {
      exactTexts: ['skip', 'not now', 'skip for now'],
      partialTexts: ['skip'],
      minWidth: 24,
      maxTextLen: 20,
      submitForm: attempt >= 1,
      attrName: 'data-fc-nuxskip'
    });
    await page.waitForTimeout(1000);
    const after = await page.evaluate(() => ({
      lower: (document.body?.innerText || '').toLowerCase()
    }), 3000).catch(() => ({ lower: '' }));
    if (!isOnboardingNuxState(after.lower)) {
      if (typeof log === 'function') log('✅ Skipped post-signup onboarding screen — continuing...');
      return true;
    }
  }
  return false;
}

async function waitForLoggedInCookie(page, log, timeoutMs = 120000, opts = {}) {
  const { failFastOnCheckpoint = false, auto2fa = true } = opts;
  const deadline = Date.now() + timeoutMs;
  let checkpointNoticed = false;
  let checkpointStreak = 0;
  let cleanLoggedInStreak = 0;
  let confirmNoticed = false;
  let lastState = 'no_cookie';
  let lastUid = '';
  let lastCookies = '';

  while (Date.now() < deadline) {
    const { uid, cookies } = await extractFacebookCookiesAndUid(page);
    if (cookies) lastCookies = cookies;
    const state = await page.evaluate(() => ({
      url: location.href,
      lower: (document.body?.innerText || '').toLowerCase()
    }), 4000).catch(() => ({ url: '', lower: '' }));

    const hasFbUrl = !!(state.url && state.url.includes('facebook.com'));
    const onCheckpoint = isCheckpointState(state.url, state.lower);
    const isSaveDevicePrompt = isSaveDevicePromptState(state.url, state.lower);
    const onConfirm = !isSaveDevicePrompt && (
      /confirmemail|\/confirm_?code|\/verify|\/caa\/reg\/confirmation|\/confirmation/i.test(state.url) ||
      state.lower.includes('enter the confirmation code') ||
      state.lower.includes('to confirm your account') ||
      state.lower.includes('enter the 5-digit code') ||
      state.lower.includes('enter the 6-digit code')
    );
    const onRegOrLogin = !isSaveDevicePrompt && /\/reg(\/|\?|$)|\/r\.php|\/login(\/|\?|\.php|$)/i.test(state.url);

    if (onCheckpoint) {
      cleanLoggedInStreak = 0;
      checkpointStreak++;
      if (uid && /^\d+$/.test(uid)) lastUid = uid;
      lastState = 'checkpoint';
      if (!checkpointNoticed) {
        checkpointNoticed = true;
        if (failFastOnCheckpoint) {
          log(`⛔ Checkpoint detected${lastUid ? ` on UID ${lastUid}` : ''} — verifying before closing browser...`);
        } else {
          log(`⏳ Account UID ${lastUid || 'N/A'} is currently on a checkpoint page — complete it in Chrome to continue ${auto2fa ? '2FA' : 'Profile Pic & Export'}...`);
        }
      }
      if (failFastOnCheckpoint && checkpointStreak >= 2) {
        return { ok: false, uid: lastUid, cookies: lastCookies, lastState: 'checkpoint' };
      }
      await page.waitForTimeout(1200);
      continue;
    }

    checkpointStreak = 0;

    const isNuxSkipPrompt = !isSaveDevicePrompt && isOnboardingNuxState(state.lower);
    if (isSaveDevicePrompt || isNuxSkipPrompt) {
      cleanLoggedInStreak = 0;
      if (isSaveDevicePrompt) await dismissSaveDeviceWithNotNow(page, log);
      else await dismissOnboardingNux(page, log);
      // Never return logged_in blindly after clicking Not Now / Skip; re-scan destination page for checkpoint first
      await page.waitForTimeout(1200);
      continue;
    }

    if (uid && /^\d+$/.test(uid) && hasFbUrl) {
      lastUid = uid;
      if (!onConfirm && !onRegOrLogin) {
        cleanLoggedInStreak++;
        if (cleanLoggedInStreak >= 2) {
          return { ok: true, uid, cookies, lastState: 'logged_in' };
        }
        await page.waitForTimeout(1300);
        continue;
      }
      cleanLoggedInStreak = 0;
      if (onConfirm) {
        lastState = 'confirmemail';
        if (!confirmNoticed) {
          confirmNoticed = true;
          log(`⏳ Waiting for account confirmation (confirmemail) to finish before opening ${auto2fa ? '2FA' : 'Profile Pic & Export'}...`);
        }
      } else {
        lastState = 'reg_or_login';
      }
    } else {
      cleanLoggedInStreak = 0;
      if (onConfirm) {
        lastState = 'confirmemail';
      } else if (onRegOrLogin) {
        lastState = 'reg_or_login';
      }
    }
    await page.waitForTimeout(1200);
  }
  return { ok: false, uid: lastUid, cookies: '', lastState };
}

async function clickCenterButton(page, exactTexts = [], partialTexts = []) {
  const rect = await page.evaluate(`((exactList, partialList) => {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(d => d.offsetWidth > 100 && d.offsetHeight > 100);
    const activeDialog = dialogs.length ? dialogs[dialogs.length - 1] : null;
    const selector = '[role="button"], button, a, input[type="submit"], div[tabindex="0"]';
    const rootEls = activeDialog ? Array.from(activeDialog.querySelectorAll(selector)) : Array.from(document.querySelectorAll(selector));
    const fallbackEls = activeDialog ? Array.from(document.querySelectorAll(selector)) : [];

    function findMatch(els) {
      const matches = [];
      for (const el of els) {
        if (!el.offsetWidth || !el.offsetHeight) continue;
        if (el.matches(':disabled') || el.closest('[aria-disabled="true"]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 36 || r.height < 20) continue;
        const txt = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        if (!txt) continue;
        const isExact = exactList.includes(txt);
        const isPartial = !isExact && partialList.some(p => txt.includes(p));
        if (isExact || isPartial) {
          matches.push({ el, isExact, area: r.width * r.height });
        }
      }
      if (!matches.length) return null;
      matches.sort((a, b) => (a.isExact === b.isExact ? a.area - b.area : (a.isExact ? -1 : 1)));
      return matches[0].el;
    }

    const target = findMatch(rootEls) || findMatch(fallbackEls);
    if (!target) return null;
    target.scrollIntoView({ block: 'center' });
    const r = target.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (target.innerText || target.value || '').trim() };
  })(${JSON.stringify(exactTexts)}, ${JSON.stringify(partialTexts)})`).catch(() => null);

  if (!rect || rect.x <= 0) return null;
  if (typeof page.mouseMove === 'function') {
    await page.mouseMove(rect.x, rect.y);
    await page.waitForTimeout(110);
  }
  await page.mouseClick(rect.x, rect.y);
  return rect.text || 'Button';
}

async function typeIntoInput(page, selector, value) {
  const rect = await page.evaluate(`((sel) => {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(d => d.offsetWidth > 100 && d.offsetHeight > 100);
    const activeDialog = dialogs.length ? dialogs[dialogs.length - 1] : null;
    const roots = activeDialog ? [activeDialog, document] : [document];
    let target = null;
    for (const root of roots) {
      const found = Array.from(root.querySelectorAll(sel)).find(e => e.offsetWidth > 0 && e.offsetHeight > 0);
      if (found) {
        target = found;
        break;
      }
    }
    if (!target) return null;
    target.setAttribute('data-fc-active-input', '1');
    target.scrollIntoView({ block: 'center' });
    const r = target.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })(${JSON.stringify(selector)})`).catch(() => null);

  if (!rect) return false;
  const activeSel = '[data-fc-active-input="1"]';
  if (typeof page.mouseMove === 'function') {
    await page.mouseMove(rect.x, rect.y);
    await page.waitForTimeout(100);
  }
  await page.mouseClick(rect.x, rect.y);
  await page.waitForTimeout(250);
  await page.evaluate(`((sel) => {
    const el = document.querySelector(sel);
    if (el) {
      el.focus();
      if (typeof el.select === 'function' && el.value) el.select();
    }
  })(${JSON.stringify(activeSel)})`).catch(() => {});

  if (typeof page.humanType === 'function') {
    await page.humanType(value, 65, 140);
  } else {
    await page.keyboardType(value, 85);
  }
  await page.waitForTimeout(300);

  const cur = await page.evaluate(`((sel) => document.querySelector(sel)?.value || '')(${JSON.stringify(activeSel)})`).catch(() => '');
  if (cur !== value) {
    await page.evaluate(`((sel, val) => {
      const el = document.querySelector(sel);
      if (!el) return;
      el.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })(${JSON.stringify(activeSel)}, ${JSON.stringify(value)})`).catch(() => {});
  }
  await page.evaluate(`((sel) => {
    const el = document.querySelector(sel);
    if (el) el.removeAttribute('data-fc-active-input');
  })(${JSON.stringify(activeSel)})`).catch(() => {});
  return true;
}

async function extract2faSecretFromDom(page) {
  return page.evaluate(`(() => {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(d => d.offsetWidth > 100 && d.offsetHeight > 100);
    const root = dialogs.length ? dialogs[dialogs.length - 1] : document.body || document;
    const candidates = [];
    const nodes = Array.from(root.querySelectorAll('span, div, code, p, strong, b'));
    for (const el of nodes) {
      if (!el.offsetWidth || !el.offsetHeight) continue;
      if (el.children.length > 4) continue;
      let raw = (el.innerText || el.textContent || '').trim();
      if (!raw || raw.length < 16 || raw.length > 96) continue;
      raw = raw.replace(/\\b(?:copy\\s*key|setup\\s*key|secret\\s*key|copy)\\b/gi, '').trim();
      const compact = raw.replace(/\\s+/g, '').toUpperCase();
      if (/^[A-Z2-7]{16,64}$/.test(compact) && (compact.length % 4 === 0 || [16, 20, 24, 26, 32].includes(compact.length))) {
        const hasGroupedSpaces = /^(?:[A-Z2-7]{4}\\s+){3,15}[A-Z2-7]{2,4}$/.test(raw.toUpperCase());
        const hasDigitsAndLetters = /[A-Z]/.test(compact) && /[2-7]/.test(compact);
        if (hasGroupedSpaces || hasDigitsAndLetters) {
          candidates.push({ key: compact, score: (hasGroupedSpaces ? 20 : 0) + compact.length });
        }
      }
    }
    if (!candidates.length) {
      const fullText = (root.innerText || '').toUpperCase();
      const grpMatches = fullText.match(/(?:[A-Z2-7]{4}[\\s-]+){3,15}[A-Z2-7]{2,4}/g) || [];
      for (const gm of grpMatches) {
        const compact = gm.replace(/[^A-Z2-7]/g, '');
        if (compact.length >= 16 && compact.length <= 64 && /[A-Z]/.test(compact) && /[2-7]/.test(compact)) {
          candidates.push({ key: compact, score: 15 + compact.length });
        }
      }
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0].key;
  })()`).catch(() => null);
}

/**
 * Automates enabling Authenticator App 2FA in Meta Accounts Center,
 * extracts the Base32 secret key, submits the live TOTP code,
 * and returns { ok, twoFactorSecret, uid, cookies }.
 */
async function enableTwoFactorAndExport(page, { password = '', log = () => {}, signal = null } = {}) {
  log(`Navigating to Accounts Center 2FA: ${ACCOUNTS_CENTER_2FA_URL}`);
  await page.goto(ACCOUNTS_CENTER_2FA_URL, { waitUntil: 'commit', timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1600);

  let twoFactorSecret = '';
  let twoFactorVerified = false;
  let totpAttempts = 0;
  let lastTotpCode = '';
  let lastTotpSubmitAt = 0;
  let lastPasswordSubmitAt = 0;
  let lastAppMethodAt = 0;
  let accountPicked = false;
  let smsWarned = false;
  let confirmRedirectWarned = false;
  let checkpointStreak2fa = 0;
  let lastGetStartedAt = 0;
  let lastEnterCodeAt = 0;
  const hardDeadline = Date.now() + 215000;
  let deadline = Date.now() + 165000;

  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error('Cancelled by user');
    if ((twoFactorSecret || totpAttempts > 0) && !twoFactorVerified) {
      deadline = Math.min(hardDeadline, Math.max(deadline, Date.now() + 45000));
    }

    const screen = await page.evaluate(`(() => {
      const url = location.href;
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(d => d.offsetWidth > 100 && d.offsetHeight > 100);
      const activeDialog = dialogs.length ? dialogs[dialogs.length - 1] : null;
      const text = ((activeDialog ? activeDialog.innerText : '') || document.body?.innerText || '').trim();
      const lower = text.toLowerCase();
      const scopeRoot = activeDialog || document;
      const hasPasswordInput = !!Array.from(scopeRoot.querySelectorAll('input[type="password"]')).find(e => e.offsetWidth > 0);
      const visibleInputs = Array.from(scopeRoot.querySelectorAll('input')).filter(el => {
        const t = (el.getAttribute('type') || 'text').toLowerCase();
        if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'password', 'search'].includes(t)) return false;
        const placeholder = (el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').toLowerCase();
        if (placeholder.includes('search')) return false;
        return el.offsetWidth > 30 && el.offsetHeight > 16;
      });
      const hasCodeInput = visibleInputs.some(el => {
        const meta = [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('maxlength'), el.getAttribute('inputmode')].join(' ').toLowerCase();
        return /code|otp|6|numeric|digit|confirm|verif/.test(meta) || visibleInputs.length === 1;
      });
      return { url, lower, hasDialog: !!activeDialog, hasPasswordInput, hasCodeInput, visibleTextInputsCount: visibleInputs.length };
    })()`, 6000).catch(() => ({ url: '', lower: '', hasDialog: false, hasPasswordInput: false, hasCodeInput: false, visibleTextInputsCount: 0 }));

    // 0. If Facebook redirected to confirmemail.php before account confirmation settled, wait cleanly instead of racing 2FA
    if (/confirmemail/i.test(screen.url)) {
      if (!confirmRedirectWarned) {
        confirmRedirectWarned = true;
        log('⏳ Redirected to confirmemail.php — complete account confirmation code in Chrome so 2FA can continue...');
      }
      await page.waitForTimeout(2000);
      continue;
    }

    // 0a. Fast-exit if Meta restricts adding 2FA on a brand-new session/device
    if (
      screen.lower.includes("you can't make this change at the moment") ||
      screen.lower.includes("you can’t make this change at the moment") ||
      screen.lower.includes("can't make this change right now") ||
      screen.lower.includes('use a device you')
    ) {
      log('⚠️ Accounts Center blocked 2FA setup on new device/session ("You can\'t make this change at the moment").');
      const { uid, cookies } = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '', cookies: '' }));
      return { ok: false, verified: false, restricted: true, twoFactorSecret, uid, cookies };
    }

    // 0b. Abort cleanly if Facebook pushed account onto a checkpoint during 2FA navigation
    if (isCheckpointState(screen.url, screen.lower)) {
      checkpointStreak2fa++;
      if (checkpointStreak2fa >= 3) {
        log('⛔ Facebook Checkpoint detected during 2FA setup.');
        const { uid, cookies } = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '', cookies: '' }));
        return { ok: false, verified: false, checkpoint: true, twoFactorSecret, uid, cookies };
      }
      await page.waitForTimeout(1200);
      continue;
    }
    checkpointStreak2fa = 0;

    // 1. Completed / verified state check
    if (
      screen.lower.includes('two-factor authentication is on') ||
      screen.lower.includes('two-factor authentication has been turned on') ||
      screen.lower.includes("you've turned on two-factor authentication") ||
      screen.lower.includes('2fa is on') ||
      (totpAttempts > 0 && screen.visibleTextInputsCount === 0 && (
        screen.lower.includes('your security method') ||
        screen.lower.includes('recovery codes') ||
        screen.lower.includes('turn off')
      ))
    ) {
      twoFactorVerified = true;
      await clickCenterButton(page, ['done', 'finish', 'ok'], ['done', 'finish']);
      await page.waitForTimeout(1500);
      log('✅ Verified: 2FA is ON and confirmed by Facebook Accounts Center!');
      break;
    }

    // 2. Password re-authentication prompt ("For your security, please re-enter your password")
    if (screen.hasPasswordInput && (Date.now() - lastPasswordSubmitAt > 12000)) {
      if (!password) {
        log('⚠️ Accounts Center asked to re-enter password, but no password is set.');
        lastPasswordSubmitAt = Date.now();
      } else {
        log('Accounts Center requested password re-entry — typing password & clicking Continue...');
        const ok = await typeIntoInput(page, 'input[type="password"]', password);
        if (ok) {
          lastPasswordSubmitAt = Date.now();
          await page.waitForTimeout(600);
          let contBtn = await clickCenterButton(page, ['continue', 'submit', 'next'], ['continue', 'submit']);
          if (!contBtn) {
            await page.waitForTimeout(500);
            contBtn = await clickCenterButton(page, ['continue', 'submit', 'next'], ['continue', 'submit']);
          }
          log(`Password submitted${contBtn ? ` (clicked "${contBtn}")` : ''}.`);
          await page.waitForTimeout(1800);
          continue;
        }
      }
    }

    // 3. Extract 2FA secret key if displayed (or reveal manual key link if hidden)
    if (!twoFactorSecret) {
      const detectedKey = await extract2faSecretFromDom(page);
      if (detectedKey) {
        const testCode = generateTOTP(detectedKey);
        if (testCode) {
          twoFactorSecret = detectedKey;
          log(`🔑 Extracted 2FA Secret Key: ${twoFactorSecret}`);
          // Click "Enter code" / "Next" / "Continue" if the code input isn't on this exact screen yet
          if (screen.visibleTextInputsCount === 0) {
            const nextBtn = await clickCenterButton(page, ['enter code', 'next', 'continue'], ['enter code', 'next', 'continue']);
            if (nextBtn) {
              lastEnterCodeAt = Date.now();
              log(`Clicked "${nextBtn}" to open 6-digit code input...`);
              await page.waitForTimeout(1400);
              continue;
            }
          }
        }
      } else if (
        screen.lower.includes("can't scan") ||
        screen.lower.includes("cant scan") ||
        screen.lower.includes('trouble scanning') ||
        screen.lower.includes('set up manually') ||
        screen.lower.includes('enter setup key') ||
        screen.lower.includes('enter this key')
      ) {
        const revealBtn = await clickCenterButton(page, [], ["can't scan", 'cant scan', 'trouble scanning', 'set up manually', 'setup key', 'enter this key']);
        if (revealBtn) {
          await page.waitForTimeout(1500);
          continue;
        }
      }
    }

    // 3b. If secret is already extracted but still on "Instructions for setup" screen, click "Enter code" / "Next"
    if (
      twoFactorSecret &&
      !twoFactorVerified &&
      !screen.hasPasswordInput &&
      !screen.hasCodeInput &&
      (Date.now() - lastEnterCodeAt > 3500) &&
      (screen.lower.includes('enter code') || screen.lower.includes('instructions for setup') || screen.lower.includes('copy key') || screen.lower.includes('next'))
    ) {
      const enterCodeBtn = await clickCenterButton(page, ['enter code', 'next', 'continue'], ['enter code', 'next', 'continue']);
      if (enterCodeBtn) {
        lastEnterCodeAt = Date.now();
        log(`Clicked "${enterCodeBtn}" on setup instructions screen...`);
        await page.waitForTimeout(1400);
        continue;
      }
    }

    // 4. Enter live 6-digit TOTP code once secret is known and verification input is visible
    const hasTotpError = /didn't work|invalid|incorrect|try again|expired|wrong code/i.test(screen.lower);
    const readyForTotp = twoFactorSecret &&
      !screen.hasPasswordInput &&
      screen.hasCodeInput &&
      (totpAttempts === 0 || (totpAttempts < 2 && (hasTotpError || Date.now() - lastTotpSubmitAt > 10000))) &&
      (
        screen.visibleTextInputsCount === 1 ||
        screen.lower.includes('6-digit') ||
        screen.lower.includes('confirmation code') ||
        screen.lower.includes('verification code') ||
        screen.lower.includes('enter code') ||
        screen.lower.includes('enter the code') ||
        screen.lower.includes('authentication app') ||
        screen.lower.includes('authenticator')
      );

    if (readyForTotp) {
      // Wait if current 30-second TOTP window is about to expire (<= 5s left) so Facebook never gets a stale code
      const remainingSec = 30 - (Math.floor(Date.now() / 1000) % 30);
      if (remainingSec <= 5) {
        log(`⏳ Current 2FA code expires in ${remainingSec}s — waiting for fresh 30s code...`);
        await page.waitForTimeout((remainingSec + 1) * 1000);
      }

      let totpCode = generateTOTP(twoFactorSecret);
      if (totpCode && totpCode === lastTotpCode && totpAttempts > 0) {
        const waitMore = (30 - (Math.floor(Date.now() / 1000) % 30)) + 1;
        log(`⏳ Waiting ${waitMore}s for next TOTP rotation before retry...`);
        await page.waitForTimeout(waitMore * 1000);
        totpCode = generateTOTP(twoFactorSecret);
      }

      if (totpCode) {
        log(`Generating live 6-digit TOTP code (${totpCode}) [Attempt ${totpAttempts + 1}]...`);
        const marked = await page.evaluate(`(() => {
          const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(d => d.offsetWidth > 100 && d.offsetHeight > 100);
          const root = dialogs.length ? dialogs[dialogs.length - 1] : document;
          const inputs = Array.from(root.querySelectorAll('input')).filter(el => {
            const t = (el.getAttribute('type') || 'text').toLowerCase();
            if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'password', 'search'].includes(t)) return false;
            return el.offsetWidth > 30 && el.offsetHeight > 16;
          });
          if (!inputs.length) return false;
          inputs[0].setAttribute('data-fc-2fa-code', '1');
          inputs[0].value = '';
          return true;
        })()`).catch(() => false);

        if (marked) {
          await typeIntoInput(page, '[data-fc-2fa-code="1"]', totpCode);
          await page.waitForTimeout(500);
          const nextBtn = await clickCenterButton(page, ['next', 'continue', 'confirm', 'submit'], ['next', 'continue', 'confirm']);
          totpAttempts++;
          lastTotpCode = totpCode;
          lastTotpSubmitAt = Date.now();
          log(`Submitted 2FA verification code${nextBtn ? ` (clicked "${nextBtn}")` : ''}. Waiting for Meta confirmation...`);
          await page.waitForTimeout(2000);
          continue;
        }
      }
    }

    // 5a. Click "Get started" intro modal ("Set up extra protection for your Meta Account")
    if (
      !twoFactorSecret &&
      !screen.hasPasswordInput &&
      !screen.hasCodeInput &&
      (Date.now() - lastGetStartedAt > 4000) &&
      (
        screen.lower.includes('get started') ||
        screen.lower.includes('set up extra protection') ||
        screen.lower.includes('add an extra login step')
      )
    ) {
      const startedBtn = await clickCenterButton(page, ['get started', 'turn on', 'set up'], ['get started', 'turn on']);
      if (startedBtn) {
        lastGetStartedAt = Date.now();
        log(`Clicked "${startedBtn}" on Meta 2FA protection modal...`);
        await page.waitForTimeout(1400);
        continue;
      }
    }

    // 5. Select "Authentication app" method ("Help protect your account" -> "Choose how to confirm that it's you") & click Continue
    if (
      !twoFactorSecret &&
      !screen.hasPasswordInput &&
      !screen.hasCodeInput &&
      (Date.now() - lastAppMethodAt > 5000) &&
      (screen.lower.includes('authentication app') || screen.lower.includes('authenticator app')) &&
      !screen.lower.includes('set up extra protection')
    ) {
      const clickedApp = await page.evaluate(`(() => {
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(d => d.offsetWidth > 100 && d.offsetHeight > 100);
        const root = dialogs.length ? dialogs[dialogs.length - 1] : document;
        const els = Array.from(root.querySelectorAll('[role="radio"], label, [role="button"], div'));
        const matches = [];
        for (const el of els) {
          if (!el.offsetWidth || !el.offsetHeight) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 120 || r.height < 28 || r.height > 150) continue;
          const t = (el.innerText || '').toLowerCase();
          if (
            (t.includes('authentication app') || t.includes('authenticator app')) &&
            !t.includes('text message') &&
            !t.includes('sms or whatsapp') &&
            !t.includes('security keys')
          ) {
            const isRadio = el.matches('[role="radio"], label') || !!el.querySelector('input[type="radio"], [role="radio"]');
            const alreadyChecked = el.getAttribute('aria-checked') === 'true' || !!el.querySelector('input[type="radio"]:checked, [aria-checked="true"]');
            matches.push({ el, isRadio, alreadyChecked, area: r.width * r.height });
          }
        }
        if (!matches.length) return null;
        matches.sort((a, b) => (a.isRadio === b.isRadio ? a.area - b.area : (a.isRadio ? -1 : 1)));
        const chosen = matches[0].el;
        chosen.scrollIntoView({ block: 'center' });
        const r = chosen.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, alreadyChecked: matches[0].alreadyChecked };
      })()`).catch(() => null);

      if (clickedApp) {
        log('Selecting "Authentication app" option & clicking Continue...');
        if (!clickedApp.alreadyChecked) {
          if (typeof page.mouseMove === 'function') {
            await page.mouseMove(clickedApp.x, clickedApp.y);
            await page.waitForTimeout(100);
          }
          await page.mouseClick(clickedApp.x, clickedApp.y);
          await page.waitForTimeout(550);
        }
        const contBtn = await clickCenterButton(page, ['continue', 'next'], ['continue', 'next']);
        lastAppMethodAt = Date.now();
        log(`Authentication app confirmed${contBtn ? ` (clicked "${contBtn}")` : ''}.`);
        await page.waitForTimeout(1400);
        continue;
      }
    }

    // 6. Select Account inside Accounts Center if prompted ("Choose an account to set up two-factor authentication")
    if (!accountPicked && (screen.lower.includes('select an account') || screen.lower.includes('choose an account') || screen.lower.includes('choose a profile'))) {
      const accountCard = await page.evaluate(`(() => {
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(d => d.offsetWidth > 100 && d.offsetHeight > 100);
        const root = dialogs.length ? dialogs[dialogs.length - 1] : document;
        const els = Array.from(root.querySelectorAll('[role="button"], a[role="link"], [role="listitem"] [role="button"], div[tabindex="0"]'));
        const matches = [];
        for (const el of els) {
          if (!el.offsetWidth || !el.offsetHeight) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 120 || r.height < 36 || r.height > 165) continue;
          // Exclude left sidebar nav items
          if (!dialogs.length && r.left < 240 && window.innerWidth > 900) continue;
          const t = (el.innerText || '').toLowerCase();
          if (t.includes('facebook') || (t.length > 2 && !t.includes('password and security') && !t.includes('two-factor') && !t.includes('personal details'))) {
            matches.push({ el, area: r.width * r.height });
          }
        }
        if (!matches.length) return null;
        matches.sort((a, b) => a.area - b.area);
        const target = matches[0].el;
        target.scrollIntoView({ block: 'center' });
        const r = target.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`).catch(() => null);

      if (accountCard) {
        log('Selecting Facebook account in Accounts Center...');
        await page.mouseClick(accountCard.x, accountCard.y);
        accountPicked = true;
        await page.waitForTimeout(2500);
        continue;
      }
    }

    // 7. SMS / WhatsApp verification gate before 2FA setup
    if ((screen.lower.includes('check your sms') || screen.lower.includes('check your whatsapp') || screen.lower.includes('enter the confirmation code')) && !twoFactorSecret) {
      if (!smsWarned) {
        smsWarned = true;
        log('⏳ Accounts Center asked for SMS/WhatsApp verification before 2FA. Please approve/enter code in Chrome — waiting...');
      }
    }

    await page.waitForTimeout(800);
  }

  // Post-check on Accounts Center if secret was extracted & submitted but confirmation text wasn't seen yet
  if (twoFactorSecret && totpAttempts > 0 && !twoFactorVerified) {
    try {
      await page.goto(ACCOUNTS_CENTER_2FA_URL, { waitUntil: 'commit', timeout: 12000 }).catch(() => {});
      await page.waitForTimeout(1800);
      const verifyLower = await page.evaluate(() => (document.body?.innerText || '').toLowerCase(), 6000).catch(() => '');
      const notSetupMenu = !verifyLower.includes('choose how') && !verifyLower.includes('add extra security');
      if (
        notSetupMenu && (
          verifyLower.includes('two-factor authentication is on') ||
          verifyLower.includes('two-factor authentication has been turned on') ||
          verifyLower.includes('2fa is on') ||
          verifyLower.includes('your security method') ||
          verifyLower.includes('recovery codes') ||
          verifyLower.includes('turn off')
        )
      ) {
        twoFactorVerified = true;
        log('✅ Double-checked Accounts Center: 2FA is active!');
      } else {
        log('⚠️ Could not confirm final "2FA is ON" screen in Accounts Center — check Chrome if needed.');
      }
    } catch {}
  }

  // Navigate briefly to www.facebook.com to ensure all fresh cookies (c_user, xs, datr, fr, sb) are up-to-date
  await page.goto('https://www.facebook.com/', { waitUntil: 'commit', timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(1200);
  const { uid, cookies } = await extractFacebookCookiesAndUid(page);

  return {
    ok: !!twoFactorSecret && twoFactorVerified,
    verified: twoFactorVerified,
    twoFactorSecret,
    uid,
    cookies
  };
}

module.exports = {
  ACCOUNTS_CENTER_2FA_URL,
  isCheckpointState,
  isSaveDevicePromptState,
  isOnboardingNuxState,
  dismissSaveDeviceWithNotNow,
  dismissOnboardingNux,
  extractFacebookCookiesAndUid,
  waitForLoggedInCookie,
  extract2faSecretFromDom,
  enableTwoFactorAndExport
};
