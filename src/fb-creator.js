const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { generateRandomProfile, generateRandomUserAgent } = require('./random');
const { listProfiles, loadProfile } = require('./index');
const { numberNewProfile } = require('./profile-numbers');
const { startProfile, stopProfile, getSession } = require('./manager');
const { connectOverCDP } = require('./cdp');
const { waitForLoggedInCookie, enableTwoFactorAndExport, extractFacebookCookiesAndUid, isCheckpointState } = require('./twofa-setup');
const { saveAccountLocally, pushToLiveSheet, saveCreatorReportEntry } = require('./sheet-sync');
const { pickAndPrepareProfilePic, uploadFacebookProfilePicture, restoreUnusedLocalPic } = require('./profile-pic');
const { storageRoot } = require('./storage');

const FEMALE_FIRST_NAMES = [
  'Emma', 'Olivia', 'Ava', 'Sophia', 'Isabella', 'Mia', 'Amelia', 'Harper',
  'Evelyn', 'Abigail', 'Emily', 'Elizabeth', 'Mila', 'Ella', 'Avery', 'Sofia',
  'Camila', 'Aria', 'Scarlett', 'Victoria', 'Madison', 'Luna', 'Grace', 'Chloe',
  'Penelope', 'Layla', 'Riley', 'Zoey', 'Nora', 'Lily', 'Hannah', 'Hazel',
  'Violet', 'Aurora', 'Savannah', 'Brooklyn', 'Bella', 'Claire', 'Skylar', 'Lucy',
  'Natalie', 'Audrey', 'Zoe', 'Stella', 'Elena', 'Maya', 'Leah', 'Allison'
];

const LAST_NAMES = [
  'Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Garcia', 'Miller', 'Davis',
  'Rodriguez', 'Martinez', 'Hernandez', 'Lopez', 'Gonzalez', 'Wilson', 'Anderson',
  'Thomas', 'Taylor', 'Moore', 'Jackson', 'Martin', 'Lee', 'Perez', 'Thompson',
  'White', 'Harris', 'Sanchez', 'Clark', 'Ramirez', 'Lewis', 'Robinson', 'Walker',
  'Young', 'Allen', 'King', 'Wright', 'Scott', 'Torres', 'Nguyen', 'Hill', 'Adams',
  'Baker', 'Hall', 'Rivera', 'Campbell', 'Mitchell', 'Carter', 'Roberts', 'Evans'
];

const fbCreatorJobs = new Map();

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];
const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];

function generateRandomBirthday() {
  const monthIdx = Math.floor(Math.random() * 12); // 0..11
  const monthNum = monthIdx + 1;
  const day = 1 + Math.floor(Math.random() * 28); // 1..28
  const year = 1997 + Math.floor(Math.random() * 6); // 1997..2002
  return {
    monthNum,
    monthName: MONTH_NAMES[monthIdx],
    monthAbbr: MONTH_ABBR[monthIdx],
    day,
    year,
    display: `${MONTH_NAMES[monthIdx]} ${day}, ${year}`
  };
}

function generateRandomFemaleName() {
  const firstName = FEMALE_FIRST_NAMES[Math.floor(Math.random() * FEMALE_FIRST_NAMES.length)];
  const lastName = LAST_NAMES[Math.floor(Math.random() * LAST_NAMES.length)];
  return { firstName, lastName, fullName: `${firstName} ${lastName}` };
}

/**
 * Parses proxy strings in formats:
 * - host:port:username:password
 * - host:port
 * - scheme://host:port:username:password
 * - scheme://username:password@host:port
 * - username:password@host:port
 */
function parseProxyInput(rawInput, defaultScheme = 'http') {
  const raw = String(rawInput || '').trim();
  if (!raw) return null;

  const allowedSchemes = ['http', 'https', 'socks5'];
  let scheme = allowedSchemes.includes(defaultScheme) ? defaultScheme : 'http';
  let body = raw;

  const schemeMatch = /^([a-zA-Z0-9]+):\/\/(.+)$/.exec(raw);
  if (schemeMatch) {
    const foundScheme = schemeMatch[1].toLowerCase();
    if (allowedSchemes.includes(foundScheme)) scheme = foundScheme;
    body = schemeMatch[2].trim();
  }

  // Handle user:pass@host:port
  if (body.includes('@')) {
    const atIdx = body.lastIndexOf('@');
    const authPart = body.slice(0, atIdx);
    const hostPart = body.slice(atIdx + 1);
    const hostColon = hostPart.lastIndexOf(':');
    if (hostColon === -1) throw new Error('Invalid proxy format: missing port after host');
    const host = hostPart.slice(0, hostColon).trim();
    const port = Number(hostPart.slice(hostColon + 1).trim());
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Invalid proxy host or port');
    }
    const authColon = authPart.indexOf(':');
    const username = authColon === -1 ? authPart : authPart.slice(0, authColon);
    const password = authColon === -1 ? '' : authPart.slice(authColon + 1);
    return { scheme, host, port, username: username || undefined, password: password || undefined };
  }

  // Handle host:port or host:port:username:password
  const parts = body.split(':');
  if (parts.length < 2) {
    throw new Error('Proxy must be in host:port or host:port:username:password format');
  }

  const host = parts[0].trim();
  const port = Number(parts[1].trim());
  if (!host || /[\s/@\\?#]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid proxy host or port (1-65535)');
  }

  const username = parts.length >= 3 ? parts[2].trim() : '';
  const password = parts.length >= 4 ? parts.slice(3).join(':').trim() : '';

  return {
    scheme,
    host,
    port,
    username: username || undefined,
    password: password || undefined
  };
}

function logJob(job, msg) {
  const ts = new Date().toISOString().slice(11, 19);
  const line = `[${ts}] ${msg}`;
  job.logs.push(line);
  if (job.logs.length > 200) job.logs.shift();
  console.log(`[FBCreator:${job.id}] ${msg}`);
}

async function dismissCookieBanner(page) {
  try {
    const clicked = await page.evaluate(`(() => {
      const buttons = Array.from(document.querySelectorAll('button, div[role="button"]'));
      const btn = buttons.find(el => {
        if (!el.offsetWidth && !el.offsetHeight) return false;
        const txt = (el.innerText || el.getAttribute('aria-label') || '').trim().toLowerCase();
        return txt === 'allow all cookies' || txt === 'allow essential and optional cookies' || txt === 'accept all';
      });
      if (btn) {
        const r = btn.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: btn.innerText };
      }
      return null;
    })()`).catch(() => null);

    if (clicked && clicked.x > 0) {
      await page.mouseClick(clicked.x, clicked.y);
      await page.waitForTimeout(1500);
      return true;
    }
  } catch {}
  return false;
}

const FB_SIGNUP_URL = 'https://www.facebook.com/reg/';

async function locateNameInputs(page) {
  return page.evaluate(`(() => {
    function isVisibleInput(el) {
      if (!el) return false;
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image'].includes(t)) return false;
      const r = el.getBoundingClientRect();
      return r.width > 20 && r.height > 14 && el.offsetParent !== null;
    }

    function getAssociatedText(el) {
      const parts = [];
      if (el.name) parts.push(el.name);
      if (el.id) parts.push(el.id);
      if (el.placeholder) parts.push(el.placeholder);
      const aria = el.getAttribute('aria-label');
      if (aria) parts.push(aria);
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) {
        for (const id of labelledBy.split(/\\s+/)) {
          const ref = document.getElementById(id);
          if (ref && ref.innerText) parts.push(ref.innerText);
        }
      }
      if (el.labels && el.labels.length) {
        for (const lbl of el.labels) {
          if (lbl.innerText) parts.push(lbl.innerText);
        }
      }
      let cur = el.parentElement;
      for (let i = 0; i < 3 && cur; i++) {
        const txt = (cur.innerText || '').trim();
        if (txt && txt.length <= 60) parts.push(txt);
        cur = cur.parentElement;
      }
      return parts.join(' ').replace(/\\s+/g, ' ').trim().toLowerCase();
    }

    const inputs = Array.from(document.querySelectorAll('input')).filter(isVisibleInput);
    let fn = null;
    let ln = null;

    for (const el of inputs) {
      const meta = getAssociatedText(el);
      if (!fn && (el.name === 'firstname' || meta.includes('first name'))) {
        fn = el;
      } else if (!ln && (el.name === 'lastname' || meta.includes('last name') || meta.includes('surname'))) {
        ln = el;
      }
    }

    if ((!fn || !ln) && inputs.length >= 2) {
      const bodyText = (document.body?.innerText || '').toLowerCase();
      if (bodyText.includes('first name') && bodyText.includes('last name')) {
        const withRect = inputs.map(el => ({ el, r: el.getBoundingClientRect() }));
        for (let i = 0; i < withRect.length - 1; i++) {
          const a = withRect[i];
          const b = withRect[i + 1];
          if (Math.abs(a.r.top - b.r.top) < 35 && a.r.left < b.r.left) {
            fn = fn || a.el;
            ln = ln || b.el;
            break;
          }
        }
        if (!fn && !ln) {
          fn = inputs[0];
          ln = inputs[1];
        }
      }
    }

    function boxInfo(el, tag) {
      if (!el) return null;
      el.setAttribute('data-fc-target', tag);
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }

    const fnBox = boxInfo(fn, 'first');
    const lnBox = boxInfo(ln, 'last');
    return { found: !!(fnBox && lnBox), fn: fnBox, ln: lnBox };
  })()`).catch(() => ({ found: false, fn: null, ln: null }));
}

async function waitForSignupForm(page, log) {
  const deadline = Date.now() + 45000;
  let clickedCreateAt = 0;
  let netRetries = 0;

  while (Date.now() < deadline) {
    // Detect browser / proxy connection error pages and retry rotating proxy up to 3 times
    const errCode = await page.evaluate(`(() => {
      if (location.href.startsWith('chrome-error://')) {
        const t = document.body?.innerText || '';
        const m = t.match(/ERR_[A-Z0-9_]+/);
        return m ? m[0] : 'CHROME_NETWORK_ERROR';
      }
      return null;
    })()`).catch(() => null);
    if (errCode) {
      if (netRetries < 3 && ['ERR_TUNNEL_CONNECTION_FAILED', 'ERR_PROXY_CONNECTION_FAILED', 'ERR_CONNECTION_CLOSED', 'ERR_CONNECTION_RESET', 'ERR_TIMED_OUT', 'CHROME_NETWORK_ERROR'].includes(errCode)) {
        netRetries++;
        log(`⚠️ Proxy tunnel blip (${errCode}) on rotating IP — retrying (${netRetries}/3)...`);
        await page.waitForTimeout(1500);
        await page.goto(FB_SIGNUP_URL, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(2000);
        continue;
      }
      throw new Error(`Browser failed to reach facebook.com (${errCode}). Check your proxy connection or credentials.`);
    }

    await dismissCookieBanner(page);

    const located = await locateNameInputs(page);
    if (located && located.found) {
      return located;
    }

    // If not already on /reg or /r.php, see if "Create new account" button is shown
    if (!clickedCreateAt) {
      const btnInfo = await page.evaluate(`(() => {
        const selectors = [
          'a[data-testid="open-registration-form-button"]',
          'a[href*="/r.php"]',
          'a[href*="/reg"]',
          'div[role="button"]',
          'a[role="button"]',
          'button'
        ];
        for (const sel of selectors) {
          for (const el of document.querySelectorAll(sel)) {
            if (!el.offsetWidth || !el.offsetHeight) continue;
            const txt = (el.innerText || el.textContent || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
            if (
              el.matches('a[data-testid="open-registration-form-button"]') ||
              txt === 'create new account' ||
              txt === 'create a new account' ||
              txt === 'create account' ||
              txt.includes('create new account')
            ) {
              el.scrollIntoView({ block: 'center' });
              const r = el.getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: txt };
            }
          }
        }
        return null;
      })()`).catch(() => null);

      if (btnInfo && btnInfo.x > 0) {
        log(`Found "${btnInfo.text}" button. Clicking via mouse...`);
        if (typeof page.mouseMove === 'function') await page.mouseMove(btnInfo.x, btnInfo.y);
        await page.waitForTimeout(150);
        await page.mouseClick(btnInfo.x, btnInfo.y);
        clickedCreateAt = Date.now();
        await page.waitForTimeout(2000);
        continue;
      }
    }

    await page.waitForTimeout(800);
  }

  return await locateNameInputs(page);
}

async function fillNameFieldHuman(page, tag, value) {
  const selector = `[data-fc-target="${tag}"]`;
  const rect = await page.evaluate(`((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })(${JSON.stringify(selector)})`).catch(() => null);

  if (!rect) return false;

  // Human-like mouse move, hover pause, click, and natural typing speed
  if (typeof page.mouseMove === 'function') {
    await page.mouseMove(rect.x, rect.y);
    await page.waitForTimeout(120 + Math.floor(Math.random() * 140));
  }
  await page.mouseClick(rect.x, rect.y);
  await page.waitForTimeout(250 + Math.floor(Math.random() * 200));

  await page.evaluate(`((sel) => {
    const el = document.querySelector(sel);
    if (el) { el.focus(); }
  })(${JSON.stringify(selector)})`).catch(() => {});

  if (typeof page.humanType === 'function') {
    await page.humanType(value, 75, 165);
  } else {
    await page.keyboardType(value, 95);
  }
  await page.waitForTimeout(350);

  // Verify value was typed; if React blocked or missed characters, set cleanly
  const currentVal = await page.evaluate(`((sel) => {
    const el = document.querySelector(sel);
    return el ? el.value : '';
  })(${JSON.stringify(selector)})`).catch(() => '');

  if (currentVal !== value) {
    await page.evaluate(`((sel, val) => {
      const el = document.querySelector(sel);
      if (!el) return;
      el.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })(${JSON.stringify(selector)}, ${JSON.stringify(value)})`).catch(() => {});
  }

  return true;
}

async function selectMetaDropdown(page, {
  triggerLabels = [],
  optionTokens = [],
  nativeSelector = '',
  nativeValueCandidates = []
}) {
  // 1. Check native <select> first (classic Facebook signup fallback)
  if (nativeSelector) {
    const nativeDone = await page.evaluate(`((sel, candidates) => {
      const el = document.querySelector(sel);
      if (!el || !el.offsetWidth || !el.offsetHeight) return false;
      const opts = Array.from(el.options || []);
      const match = opts.find(o => {
        const v = String(o.value || '').trim().toLowerCase();
        const t = String(o.textContent || '').trim().toLowerCase();
        return candidates.includes(v) || candidates.includes(t);
      });
      if (!match) return false;
      el.focus();
      el.value = match.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })(${JSON.stringify(nativeSelector)}, ${JSON.stringify(nativeValueCandidates.map(s => String(s).toLowerCase()))})`).catch(() => false);

    if (nativeDone) return true;
  }

  // 2. Locate Meta custom React dropdown / combobox trigger
  const triggerRect = await page.evaluate(`((labels) => {
    const primaryEls = Array.from(document.querySelectorAll('[role="combobox"], [role="button"], button, [aria-haspopup], [tabindex]'));
    const allEls = primaryEls.length ? [...primaryEls, ...Array.from(document.querySelectorAll('div, span, label'))] : Array.from(document.querySelectorAll('div, span, label'));
    const matches = [];
    for (const el of allEls) {
      if (!el.offsetWidth || !el.offsetHeight) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 55 || r.height < 24 || r.height > 95) continue;
      const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      const aria = (el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      const isExact = labels.some(lbl => txt === lbl || aria === lbl);
      const isPartial = !isExact && labels.some(lbl => (txt && txt.includes(lbl) && txt.length <= lbl.length + 14) || aria.includes(lbl));
      if (isExact || isPartial) {
        const hasInteractive = el.matches('[role="combobox"], [role="button"], button, [aria-haspopup], [tabindex]');
        matches.push({ el, exact: isExact, hasInteractive, area: r.width * r.height });
      }
    }
    if (!matches.length) return null;
    matches.sort((a, b) => {
      if (a.exact !== b.exact) return a.exact ? -1 : 1;
      if (a.hasInteractive !== b.hasInteractive) return a.hasInteractive ? -1 : 1;
      return a.area - b.area;
    });
    const target = matches[0].el;
    target.scrollIntoView({ block: 'center' });
    const r = target.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })(${JSON.stringify(triggerLabels.map(s => String(s).toLowerCase()))})`).catch(() => null);

  if (!triggerRect) return false;

  // Move mouse & open dropdown
  if (typeof page.mouseMove === 'function') {
    await page.mouseMove(triggerRect.x, triggerRect.y);
    await page.waitForTimeout(100 + Math.floor(Math.random() * 120));
  }
  await page.mouseClick(triggerRect.x, triggerRect.y);
  await page.waitForTimeout(550);

  // 3. Wait for popup option and scroll it into view
  const normalizedTokens = optionTokens.map(t => String(t).trim().toLowerCase());
  let optionRect = null;
  const optDeadline = Date.now() + 4500;

  while (Date.now() < optDeadline) {
    optionRect = await page.evaluate(`((tokens) => {
      const roleEls = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [role="listbox"] [role="button"], [role="menu"] [role="button"], [role="dialog"] [role="button"]'));
      const listboxItems = Array.from(document.querySelectorAll('[role="listbox"] div, [role="listbox"] span, [role="menu"] div, [role="menu"] span, li'));
      const priorityPool = [...roleEls, ...listboxItems];
      const searchList = (els) => {
        const found = [];
        for (const el of els) {
          if (!el.offsetWidth || !el.offsetHeight) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 20 || r.height < 16 || r.height > 85) continue;
          const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
          if (!txt) continue;
          if (tokens.includes(txt)) {
            const isRole = el.matches('[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"]');
            found.push({ el, isRole, area: r.width * r.height });
          }
        }
        return found;
      };

      let matches = searchList(priorityPool);
      if (!matches.length) {
        matches = searchList(Array.from(document.querySelectorAll('div, span, li, a, button')));
      }
      if (!matches.length) return null;
      matches.sort((a, b) => (a.isRole === b.isRole ? a.area - b.area : (a.isRole ? -1 : 1)));
      const chosen = matches[0].el;
      chosen.setAttribute('data-fc-opt-target', '1');
      chosen.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = chosen.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })(${JSON.stringify(normalizedTokens)})`).catch(() => null);

    if (optionRect && optionRect.x > 0 && optionRect.y > 0) break;
    await page.waitForTimeout(250);
  }

  if (!optionRect) return false;

  await page.waitForTimeout(140);
  // Re-measure after scrollIntoView settled
  const freshRect = await page.evaluate(`(() => {
    const el = document.querySelector('[data-fc-opt-target="1"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`).catch(() => optionRect) || optionRect;

  if (typeof page.mouseMove === 'function') {
    await page.mouseMove(freshRect.x, freshRect.y);
    await page.waitForTimeout(90 + Math.floor(Math.random() * 110));
  }
  await page.mouseClick(freshRect.x, freshRect.y);
  await page.waitForTimeout(350);

  // Clean up marker & fallback DOM click if popup is still open
  await page.evaluate(`(() => {
    const el = document.querySelector('[data-fc-opt-target="1"]');
    if (el) {
      if (el.offsetWidth > 0 && el.offsetHeight > 0 && document.querySelector('[role="listbox"], [role="menu"]')) {
        el.click();
      }
      el.removeAttribute('data-fc-opt-target');
    }
  })()`).catch(() => {});

  return true;
}

async function selectFemaleGender(page) {
  // 1. Try Meta Account dropdown ("Select your gender")
  const dropdownOk = await selectMetaDropdown(page, {
    triggerLabels: ['select your gender', 'gender'],
    optionTokens: ['female'],
    nativeSelector: 'select[name="preferred_pronoun"]',
    nativeValueCandidates: []
  });
  if (dropdownOk) return true;

  // 2. Fallback: classic Facebook Female radio button (input[name="sex"][value="1"])
  const radioRect = await page.evaluate(`(() => {
    const radio = document.querySelector('input[type="radio"][name="sex"][value="1"]');
    if (radio && radio.offsetWidth > 0) {
      radio.scrollIntoView({ block: 'center' });
      const r = radio.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    const labels = Array.from(document.querySelectorAll('label, [role="radio"]'));
    const femaleLbl = labels.find(l => (l.innerText || '').trim().toLowerCase() === 'female' && l.offsetWidth > 0);
    if (femaleLbl) {
      femaleLbl.scrollIntoView({ block: 'center' });
      const r = femaleLbl.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return null;
  })()`).catch(() => null);

  if (radioRect) {
    if (typeof page.mouseMove === 'function') await page.mouseMove(radioRect.x, radioRect.y);
    await page.waitForTimeout(100);
    await page.mouseClick(radioRect.x, radioRect.y);
    return true;
  }
  return false;
}

async function locateInputByMeta(page, { tag, preferredSelectors = [], metaKeywords = [], excludeTags = [], allowPassword = false }) {
  return page.evaluate(`((tag, prefSels, keywords, exclTags, allowPass) => {
    function isVisible(el) {
      if (!el) return false;
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image'].includes(t)) return false;
      if (!allowPass && t === 'password') return false;
      const r = el.getBoundingClientRect();
      return r.width > 20 && r.height > 14 && el.offsetParent !== null;
    }

    function metaText(el) {
      const parts = [];
      if (el.name) parts.push(el.name);
      if (el.id) parts.push(el.id);
      if (el.placeholder) parts.push(el.placeholder);
      const aria = el.getAttribute('aria-label');
      if (aria) parts.push(aria);
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) {
        for (const id of labelledBy.split(/\\s+/)) {
          const ref = document.getElementById(id);
          if (ref && ref.innerText) parts.push(ref.innerText);
        }
      }
      if (el.labels && el.labels.length) {
        for (const lbl of el.labels) {
          if (lbl.innerText) parts.push(lbl.innerText);
        }
      }
      let cur = el.parentElement;
      for (let i = 0; i < 3 && cur; i++) {
        const txt = (cur.innerText || '').trim();
        if (txt && txt.length <= 80) parts.push(txt);
        cur = cur.parentElement;
      }
      return parts.join(' ').replace(/\\s+/g, ' ').trim().toLowerCase();
    }

    for (const sel of prefSels) {
      const el = document.querySelector(sel);
      if (isVisible(el)) {
        el.setAttribute('data-fc-target', tag);
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return { found: true, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }

    const inputs = Array.from(document.querySelectorAll('input')).filter(el => {
      if (!isVisible(el)) return false;
      const existingTag = el.getAttribute('data-fc-target');
      if (existingTag && exclTags.includes(existingTag)) return false;
      return true;
    });

    for (const el of inputs) {
      const m = metaText(el);
      if (keywords.some(k => m.includes(k))) {
        el.setAttribute('data-fc-target', tag);
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return { found: true, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }

    if (allowPass) {
      const pw = inputs.find(el => (el.getAttribute('type') || '').toLowerCase() === 'password');
      if (pw) {
        pw.setAttribute('data-fc-target', tag);
        pw.scrollIntoView({ block: 'center' });
        const r = pw.getBoundingClientRect();
        return { found: true, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }

    return { found: false };
  })(${JSON.stringify(tag)}, ${JSON.stringify(preferredSelectors)}, ${JSON.stringify(metaKeywords)}, ${JSON.stringify(excludeTags)}, ${Boolean(allowPassword)})`).catch(() => ({ found: false }));
}

async function clickButtonByTexts(page, exactTexts = [], partialTexts = []) {
  const rect = await page.evaluate(`((exactList, partialList) => {
    const els = Array.from(document.querySelectorAll('button[name="websubmit"], button[type="submit"], [role="button"], button, input[type="submit"]'));
    const matches = [];
    for (const el of els) {
      if (!el.offsetWidth || !el.offsetHeight) continue;
      if (el.matches(':disabled') || el.closest('[aria-disabled="true"]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 45 || r.height < 22) continue;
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
    const target = matches[0].el;
    target.scrollIntoView({ block: 'center' });
    const r = target.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (target.innerText || target.value || '').trim() };
  })(${JSON.stringify(exactTexts)}, ${JSON.stringify(partialTexts)})`).catch(() => null);

  if (!rect || rect.x <= 0) return null;
  if (typeof page.mouseMove === 'function') {
    await page.mouseMove(rect.x, rect.y);
    await page.waitForTimeout(120);
  }
  await page.mouseClick(rect.x, rect.y);
  return rect.text || 'Button';
}

async function verifyCreatedSessionOnHomepage(page, log) {
  log('🔄 Verifying via facebook.com whether the account was actually created despite the notice...');
  await page.waitForTimeout(700);
  await page.goto('https://www.facebook.com/', { waitUntil: 'commit', timeout: 14000 }).catch(() => {});
  await page.waitForTimeout(1200);

  const checkDeadline = Date.now() + 9000;
  let attempts = 0;
  while (Date.now() < checkDeadline) {
    attempts++;
    const { uid } = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '' }));
    const cur = await page.evaluate(() => ({
      url: location.href,
      lower: (document.body?.innerText || '').toLowerCase()
    }), 3500).catch(() => ({ url: '', lower: '' }));

    if (isCheckpointState(cur.url, cur.lower)) {
      return { status: 'checkpoint', uid: uid || '' };
    }
    const stillRejected = /confirmemail|\/confirm_?code|\/verify|\/reg(\/|\?|$)|\/r\.php|\/login(\/|\?|\.php|$)/i.test(cur.url);
    if (uid && /^\d+$/.test(uid) && !stillRejected) {
      return { status: 'created', uid };
    }
    if (attempts >= 3 && stillRejected && cur.lower.includes('enter the confirmation code')) {
      return { status: 'rejected', uid: '' };
    }
    await page.waitForTimeout(900);
  }
  return { status: 'rejected', uid: '' };
}

async function waitAndFillOtp(page, job, log) {
  const deadline = Date.now() + 180000;
  let waitedLogged = false;
  let captchaLogged = false;
  let captchaStreak = 0;
  let formErrorStreak = 0;
  let formErrorLogged = '';

  while (Date.now() < deadline) {
    if (job.controller.signal.aborted) {
      throw new Error('Cancelled by user');
    }

    const screenState = await page.evaluate(`(() => {
      const url = location.href;
      const bodyText = (document.body?.innerText || '').trim();
      const lower = bodyText.toLowerCase();
      const hasFirst = !!document.querySelector('[data-fc-target="first"]');
      const hasPass = !!document.querySelector('[data-fc-target="password"]');
      const hasOtpField = !!document.querySelector('input[name="code"], input[id="code_in_cliff"], input[autocomplete="one-time-code"]');
      const hasOtpWords =
        lower.includes('confirmation code') ||
        lower.includes('enter the code') ||
        lower.includes('enter code') ||
        lower.includes('we sent a code') ||
        lower.includes('enter the 5-digit') ||
        lower.includes('enter the 6-digit') ||
        lower.includes('fb-') ||
        lower.includes('check your sms');

      const isCaptcha =
        lower.includes("confirm you're human") ||
        lower.includes('security check') ||
        lower.includes('captcha') ||
        lower.includes('choose all images') ||
        lower.includes('we suspended your account') ||
        lower.includes('your account has been suspended') ||
        lower.includes('your account has been disabled') ||
        lower.includes("help us confirm it's you") ||
        (/\\/checkpoint(\\/|\\?|$)/i.test(url) && !hasOtpField && !hasOtpWords);

      const isConfirmScreen =
        !isCaptcha && (
          /confirm|code|checkpoint|verify/i.test(url) ||
          hasOtpWords ||
          hasOtpField
        );

      let formError = '';
      if (!isConfirmScreen && (/\\/reg(\\/|\\?|$)|\\/r\\.php/i.test(url) || (hasFirst && hasPass))) {
        const errRe = /recently used to verify|try a different number|different account|already in use|already registered|already an account|associated with an existing|please enter a valid mobile|enter a valid mobile|valid mobile number|enter a valid phone|valid phone number|invalid mobile|invalid phone|incorrect phone|incorrect number|password must|try another|cannot create|can't create an account|unable to create|create a new account later|too many attempts|please try again later/i;
        const candidates = [];
        const errNodes = Array.from(document.querySelectorAll('[role="alert"], [aria-live], [id*="error"], div[style*="color"], span, div, p'));
        for (const n of errNodes) {
          if (!n.offsetWidth && !n.offsetHeight) continue;
          const t = (n.innerText || '').replace(/\\s+/g, ' ').trim();
          if (t && t.length >= 12 && t.length <= 240 && errRe.test(t)) {
            candidates.push(t);
          }
        }
        if (candidates.length) {
          candidates.sort((a, b) => a.length - b.length);
          formError = candidates[0];
        }
      }

      return { url, isConfirmScreen, isCaptcha, formError };
    })()`).catch(() => ({ url: '', isConfirmScreen: false, isCaptcha: false, formError: '' }));

    if (screenState.formError) {
      formErrorStreak++;
      if (screenState.formError !== formErrorLogged) {
        formErrorLogged = screenState.formError;
        const isNumberErr = /phone|mobile|number|recently used|different account|already in use|already registered|already an account|associated/i.test(formErrorLogged);
        job.failStage = isNumberErr ? 'Number Rejected' : 'Signup Form';
        job.failReason = formErrorLogged;
        log(`⛔ ${job.failStage}: ${formErrorLogged}`);
      }
      if (formErrorStreak >= 3) {
        job.hitFormError = true;
        return false;
      }
      await page.waitForTimeout(1000);
      continue;
    }
    formErrorStreak = 0;

    if (screenState.isCaptcha) {
      captchaStreak++;
      if (!captchaLogged) {
        captchaLogged = true;
        job.failStage = 'Checkpoint';
        job.failReason = 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").';
        log('⛔ Facebook Checkpoint / Captcha detected — verifying before closing browser...');
      }
      if (captchaStreak >= 5) {
        job.hitCheckpoint = true;
        return false;
      }
      await page.waitForTimeout(1000);
      continue;
    }
    captchaStreak = 0;

    if (screenState.isConfirmScreen) {
      const otpInput = await locateInputByMeta(page, {
        tag: 'otp',
        preferredSelectors: ['input[name="code"]', 'input[id="code_in_cliff"]', 'input[autocomplete="one-time-code"]'],
        metaKeywords: ['confirmation code', 'enter code', 'enter the code', 'code', 'otp', 'fb-'],
        excludeTags: ['first', 'last', 'phone', 'password'],
        allowPassword: false
      });

      // Fallback: if on confirmation screen and still not matched by keyword, pick first visible text/tel/number input
      let foundOtp = otpInput && otpInput.found;
      if (!foundOtp) {
        foundOtp = await page.evaluate(`(() => {
          const inputs = Array.from(document.querySelectorAll('input')).filter(el => {
            const t = (el.getAttribute('type') || 'text').toLowerCase();
            if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'password', 'search'].includes(t)) return false;
            const r = el.getBoundingClientRect();
            return r.width > 40 && r.height > 18 && el.offsetParent !== null;
          });
          if (inputs.length === 1) {
            inputs[0].setAttribute('data-fc-target', 'otp');
            return true;
          }
          return false;
        })()`).catch(() => false);
      }

      if (foundOtp) {
        const currentOtp = String(job.otp || '').trim();
        if (!currentOtp) {
          if (!waitedLogged) {
            waitedLogged = true;
            log('⏳ Verification screen reached! Enter your OTP in the app and click "⚡ Send" (or type directly in browser)...');
          }
        } else {
          log(`Human-typing OTP verification code: "${currentOtp}"...`);
          await page.waitForTimeout(350);
          const otpOk = await fillNameFieldHuman(page, 'otp', currentOtp);
          if (otpOk) {
            await page.waitForTimeout(450);
            const clickedBtn = await clickButtonByTexts(page, ['continue', 'confirm', 'submit', 'next'], ['continue', 'confirm', 'submit']);
            log(`✅ OTP "${currentOtp}" entered${clickedBtn ? ` & clicked "${clickedBtn}"` : ''}! Waiting for Facebook confirmation to finish...`);

            // Wait until Facebook finishes verifying the OTP and redirects off confirmemail/code screen
            const confirmDeadline = Date.now() + 32000;
            let confirmed = false;
            while (Date.now() < confirmDeadline && !job.controller.signal.aborted) {
              await page.waitForTimeout(1000);
              const postState = await page.evaluate(`(() => {
                const u = location.href;
                const txt = (document.body?.innerText || '').toLowerCase();
                const stillOnConfirm = /confirmemail|\\/confirm_?code|\\/verify/i.test(u) ||
                  txt.includes('enter the confirmation code') ||
                  txt.includes('to confirm your account') ||
                  txt.includes('enter the 5-digit code');
                const numRejectedRe = /recently used to verify|try a different number|different account|already in use|already registered|already an account|associated with an existing|cannot create/i;
                let numberErrText = '';
                if (numRejectedRe.test(txt)) {
                  const nodes = Array.from(document.querySelectorAll('[role="alert"], [aria-live], [id*="error"], div[style*="color"], span, div, p'));
                  const hits = [];
                  for (const n of nodes) {
                    if (!n.offsetWidth && !n.offsetHeight) continue;
                    const t = (n.innerText || '').replace(/\\s+/g, ' ').trim();
                    if (t && t.length >= 12 && t.length <= 240 && numRejectedRe.test(t)) hits.push(t);
                  }
                  hits.sort((a, b) => a.length - b.length);
                  numberErrText = hits[0] || 'Phone number recently used to verify a different account.';
                }
                const hasOtpError =
                  txt.includes("doesn't match") ||
                  txt.includes('is invalid') ||
                  txt.includes('has expired') ||
                  txt.includes('invalid code') ||
                  txt.includes('incorrect code') ||
                  txt.includes("isn't valid") ||
                  txt.includes('try again');
                return { u, stillOnConfirm, hasOtpError, numberErrText };
              })()`).catch(() => ({ u: '', stillOnConfirm: true, hasOtpError: false, numberErrText: '' }));

              if (postState.numberErrText || postState.hasOtpError) {
                const isNumReject = !!postState.numberErrText;
                const noticeLabel = isNumReject
                  ? `"${postState.numberErrText}"`
                  : `OTP "${currentOtp}" invalid/expired`;
                log(`⚠️ Facebook showed ${noticeLabel} on confirmemail — checking if account actually created...`);

                const verified = await verifyCreatedSessionOnHomepage(page, log);
                if (verified.status === 'created') {
                  log(`✅ Confirmed: ID WAS created (UID: ${verified.uid})! Continuing automatically...`);
                  return true;
                }
                if (verified.status === 'checkpoint') {
                  job.failStage = 'Checkpoint';
                  job.failReason = 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").';
                  job.hitCheckpoint = true;
                  return false;
                }
                job.failStage = isNumReject ? 'Number Rejected' : 'OTP Invalid / Expired';
                job.failReason = isNumReject
                  ? postState.numberErrText
                  : `OTP "${currentOtp}" is invalid or has expired.`;
                job.hitFormError = true;
                log(`⛔ Account was NOT created (${job.failReason}) — closing browser...`);
                return false;
              }

              // If Facebook shows "Account Confirmed" dialog with "OK", click OK to enter facebook.com
              const hasConfirmedDialog = await page.evaluate(`(() => {
                const txt = (document.body?.innerText || '').toLowerCase();
                return txt.includes('account confirmed') || txt.includes('successfully confirmed your account');
              })()`).catch(() => false);
              if (hasConfirmedDialog) {
                await clickButtonByTexts(page, ['ok', 'continue', 'done'], ['ok', 'continue']);
                await page.waitForTimeout(2500);
                confirmed = true;
                break;
              }

              if (!postState.stillOnConfirm && !/\/reg\/|\/r\.php/i.test(postState.u)) {
                confirmed = true;
                break;
              }
            }

            if (confirmed) {
              await page.waitForTimeout(2000);
              log('✅ Account OTP confirmed on Facebook!');
              return true;
            }
            // If still on confirmation page, continue waiting in outer loop or return false cleanly
            if (!job.failReason) {
              job.failStage = 'OTP Verification';
              job.failReason = `OTP "${currentOtp}" submitted, but Facebook did not complete confirmation.`;
            }
            return false;
          }
        }
      }
    }

    await page.waitForTimeout(1000);
  }

  if (!job.failReason) {
    job.failStage = 'OTP Verification';
    job.failReason = formErrorLogged
      ? `Signup/Form notice: ${formErrorLogged}`
      : (captchaLogged ? 'Stopped at Security / Captcha checkpoint.' : 'Timed out waiting for OTP screen or confirmation.');
  }
  log('⏳ Timed out waiting for OTP verification screen. Browser left OPEN for manual completion.');
  return false;
}

async function closeCreatorBrowser(page, connection, profileName) {
  try { page?.session?.close?.(); } catch {}
  try { connection?.browser?.session?.close?.(); } catch {}
  await new Promise(r => setTimeout(r, 400));
  if (profileName) {
    await stopProfile(profileName).catch(() => {});
  }
}

async function handleFatalFailureAndClose({ item, job, cleanPhone, finalName, uid = '', stage = 'Checkpoint', reason = 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").', page, connection, log }) {
  item.failStage = stage;
  item.failReason = reason;
  log(`⛔ [${stage}] ${reason}${uid ? ` (UID: ${uid})` : ''} — closing browser "${finalName}" cleanly...`);

  saveCreatorReportEntry({
    number: cleanPhone.replace(/^\+/, ''),
    otp: item.otp,
    femaleName: item.femaleName,
    profileName: finalName,
    uid: uid || item.uid || '',
    status: 'failed',
    stage,
    reason
  });
  item.state = 'failed';
  item.error = reason;
  job.failed++;
  await closeCreatorBrowser(page, connection, finalName);
}

function computeParallelWindowBounds(slotIndex = 0, totalSlots = 1, screenBounds = null) {
  if (totalSlots <= 1) return null;
  const sx = Number.isFinite(Number(screenBounds?.x)) ? Number(screenBounds.x) : 0;
  const sy = Number.isFinite(Number(screenBounds?.y)) ? Number(screenBounds.y) : 0;
  const sw = Math.max(800, Number(screenBounds?.width) || 1366);
  const sh = Math.max(540, Number(screenBounds?.height) || 728);

  const cols = totalSlots <= 3
    ? totalSlots
    : (totalSlots <= 6 ? Math.ceil(totalSlots / 2) : (totalSlots <= 8 ? 4 : Math.ceil(totalSlots / 2)));
  const rows = Math.ceil(totalSlots / cols);

  const gap = 4;
  const tileH = Math.floor((sh - gap * (rows - 1)) / rows);
  const rawTileW = Math.floor((sw - gap * (cols - 1)) / cols);
  // Chromium desktop on Windows clamps minimum width around ~500px; keep rightmost tile inside screen
  const effectiveW = Math.max(rawTileW, Math.min(500, sw));

  const slot = Math.max(0, slotIndex % totalSlots);
  const col = slot % cols;
  const row = Math.floor(slot / cols);

  let x;
  if (rawTileW >= 500 || cols === 1) {
    x = sx + col * (rawTileW + gap);
  } else {
    const maxStartX = sx + Math.max(0, sw - effectiveW);
    x = Math.round(sx + (col * (maxStartX - sx)) / (cols - 1));
  }
  const y = sy + row * (tileH + gap);
  const width = (rawTileW >= 500 && col === cols - 1) ? Math.max(360, (sx + sw) - x) : rawTileW;
  const height = row === rows - 1 ? Math.max(300, (sy + sh) - y) : tileH;

  return { x, y, width, height };
}

async function runSingleAccountItem(job, item, parsedProxy, { slotIndex = 0, parallelSlots = 1 } = {}) {
  const {
    platform = 'Windows',
    alwaysRandomUa = true,
    customUserAgent = '',
    folder = 'General',
    autoFill = true,
    warmupFirst = true,
    auto2fa = true,
    autoExport = true,
    autoProfilePic = false,
    profilePicFolder = '',
    aiPicFallback = true,
    sheetUrl = '',
    customFirstName = '',
    customLastName = '',
    screenBounds = null,
    password = ''
  } = job.payload;

  const prefix = job.total > 1 ? `[#${item.index}] ` : '';
  const log = (msg) => logJob(job, `${prefix}${msg}`);

  let connection = null;
  let page = null;

  try {
    item.state = 'running';

    // 1. Pick Platform & Generate Always-Random User-Agent
    const targetPlatform = platform === 'random'
      ? (Math.random() > 0.3 ? 'Windows' : 'Android')
      : (['Windows', 'macOS', 'Linux', 'Android'].includes(platform) ? platform : 'Windows');

    const profile = generateRandomProfile({ platforms: [targetPlatform] });
    if (alwaysRandomUa !== false || !customUserAgent.trim() || job.total > 1) {
      profile.userAgent = generateRandomUserAgent(targetPlatform);
    } else {
      profile.userAgent = customUserAgent.trim();
    }

    item.userAgent = profile.userAgent;
    job.userAgent = profile.userAgent;
    log(`Generated random User-Agent (${targetPlatform}): ${profile.userAgent}`);

    // 2. Assign Folder & Unique Profile Name synchronously to stay parallel-safe
    const cleanFolder = (typeof folder === 'string' && folder.trim()) ? folder.trim() : 'General';
    profile.folder = cleanFolder;
    if (parsedProxy) {
      profile.proxy = parsedProxy;
    }

    const profilesDir = path.join(storageRoot, 'profiles');
    fs.mkdirSync(profilesDir, { recursive: true });
    const existingNames = new Set(listProfiles());
    const baseName = `fb-create-${crypto.randomBytes(3).toString('hex')}`;
    let finalName = baseName;
    let idx = 2;
    while (existingNames.has(finalName)) {
      finalName = `${baseName}-${idx++}`;
    }
    profile.name = finalName;
    profile.createdAt = new Date().toISOString();
    numberNewProfile(profile, profilesDir);

    const profileFile = path.join(profilesDir, finalName + '.json');
    fs.writeFileSync(profileFile, JSON.stringify(profile, null, 2));
    item.profileName = finalName;
    job.profileName = finalName;
    log(`Created profile "${finalName}" in folder "${cleanFolder}".`);

    // 3. Generate Random Female Name & Random Birthday (1997-2002)
    const femaleName = generateRandomFemaleName();
    const firstName = (customFirstName && customFirstName.trim()) ? customFirstName.trim() : femaleName.firstName;
    const lastName = (customLastName && customLastName.trim()) ? customLastName.trim() : femaleName.lastName;
    const birthday = generateRandomBirthday();
    item.femaleName = `${firstName} ${lastName}`;
    item.birthday = birthday.display;
    job.femaleName = item.femaleName;
    job.birthday = birthday.display;
    job.gender = 'Female';

    // 4. Launch Chrome Browser with Proxy, Matched Timezone/Geo & Random UA
    const initialUrl = warmupFirst !== false ? 'https://www.facebook.com/' : FB_SIGNUP_URL;
    const tileBounds = computeParallelWindowBounds(slotIndex, parallelSlots, screenBounds);
    log(tileBounds
      ? `Launching Chrome browser window [Slot ${slotIndex + 1}/${parallelSlots}: ${tileBounds.width}x${tileBounds.height} @ ${tileBounds.x},${tileBounds.y}]...`
      : 'Launching Chrome browser window with proxy & geo-matched fingerprint...');
    await startProfile(finalName, tileBounds
      ? {
          startMaximized: false,
          ephemeralDebugPort: true,
          windowOverride: { width: tileBounds.width, height: tileBounds.height },
          windowPosition: { x: tileBounds.x, y: tileBounds.y },
          openUrl: initialUrl
        }
      : {
          startMaximized: true,
          openUrl: initialUrl
        }
    );

    if (job.controller.signal.aborted) {
      throw new Error('Cancelled by user');
    }

    const session = getSession(finalName);
    if (!session || !session.cdpPort) {
      throw new Error('Browser launched but CDP port could not be detected.');
    }

    connection = await connectOverCDP(session.cdpPort);
    page = connection.page || await connection.context.newPage();

    await page.forceActive().catch(() => {});
    if (tileBounds && typeof page.setWindowBounds === 'function') {
      await page.setWindowBounds({
        left: tileBounds.x,
        top: tileBounds.y,
        width: tileBounds.width,
        height: tileBounds.height,
        windowState: 'normal'
      }).catch(() => {});
    } else if (typeof page.setWindowState === 'function') {
      await page.setWindowState('maximized').catch(() => {});
    }

    if (warmupFirst !== false) {
      log('Warming up facebook.com homepage (building initial cookies)...');
      // Smart wait: proceed as soon as homepage interactive buttons render (up to 2.5s)
      const warmDeadline = Date.now() + 2500;
      let clickedBtn = null;
      while (Date.now() < warmDeadline) {
        if (job.controller.signal.aborted) throw new Error('Cancelled by user');
        await dismissCookieBanner(page);
        clickedBtn = await clickButtonByTexts(page, ['create new account', 'create a new account'], ['create new account']);
        if (clickedBtn) break;
        await page.waitForTimeout(350);
      }
      if (typeof page.mouseMove === 'function') {
        await page.mouseMove(300 + Math.floor(Math.random() * 350), 240 + Math.floor(Math.random() * 200)).catch(() => {});
      }
      if (clickedBtn) {
        log(`Clicked "${clickedBtn}" on homepage...`);
        const formDeadline = Date.now() + 2200;
        while (Date.now() < formDeadline) {
          const check = await locateNameInputs(page);
          if (check && check.found) break;
          await page.waitForTimeout(350);
        }
      }
      const alreadyForm = await locateNameInputs(page);
      if (!alreadyForm || !alreadyForm.found) {
        log(`Opening signup page: ${FB_SIGNUP_URL}`);
        await page.goto(FB_SIGNUP_URL, { waitUntil: 'commit', timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(450);
      }
    } else {
      log(`Opening signup page: ${FB_SIGNUP_URL}`);
      const currentUrl = await page.evaluate(() => location.href, 4000).catch(() => '');
      if (!currentUrl || (!currentUrl.includes('/reg') && !currentUrl.includes('/r.php'))) {
        await page.goto(FB_SIGNUP_URL, { waitUntil: 'commit', timeout: 15000 }).catch(() => {});
      }
      await page.waitForTimeout(450);
    }

    if (autoFill === false) {
      log('Browser is open on Facebook signup page (Auto-fill disabled).');
      item.state = 'completed';
      job.completed++;
      return;
    }

    // 5. Wait for Signup Form
    log('Waiting for Facebook signup form (First name & Last name fields)...');
    const located = await waitForSignupForm(page, log);
    if (!located || !located.found) {
      throw new Error('Could not find First name / Last name fields on signup page.');
    }

    // 6. Human-like Typing of Random Female Name
    log(`Human-typing female name: "${firstName} ${lastName}"...`);
    await page.waitForTimeout(450 + Math.floor(Math.random() * 300));
    const fnOk = await fillNameFieldHuman(page, 'first', firstName);
    await page.waitForTimeout(350 + Math.floor(Math.random() * 300));
    const lnOk = await fillNameFieldHuman(page, 'last', lastName);
    if (!fnOk || !lnOk) {
      throw new Error('Signup form opened, but could not fill name fields cleanly.');
    }

    // 7. Random Birthday (Month, Day, Year 1997-2002)
    log(`Selecting Birthday: ${birthday.monthName} ${birthday.day}, ${birthday.year}...`);
    await page.waitForTimeout(300 + Math.floor(Math.random() * 250));
    const monthOk = await selectMetaDropdown(page, {
      triggerLabels: ['month'],
      optionTokens: [birthday.monthName, birthday.monthAbbr, String(birthday.monthNum), String(birthday.monthNum).padStart(2, '0')],
      nativeSelector: 'select[name="birthday_month"], #month',
      nativeValueCandidates: [String(birthday.monthNum), birthday.monthName, birthday.monthAbbr]
    });
    await page.waitForTimeout(250 + Math.floor(Math.random() * 200));
    const dayOk = await selectMetaDropdown(page, {
      triggerLabels: ['day'],
      optionTokens: [String(birthday.day), String(birthday.day).padStart(2, '0')],
      nativeSelector: 'select[name="birthday_day"], #day',
      nativeValueCandidates: [String(birthday.day)]
    });
    await page.waitForTimeout(250 + Math.floor(Math.random() * 200));
    const yearOk = await selectMetaDropdown(page, {
      triggerLabels: ['year'],
      optionTokens: [String(birthday.year)],
      nativeSelector: 'select[name="birthday_year"], #year',
      nativeValueCandidates: [String(birthday.year)]
    });
    log(`Birthday → Month:${monthOk ? 'OK' : 'Skip'} Day:${dayOk ? 'OK' : 'Skip'} Year:${yearOk ? 'OK' : 'Skip'}`);

    // 8. Always Select Gender = Female
    await page.waitForTimeout(300 + Math.floor(Math.random() * 200));
    const genderOk = await selectFemaleGender(page);
    log(`Gender (Female) → ${genderOk ? 'OK' : 'Manual'}`);

    // 9. Fill Mobile Number
    let phoneOk = false;
    const cleanPhone = String(item.phone || '').trim();
    if (cleanPhone) {
      await page.waitForTimeout(300 + Math.floor(Math.random() * 200));
      log(`Human-typing phone: "${cleanPhone}"...`);
      const phoneLoc = await locateInputByMeta(page, {
        tag: 'phone',
        preferredSelectors: ['input[name="reg_email__"]'],
        metaKeywords: ['mobile number or email', 'mobile number', 'phone number', 'email or mobile'],
        excludeTags: ['first', 'last', 'password'],
        allowPassword: false
      });
      if (phoneLoc && phoneLoc.found) {
        phoneOk = await fillNameFieldHuman(page, 'phone', cleanPhone);
      }
      log(`Phone → ${phoneOk ? 'OK' : 'Field not found'}`);
    }

    // 10. Fill Fixed Password
    let passOk = false;
    const cleanPassword = String(password || '');
    if (cleanPassword) {
      await page.waitForTimeout(300 + Math.floor(Math.random() * 200));
      log('Human-typing configured password...');
      const passLoc = await locateInputByMeta(page, {
        tag: 'password',
        preferredSelectors: ['input[name="reg_passwd__"]', 'input[type="password"]'],
        metaKeywords: ['new password', 'password'],
        excludeTags: ['first', 'last', 'phone'],
        allowPassword: true
      });
      if (passLoc && passLoc.found) {
        passOk = await fillNameFieldHuman(page, 'password', cleanPassword);
      }
      log(`Password → ${passOk ? 'OK' : 'Field not found'}`);
    }

    if (cleanPhone || cleanPassword) {
      try {
        const savedProfile = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
        if (cleanPhone) savedProfile.phone = cleanPhone;
        if (cleanPassword) savedProfile.password = cleanPassword;
        fs.writeFileSync(profileFile, JSON.stringify(savedProfile, null, 2));
      } catch {}
    }

    // 11. Submit & Handle OTP Verification
    let reportEntrySaved = false;
    let otpFinished = false;
    let hitCheckpointDuringSignup = false;
    let hitFormErrorDuringSignup = false;
    if (phoneOk && passOk) {
      await page.waitForTimeout(400 + Math.floor(Math.random() * 250));
      log('Clicking Submit / Sign Up button...');
      const submitBtn = await clickButtonByTexts(page, ['submit', 'sign up', 'next', 'continue'], ['sign up', 'submit']);
      if (submitBtn) {
        log(`Clicked "${submitBtn}". Waiting for OTP verification screen...`);
        await page.waitForTimeout(2500);
        const otpProxyJob = {
          controller: job.controller,
          get otp() { return item.otp; },
          set otp(v) { item.otp = v; },
          set failStage(v) { item.failStage = v; },
          get failStage() { return item.failStage; },
          set failReason(v) { item.failReason = v; },
          get failReason() { return item.failReason; },
          set hitCheckpoint(v) { hitCheckpointDuringSignup = !!v; },
          get hitCheckpoint() { return hitCheckpointDuringSignup; },
          set hitFormError(v) { hitFormErrorDuringSignup = !!v; },
          get hitFormError() { return hitFormErrorDuringSignup; }
        };
        otpFinished = await waitAndFillOtp(page, otpProxyJob, log);
        if (!otpFinished && (hitCheckpointDuringSignup || hitFormErrorDuringSignup)) {
          await handleFatalFailureAndClose({
            item,
            job,
            cleanPhone,
            finalName,
            uid: item.uid || '',
            stage: hitCheckpointDuringSignup ? 'Checkpoint' : (item.failStage || 'Number Rejected'),
            reason: item.failReason || (hitCheckpointDuringSignup
              ? 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").'
              : 'Number rejected by Facebook signup form.'),
            page,
            connection,
            log
          });
          page = null;
          connection = null;
          reportEntrySaved = true;
          return;
        }
      } else {
        item.failStage = 'Signup Form';
        item.failReason = 'Could not find Submit / Sign Up button on signup page.';
        log('⚠️ Could not find Submit button automatically.');
      }
    } else {
      if (!phoneOk && cleanPhone) {
        item.failStage = 'Signup Form';
        item.failReason = 'Phone number input field was not found on signup form.';
      }
      log(`✅ Done! Filled Name "${firstName} ${lastName}", Birthday "${birthday.display}", Gender "Female". Browser left OPEN.`);
    }

    // 12. Post-Login Automation: With 2FA OR Without 2FA (Optional Profile Pic + Export to Sheet)
    const shouldExport = autoExport !== false;
    const shouldRun2fa = auto2fa !== false;
    const hasPicFolder = !!(profilePicFolder && String(profilePicFolder).trim());
    const shouldUploadPic = autoProfilePic !== false && (hasPicFolder || aiPicFallback !== false);
    if (shouldExport && (otpFinished || (phoneOk && passOk))) {
      log(`Waiting for confirmed logged-in Facebook session before ${shouldRun2fa ? '2FA setup' : (shouldUploadPic ? 'Profile Pic & Export' : 'Sheet Export')}...`);
      const loginInfo = await waitForLoggedInCookie(page, log, 120000, {
        failFastOnCheckpoint: true,
        auto2fa: shouldRun2fa
      });
      if (loginInfo.ok && loginInfo.uid) {
        item.uid = loginInfo.uid;
        job.uid = loginInfo.uid;
        log(`✅ Confirmed inside Facebook (UID: ${loginInfo.uid}). Settling session before ${shouldRun2fa ? 'opening 2FA link' : (shouldUploadPic ? 'uploading Profile Pic' : 'saving & closing')}...`);
        await clickButtonByTexts(page, ['ok', 'not now'], ['ok']).catch(() => {});
        if (shouldRun2fa || !shouldUploadPic) {
          const curHostUrl = await page.evaluate(() => location.href).catch(() => '');
          if (!/\/\/(www|web)\.facebook\.com\//i.test(curHostUrl)) {
            await page.goto('https://www.facebook.com/', { waitUntil: 'commit', timeout: 12000 }).catch(() => {});
          }
          await page.waitForTimeout(shouldRun2fa ? 1100 : 500);
        } else {
          await page.waitForTimeout(450);
        }

        let twofaRes = {
          ok: true,
          verified: true,
          twoFactorSecret: '',
          uid: loginInfo.uid,
          cookies: loginInfo.cookies
        };
        if (shouldRun2fa) {
          twofaRes = await enableTwoFactorAndExport(page, {
            password: cleanPassword,
            log,
            signal: job.controller.signal
          });
          if (twofaRes && twofaRes.checkpoint) {
            await handleFatalFailureAndClose({
              item,
              job,
              cleanPhone,
              finalName,
              uid: twofaRes.uid || loginInfo.uid,
              stage: 'Checkpoint',
              reason: 'Account hit Facebook Checkpoint during 2FA setup.',
              page,
              connection,
              log
            });
            page = null;
            connection = null;
            reportEntrySaved = true;
            return;
          }
        } else {
          log(`⚡ Without-2FA Mode active: skipping Accounts Center 2FA — ${shouldUploadPic ? 'going directly to Profile Pic & Export' : 'saving session & closing'}...`);
        }

        let picRes = { ok: false, skipped: true };
        if (shouldUploadPic) {
          picRes = await maybeUploadProfilePicture(page, {
            uid: twofaRes.uid || loginInfo.uid,
            autoProfilePic,
            profilePicFolder,
            aiPicFallback,
            log,
            signal: job.controller.signal
          });
        } else {
          log('⏭️ Profile Pic skipped (disabled or no folder selected) — proceeding directly to save & close browser...');
        }
        if (picRes && picRes.checkpoint) {
          await handleFatalFailureAndClose({
            item,
            job,
            cleanPhone,
            finalName,
            uid: twofaRes.uid || loginInfo.uid,
            stage: 'Checkpoint',
            reason: 'Account hit Facebook Checkpoint on profile page.',
            page,
            connection,
            log
          });
          page = null;
          connection = null;
          reportEntrySaved = true;
          return;
        }

        const freshSession = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '', cookies: '' }));
        const finalUid = freshSession.uid || twofaRes.uid || loginInfo.uid;
        const finalCookies = freshSession.cookies || twofaRes.cookies || loginInfo.cookies;
        const finalSecret = twofaRes.twoFactorSecret || '';
        const cleanNumForSheet = cleanPhone.replace(/^\+/, '');

        item.uid = finalUid;
        item.twoFactorSecret = finalSecret;
        job.uid = finalUid;
        job.twoFactorSecret = finalSecret;

        // Update profile JSON so Luminous Tech can reuse it seamlessly
        try {
          const savedProfile = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
          if (finalUid) savedProfile.uid = finalUid;
          if (cleanPhone) savedProfile.phone = cleanPhone;
          if (cleanPassword) savedProfile.password = cleanPassword;
          if (finalSecret) savedProfile.twoFactorSecret = finalSecret;
          if (finalCookies) savedProfile.importCookie = finalCookies;
          savedProfile.composerLogin = { state: 'logged_in', checkedAt: Date.now(), message: 'Created via FB Creator' };
          fs.writeFileSync(profileFile, JSON.stringify(savedProfile, null, 2));
        } catch {}

        // Save locally (data/created-accounts.csv) & sync to Live Google Sheet
        const record = {
          number: cleanNumForSheet,
          uid: finalUid,
          pass: cleanPassword,
          twoFactor: finalSecret,
          cookies: finalCookies,
          profileName: finalName
        };
        const localSaved = saveAccountLocally(record);
        log(`💾 Saved locally to ${path.basename(localSaved.csvPath)} (Number | UID | Pass | 2FA | Cookies)`);

        if (sheetUrl && sheetUrl.trim()) {
          log('📤 Syncing account row to Live Google Sheet...');
          const sheetRes = await pushToLiveSheet(sheetUrl, record);
          if (sheetRes.ok) {
            item.sheetSynced = true;
            log(`✅ Live Google Sheet updated! (UID: ${finalUid}, 2FA: ${finalSecret || 'N/A'})`);
          } else {
            log(`⚠️ Live Sheet sync error: ${sheetRes.message} (data is safely saved in local CSV)`);
          }
        } else {
          log('ℹ️ Live Sheet URL not set — saved to local CSV only.');
        }

        const issueNotes = [];
        if (shouldRun2fa && (!finalSecret || !twofaRes.verified)) issueNotes.push('2FA incomplete');
        if (autoProfilePic && picRes && !picRes.skipped && !picRes.ok) {
          issueNotes.push(`Profile pic: ${picRes.message || 'not uploaded'}`);
        }
        const picSummaryLabel = picRes && !picRes.skipped && picRes.ok ? 'Profile Pic uploaded' : 'Profile Pic skipped';
        saveCreatorReportEntry({
          number: cleanNumForSheet || cleanPhone,
          otp: item.otp,
          femaleName: item.femaleName,
          profileName: finalName,
          uid: finalUid,
          twoFactor: finalSecret,
          status: issueNotes.length ? 'partial' : 'success',
          stage: issueNotes.length ? (shouldRun2fa ? '2FA / Profile Pic' : 'Profile Pic') : (shouldRun2fa ? 'Complete' : 'Complete (No 2FA)'),
          reason: issueNotes.length
            ? `Account created (UID ${finalUid}), note: ${issueNotes.join('; ')}`
            : (shouldRun2fa
                ? `Account created, 2FA verified (${finalSecret}), ${picSummaryLabel} & saved cleanly.`
                : `Account created (UID ${finalUid}), ${picSummaryLabel} (Without 2FA) & saved cleanly.`)
        });
        reportEntrySaved = true;

        if (!issueNotes.length) {
          const doneLabel = shouldRun2fa
            ? (picRes?.skipped ? '2FA & Export (Profile Pic skipped)' : 'Profile pic & 2FA')
            : (picRes?.skipped ? 'Account & Export (No 2FA / No Profile Pic)' : 'Profile pic & Export (No 2FA)');
          log(`🔒 ${doneLabel} finished cleanly — closing browser "${finalName}"...`);
          await closeCreatorBrowser(page, connection, finalName);
          page = null;
          connection = null;
        } else {
          log(`ℹ️ Leaving browser "${finalName}" open for inspection (${issueNotes.join('; ')}).`);
        }
      } else {
        if (loginInfo.lastState === 'checkpoint') {
          await handleFatalFailureAndClose({
            item,
            job,
            cleanPhone,
            finalName,
            uid: loginInfo.uid || '',
            stage: 'Checkpoint',
            reason: 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").',
            page,
            connection,
            log
          });
          page = null;
          connection = null;
          reportEntrySaved = true;
          return;
        }

        const failReasonByState = {
          confirmemail: 'Stuck on confirmemail.php — number/OTP confirmation did not succeed.',
          reg_or_login: item.failReason || 'Stuck on signup/login page — Facebook did not accept account creation.',
          no_cookie: item.failReason || 'No logged-in c_user cookie received (number rejected or checkpoint).'
        };
        const exactReason = failReasonByState[loginInfo.lastState] || item.failReason || 'Account login could not be confirmed.';
        item.failStage = item.failStage || 'Account Confirmation';
        item.failReason = exactReason;
        log(`⚠️ ${exactReason} (Click "${shouldRun2fa ? '🔐 2FA & Sheet' : '⚡ Pic & Sheet'}" after completing manually in Chrome.)`);

        saveCreatorReportEntry({
          number: cleanPhone.replace(/^\+/, ''),
          otp: item.otp,
          femaleName: item.femaleName,
          profileName: finalName,
          uid: loginInfo.uid || '',
          status: 'failed',
          stage: item.failStage,
          reason: exactReason
        });
        reportEntrySaved = true;
        item.state = 'failed';
        item.error = exactReason;
        job.failed++;
        return;
      }
    }

    if (!reportEntrySaved && cleanPhone) {
      saveCreatorReportEntry({
        number: cleanPhone.replace(/^\+/, ''),
        otp: item.otp,
        femaleName: item.femaleName,
        profileName: finalName,
        uid: item.uid || '',
        twoFactor: item.twoFactorSecret || '',
        status: item.failReason ? 'failed' : 'partial',
        stage: item.failStage || 'Browser Open',
        reason: item.failReason || 'Stopped before OTP / 2FA completion.'
      });
    }

    item.state = 'completed';
    job.completed++;
  } catch (err) {
    log(`❌ Error: ${err.message}`);
    const isCancel = job.controller.signal.aborted || /cancelled/i.test(err.message);
    item.state = isCancel ? 'cancelled' : 'failed';
    item.error = err.message;
    if (!isCancel) job.failed++;

    saveCreatorReportEntry({
      number: String(item.phone || '').replace(/^\+/, ''),
      otp: item.otp,
      femaleName: item.femaleName,
      profileName: item.profileName || '',
      uid: item.uid || '',
      twoFactor: item.twoFactorSecret || '',
      status: isCancel ? 'cancelled' : 'failed',
      stage: item.failStage || (/proxy|tunnel/i.test(err.message) ? 'Proxy / Network' : (/signup|first name|last name/i.test(err.message) ? 'Signup Form' : 'Execution')),
      reason: item.failReason || err.message
    });
  } finally {
    try { page?.session?.close?.(); } catch {}
    try { connection?.browser?.session?.close?.(); } catch {}
  }
}

async function executeFbCreatorJob(job) {
  const {
    proxyString = '',
    proxyScheme = 'http'
  } = job.payload;

  try {
    job.state = 'running';

    let parsedProxy = null;
    if (proxyString && proxyString.trim()) {
      parsedProxy = parseProxyInput(proxyString, proxyScheme);
      logJob(job, `Proxy configured: ${parsedProxy.scheme}://${parsedProxy.host}:${parsedProxy.port}${parsedProxy.username ? ' (authenticated)' : ''}`);
    } else {
      logJob(job, 'No proxy specified — launching with direct network.');
    }

    const items = job.items;
    const limit = Math.min(job.parallel, items.length);
    let cursor = 0;

    logJob(job, `Starting ${items.length} account(s) with ${limit} parallel browser(s)...`);

    const worker = async (slotIndex) => {
      while (!job.controller.signal.aborted && cursor < items.length) {
        const current = items[cursor++];
        if (!current) break;
        await runSingleAccountItem(job, current, parsedProxy, { slotIndex, parallelSlots: limit });
      }
    };

    await Promise.all(Array.from({ length: limit }, (_, slotIdx) => worker(slotIdx)));

    if (job.controller.signal.aborted) {
      job.state = 'cancelled';
      logJob(job, 'Batch cancelled by user.');
    } else if (job.failed === job.total && job.total > 0) {
      job.state = 'failed';
      job.error = items[0]?.error || 'All accounts failed.';
      logJob(job, `Batch finished: 0 succeeded, ${job.failed} failed.`);
    } else {
      job.state = 'completed';
      logJob(job, `✅ Batch finished! Completed: ${job.completed}/${job.total}${job.failed ? `, Failed: ${job.failed}` : ''}`);
    }
    job.completedAt = Date.now();
  } catch (err) {
    logJob(job, `❌ Error: ${err.message}`);
    job.error = err.message;
    job.state = 'failed';
    job.completedAt = Date.now();
  }
}

function startFbCreatorJob(payload) {
  if (payload?.proxyString && payload.proxyString.trim()) {
    parseProxyInput(payload.proxyString, payload.proxyScheme || 'http');
  }

  const rawAccounts = Array.isArray(payload?.accounts) && payload.accounts.length
    ? payload.accounts
    : [{ phone: payload?.phone || '', otp: payload?.otp || '' }];

  const items = rawAccounts.map((acc, i) => {
    let rawPhone = String(acc?.phone || '').trim();
    let rawOtp = String(acc?.otp || '').trim();
    if (!rawOtp && /[|\t,:;/]/.test(rawPhone)) {
      const parts = rawPhone.split(/[|\t,:;/]+/).map(s => s.trim()).filter(Boolean);
      rawPhone = parts[0] || '';
      rawOtp = (parts[1] || '').split(/\s+/)[0] || '';
    }
    return {
      index: i + 1,
      phone: rawPhone,
      otp: rawOtp,
      profileName: null,
      uid: null,
      twoFactorSecret: null,
      sheetSynced: false,
      femaleName: null,
      birthday: null,
      userAgent: null,
      state: 'queued',
      error: null
    };
  });

  const parallel = Math.min(10, Math.max(1, Math.floor(Number(payload?.parallel) || 1)));
  const jobId = 'fc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  const job = {
    id: jobId,
    state: 'queued',
    payload,
    items,
    total: items.length,
    completed: 0,
    failed: 0,
    parallel,
    logs: [],
    profileName: null,
    userAgent: null,
    femaleName: null,
    birthday: null,
    gender: 'Female',
    phone: items[0]?.phone || '',
    otp: items[0]?.otp || '',
    error: null,
    startedAt: Date.now(),
    completedAt: null,
    controller: new AbortController()
  };

  fbCreatorJobs.set(jobId, job);
  executeFbCreatorJob(job).catch(err => {
    job.state = 'failed';
    job.error = err.message;
    logJob(job, `Fatal error: ${err.message}`);
  });

  return jobId;
}

function getFbCreatorJob(jobId) {
  const job = fbCreatorJobs.get(jobId);
  if (!job) return null;
  const { controller, ...safe } = job;
  return safe;
}

function cancelFbCreatorJob(jobId) {
  const job = fbCreatorJobs.get(jobId);
  if (!job) return false;
  job.controller.abort();
  job.state = 'cancelled';
  if (job.profileName) {
    stopProfile(job.profileName).catch(() => {});
  }
  for (const item of job.items || []) {
    if (item.profileName) stopProfile(item.profileName).catch(() => {});
    if (item.state === 'queued' || item.state === 'running') item.state = 'cancelled';
  }
  return true;
}

function cancelAllFbCreatorJobs() {
  let cancelled = 0;
  for (const [id, job] of fbCreatorJobs.entries()) {
    if (job.state === 'queued' || job.state === 'running') {
      cancelFbCreatorJob(id);
      logJob(job, 'Stopped via Stop All.');
      cancelled++;
    }
  }
  return cancelled;
}

function setFbCreatorOtp(jobId, otp) {
  const job = fbCreatorJobs.get(jobId);
  if (!job) return false;
  job.otp = String(otp || '').trim();
  logJob(job, `Received OTP code from user: "${job.otp}"`);
  return true;
}

/**
 * Optionally picks a random photo from user folder (or AI fallback) and uploads it as FB profile picture.
 */
async function maybeUploadProfilePicture(page, { uid = '', autoProfilePic, profilePicFolder, aiPicFallback = true, log = () => {}, signal = null } = {}) {
  const hasFolder = !!(profilePicFolder && String(profilePicFolder).trim());
  if (!autoProfilePic && !hasFolder) return { ok: false, skipped: true };
  if (autoProfilePic === false) return { ok: false, skipped: true };
  if (!hasFolder && !aiPicFallback) return { ok: false, skipped: true };

  let picked = null;
  try {
    await page.waitForTimeout(250);
    picked = await pickAndPrepareProfilePic({
      picFolder: profilePicFolder,
      aiFallback: aiPicFallback !== false,
      log
    });
    if (!picked || !picked.filePath) {
      return { ok: false, skipped: true, message: 'No profile image available' };
    }
    const res = await uploadFacebookProfilePicture(page, picked.filePath, { uid, log, signal });
    if (!res?.ok && picked.source === 'local') {
      restoreUnusedLocalPic(picked);
    }
    return res;
  } catch (err) {
    if (picked?.source === 'local') restoreUnusedLocalPic(picked);
    log(`⚠️ Profile picture upload skipped: ${err.message}`);
    return { ok: false, message: err.message };
  } finally {
    if (picked?.isTemp && picked.filePath) {
      try { fs.unlinkSync(picked.filePath); } catch {}
    }
  }
}

/**
 * Runs 2FA setup + Cookie/UID export + Live Google Sheet sync on an existing/open profile.
 */
async function run2faAndExportForProfile(profileName, { sheetUrl = '', password = '', phone = '', auto2fa = true, autoProfilePic = false, profilePicFolder = '', aiPicFallback = true } = {}) {
  const profile = loadProfile(profileName);
  const effectivePass = String(password || profile.password || '');
  const effectivePhone = String(phone || profile.phone || '').replace(/^\+/, '');
  const profilesDir = path.join(storageRoot, 'profiles');
  const profileFile = path.join(profilesDir, profileName + '.json');

  let session = getSession(profileName);
  if (!session || session.state !== 'running') {
    await startProfile(profileName, { startMaximized: true });
    session = getSession(profileName);
  }
  if (!session || !session.cdpPort) {
    throw new Error('Could not connect to browser CDP for profile ' + profileName);
  }

  let connection;
  let page;
  const logs = [];
  const log = (m) => {
    logs.push(m);
    console.log(`[2FA:${profileName}] ${m}`);
  };

  try {
    connection = await connectOverCDP(session.cdpPort);
    page = connection.page || await connection.context.newPage();
    await page.forceActive().catch(() => {});

    let twofaRes = null;
    if (auto2fa === false) {
      log('⚡ Without-2FA Mode active: skipping 2FA setup — moving to Profile Pic & Sheet sync...');
      const cur = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '', cookies: '' }));
      twofaRes = {
        ok: true,
        verified: true,
        twoFactorSecret: profile.twoFactorSecret || '',
        uid: cur.uid || profile.uid || '',
        cookies: cur.cookies || profile.importCookie || ''
      };
    } else if (profile.twoFactorSecret) {
      log(`🔑 2FA already active on profile (${profile.twoFactorSecret}) — skipping duplicate setup.`);
      const cur = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '', cookies: '' }));
      twofaRes = {
        ok: true,
        verified: true,
        twoFactorSecret: profile.twoFactorSecret,
        uid: cur.uid || profile.uid || '',
        cookies: cur.cookies || profile.importCookie || ''
      };
    } else {
      twofaRes = await enableTwoFactorAndExport(page, { password: effectivePass, log });
    }
    if (!twofaRes.uid || !twofaRes.cookies) {
      throw new Error('Profile is not logged in to Facebook yet (missing c_user cookie).');
    }

    const picRes = await maybeUploadProfilePicture(page, {
      uid: twofaRes.uid,
      autoProfilePic,
      profilePicFolder,
      aiPicFallback,
      log
    });

    const fresh = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '', cookies: '' }));
    const finalUid = fresh.uid || twofaRes.uid;
    const finalCookies = fresh.cookies || twofaRes.cookies;

    profile.uid = finalUid;
    if (effectivePhone) profile.phone = effectivePhone;
    if (effectivePass) profile.password = effectivePass;
    if (twofaRes.twoFactorSecret) profile.twoFactorSecret = twofaRes.twoFactorSecret;
    profile.importCookie = finalCookies;
    profile.composerLogin = { state: 'logged_in', checkedAt: Date.now(), message: '2FA enabled via Accounts Center' };
    fs.writeFileSync(profileFile, JSON.stringify(profile, null, 2));

    const record = {
      number: effectivePhone,
      uid: finalUid,
      pass: effectivePass,
      twoFactor: twofaRes.twoFactorSecret || '',
      cookies: finalCookies,
      profileName
    };

    saveAccountLocally(record);

    let sheetResult = null;
    if (sheetUrl && sheetUrl.trim()) {
      sheetResult = await pushToLiveSheet(sheetUrl, record);
    }

    if (twofaRes.verified && (!autoProfilePic || !picRes || picRes.skipped || picRes.ok)) {
      log(`🔒 All steps completed — closing browser "${profileName}"...`);
      try { page?.session?.close?.(); } catch {}
      try { connection?.browser?.session?.close?.(); } catch {}
      page = null;
      connection = null;
      await new Promise(r => setTimeout(r, 500));
      await stopProfile(profileName).catch(() => {});
    }

    return {
      ok: true,
      profileName,
      uid: record.uid,
      twoFactor: record.twoFactor,
      hasCookies: !!record.cookies,
      sheetResult,
      logs
    };
  } finally {
    try { page?.session?.close?.(); } catch {}
    try { connection?.browser?.session?.close?.(); } catch {}
  }
}

module.exports = {
  parseProxyInput,
  generateRandomFemaleName,
  generateRandomBirthday,
  startFbCreatorJob,
  getFbCreatorJob,
  cancelFbCreatorJob,
  cancelAllFbCreatorJobs,
  setFbCreatorOtp,
  run2faAndExportForProfile
};
