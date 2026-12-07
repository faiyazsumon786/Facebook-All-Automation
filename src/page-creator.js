const fs = require('fs');
const path = require('path');
const { startProfile, stopProfile, getSession } = require('./manager');
const { connectOverCDP } = require('./cdp');
const { loadProfile } = require('./index');
const { ensureFacebookLogin } = require('./auto-login');
const { isCheckpointState } = require('./twofa-setup');
const { scanAccountStatus } = require('./account-status');
const { storageRoot } = require('./storage');

// Store background batch jobs
const pageCreationJobs = new Map();

function newJob(jobId, payload) {
  return {
    id: jobId,
    state: 'queued', // queued | running | completed | cancelled | failed
    payload,
    logs: [],
    createdPages: [],
    failedPages: [],
    total: 0,
    current: 0,
    startedAt: Date.now(),
    completedAt: null,
    controller: new AbortController()
  };
}

function logJob(job, msg) {
  const timestamp = new Date().toISOString().slice(11, 19);
  const entry = `[${timestamp}] ${msg}`;
  job.logs.push(entry);
  if (job.logs.length > 200) job.logs.shift();
  console.log(`[PageCreator:${job.id}] ${msg}`);
}

const PAGE_NAME_ADJECTIVES = [
  'Daily', 'Pure', 'Bright', 'Urban', 'Cozy', 'Fresh', 'Sweet', 'Golden',
  'Sunny', 'Modern', 'Soft', 'Happy', 'Vivid', 'Clear', 'True', 'Calm'
];
const PAGE_NAME_FIRST = [
  'Emma', 'Olivia', 'Sofia', 'Chloe', 'Mia', 'Bella', 'Luna', 'Aria',
  'Hannah', 'Nora', 'Maya', 'Claire', 'Zoe', 'Stella', 'Grace', 'Ella'
];
const PAGE_NAME_NOUNS = [
  'Vibes', 'Studio', 'Corner', 'Moments', 'Diary', 'Journal', 'Reels', 'Living',
  'Creations', 'Stories', 'Notes', 'Edit', 'Spark', 'Frame', 'Bloom', 'Space'
];

function generateRandomPageName(hintFirstName = '') {
  const cleanHint = String(hintFirstName || '').replace(/[^a-zA-Z]/g, '').trim();
  const useHint = cleanHint && cleanHint.length >= 3 && cleanHint.length <= 12 && Math.random() < 0.45;
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const first = useHint ? cleanHint : pick(Math.random() < 0.5 ? PAGE_NAME_FIRST : PAGE_NAME_ADJECTIVES);
  const middle = Math.random() < 0.4 ? pick(PAGE_NAME_ADJECTIVES.concat(['Daily', 'Digital', 'Creative'])) + ' ' : '';
  let last = pick(PAGE_NAME_NOUNS);
  if (last.toLowerCase() === middle.trim().toLowerCase()) last = pick(PAGE_NAME_NOUNS);
  return `${first} ${middle}${last}`.replace(/\s+/g, ' ').trim();
}

/**
 * Resolves random spintax like {Digital|Tech|Media} {Zone|World|Daily}
 */
function resolveSpintax(str) {
  if (!str || typeof str !== 'string') return '';
  return str.replace(/\{([^{}]+)\}/g, (match, choices) => {
    const arr = choices.split('|');
    return arr[Math.floor(Math.random() * arr.length)].trim();
  }).trim();
}

/**
 * Ensures the browser is switched to the primary personal profile actor
 */
async function ensurePersonalProfile(page, onLog = () => {}) {
  try {
    const isPageActor = await page.evaluate(`(() => {
      let actorId = null;
      let userId = null;
      for (const s of document.querySelectorAll('script')) {
        const text = s.textContent || '';
        const m1 = text.match(/"actorID":"(\\d+)"/);
        if (m1 && !actorId) actorId = m1[1];
        const m2 = text.match(/"USER_ID":"(\\d+)"/);
        if (m2 && !userId) userId = m2[1];
      }
      const bodyText = document.body.innerText || '';
      const hasSwitchPrompt = bodyText.includes('Switch to your profile') || bodyText.includes('Switch to your personal') || bodyText.includes('Switch profiles') || bodyText.includes('acting as a Page');
      const directSwitchBtn = !!document.querySelector('[aria-label*="Switch to"], [aria-label*="Switch into"], button[aria-label*="Switch"]');

      return {
        isDelegated: !!(actorId && userId && actorId !== userId),
        actorId,
        userId,
        hasSwitchPrompt,
        directSwitchBtn
      };
    })()`);

    if (!isPageActor.isDelegated && !isPageActor.hasSwitchPrompt && !isPageActor.directSwitchBtn) {
      return true; // Already personal profile or cannot detect delegation
    }

    onLog(`Active persona is a Page (${isPageActor.actorId || 'Delegated'}). Switching to primary personal profile...`);

    // 1. First check if a direct switch button is already visible on the current page
    const directSwitched = await page.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('div[role="button"], button'));
      const switchBtn = btns.find(b => {
        const aria = (b.getAttribute('aria-label') || '').toLowerCase();
        const text = (b.innerText || '').toLowerCase();
        return aria.includes('switch to') || aria.includes('switch into') || text.startsWith('switch to') || text.startsWith('switch into');
      });
      if (switchBtn) {
        switchBtn.click();
        return switchBtn.getAttribute('aria-label') || switchBtn.innerText || 'direct switch';
      }
      return null;
    })()`);

    if (directSwitched) {
      onLog(`Clicked direct switch button: "${directSwitched}". Waiting for persona reload...`);
      await page.waitForTimeout(6000);
      return true;
    }

    // 2. Open Account / Profile menu in top-right
    onLog('Opening account switcher menu...');
    await page.evaluate(`(() => {
      const btn = document.querySelector('div[role="button"][aria-label*="Account, your profile"], div[role="button"][aria-label*="Your profile"], div[role="button"][aria-label*="Account"], div[role="button"][aria-label*="Profile"]');
      if (btn) {
        btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        btn.click();
      }
    })()`);

    await page.waitForTimeout(3000);

    // 3. Look for "Switch to <PersonalName>" button or circular switch icon
    const switched = await page.evaluate(`(() => {
      // Direct aria-label
      const els = Array.from(document.querySelectorAll('[aria-label*="Switch to"], [aria-label*="Switch into"], [aria-label*="Switch"]'));
      if (els.length) {
        els[0].click();
        return els[0].getAttribute('aria-label') || 'aria switch';
      }

      // Circular arrow switch icon inside account menu
      const switchIcons = Array.from(document.querySelectorAll('div[role="button"]')).filter(b => {
        const text = (b.innerText || '').toLowerCase();
        const hasSvg = !!b.querySelector('svg');
        return hasSvg && (text.includes('switch') || !text);
      });
      if (switchIcons.length) {
        switchIcons[0].click();
        return 'icon switch';
      }

      // "See all profiles" -> then click first profile
      const seeAll = Array.from(document.querySelectorAll('span, div')).find(el => (el.textContent || '').trim().toLowerCase() === 'see all profiles');
      if (seeAll) {
        seeAll.closest('div[role="button"]')?.click() || seeAll.click();
        return 'see all profiles';
      }

      return null;
    })()`);

    if (switched) {
      onLog(`Switched persona via account menu (${switched}). Waiting for reload...`);
      await page.waitForTimeout(6000);

      // If clicked "see all profiles", wait and click the main personal profile
      if (switched === 'see all profiles') {
        await page.waitForTimeout(2000);
        await page.evaluate(`(() => {
          const profileItem = document.querySelector('div[role="dialog"] div[role="button"], div[role="menu"] div[role="button"]');
          if (profileItem) profileItem.click();
        })()`);
        await page.waitForTimeout(6000);
      }
      return true;
    } else {
      onLog('Personal profile switch button not found in menu. Proceeding with current persona...');
      return false;
    }
  } catch (err) {
    onLog(`Note while checking personal profile actor: ${err.message}`);
    return false;
  }
}

async function disableBeforeUnloadOnPage(page) {
  if (!page) return;
  try {
    await page.session?.send?.('Page.enable').catch(() => {});
    await page.session?.send?.('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
  } catch {}
  try {
    await page.evaluate(`(() => {
      try { window.onbeforeunload = null; } catch {}
      if (!window.__fc_no_beforeunload) {
        window.__fc_no_beforeunload = true;
        window.addEventListener('beforeunload', function(e) {
          e.stopImmediatePropagation();
          try { delete e.returnValue; } catch {}
        }, true);
      }
    })()`).catch(() => {});
  } catch {}
}

/**
 * Creates a single Facebook Page on an already-open & logged-in CDP page
 */
async function createFacebookPageOnPage(page, { profileName = '', pageName = '', category = 'Digital creator', bio = '', onLog = () => {}, signal, skipStatusScan = false } = {}) {
  signal?.throwIfAborted?.();
  await page.forceActive?.().catch(() => {});

  // Auto-accept any Chrome "Leave site?" (beforeunload) confirmation dialogs so browsers never hang
  let unsubDialog = null;
  if (page?.session?.on) {
    await page.session.send('Page.enable').catch(() => {});
    unsubDialog = page.session.on('Page.javascriptDialogOpening', (params) => {
      if (params?.type === 'beforeunload' || /leave site|changes you made/i.test(String(params?.message || ''))) {
        page.session.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      }
    });
  }
  await disableBeforeUnloadOnPage(page);

  try {
    return await createFacebookPageOnPageInner(page, { profileName, pageName, category, bio, onLog, signal, skipStatusScan });
  } finally {
    await disableBeforeUnloadOnPage(page);
    try { unsubDialog?.(); } catch {}
  }
}

async function createFacebookPageOnPageInner(page, { profileName = '', pageName = '', category = 'Digital creator', bio = '', onLog = () => {}, signal, skipStatusScan = false } = {}) {

  // Switch to personal profile if currently acting as a Page
  await ensurePersonalProfile(page, onLog);

  onLog('Navigating to Facebook Page Creation page...');
  await disableBeforeUnloadOnPage(page);
  await page.goto('https://www.facebook.com/pages/create/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await disableBeforeUnloadOnPage(page);
  await page.waitForTimeout(3500);

  // If Facebook shows a prompt asking to switch to personal profile on the Page Creation screen
  const promptSwitch = await page.evaluate(`(() => {
    const text = document.body.innerText || '';
    if (text.includes('Switch to your profile') || text.includes('Switch to your personal account') || text.includes('Switch profiles') || text.includes('acting as a Page')) {
      const btns = Array.from(document.querySelectorAll('div[role="button"], button'));
      const switchBtn = btns.find(b => {
        const t = (b.innerText || b.getAttribute('aria-label') || '').toLowerCase();
        return t.includes('switch') || t.includes('continue as');
      });
      if (switchBtn) {
        switchBtn.click();
        return true;
      }
    }
    return false;
  })()`);

  if (promptSwitch) {
    onLog('Detected "Switch to personal profile" prompt on Page Creation page. Switched! Waiting for reload...');
    await page.waitForTimeout(4500);
    await page.goto('https://www.facebook.com/pages/create/', { waitUntil: 'domcontentloaded', timeout: 35000 }).catch(() => {});
    await page.waitForTimeout(3500);
  }

  // Wait briefly for React form & check availability / checkpoint
  let pageCheck = { ok: false, error: null, checkpoint: false };
  for (let checkTry = 0; checkTry < 5; checkTry++) {
    pageCheck = await page.evaluate(`(() => {
      const text = document.body.innerText || '';
      const lower = text.toLowerCase();
      const url = location.href;
      if (/\\/checkpoint(\\/|\\?|$)|\\/login(\\/|\\?|\\.php|$)/i.test(url) ||
          lower.includes("confirm you're human") ||
          lower.includes('we suspended your account') ||
          lower.includes('your account has been suspended') ||
          lower.includes('your account has been disabled') ||
          lower.includes('your account has been locked') ||
          lower.includes('account has been locked') ||
          lower.includes("help us confirm it's you") ||
          lower.includes('confirm your identity')) {
        return { ok: false, checkpoint: true, error: 'Account hit Facebook Checkpoint on Page creation screen.' };
      }
      if (text.includes("This content isn't available right now") || text.includes('Content Not Found')) {
        return { ok: false, error: "This content isn't available right now" };
      }
      if (text.includes('You have created too many Pages in a short time')) {
        return { ok: false, error: 'Meta rate-limit: You have created too many Pages in a short time. Please try again later.' };
      }
      const hasNameInput =
        Array.from(document.querySelectorAll('label')).some(l => (l.innerText || '').toLowerCase().includes('page name')) ||
        !!document.querySelector('input[aria-label*="Page name" i], input[name="page_name"]');
      return { ok: hasNameInput, error: hasNameInput ? null : 'Page creation form inputs not found' };
    })()`).catch(() => ({ ok: false, error: 'Page check failed' }));
    if (pageCheck.checkpoint) {
      return { success: false, checkpoint: true, error: pageCheck.error, profileName };
    }
    if (pageCheck.ok || (pageCheck.error && pageCheck.error.includes('Meta rate-limit'))) break;
    await page.waitForTimeout(1000);
  }

  if (!pageCheck.ok) {
    if (pageCheck.error && pageCheck.error.includes('Meta rate-limit')) {
      throw new Error(pageCheck.error);
    }
    if (pageCheck.error && pageCheck.error.includes("This content isn't available")) {
      onLog('Retrying personal profile switch...');
      await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 35000 }).catch(() => {});
      await page.waitForTimeout(2500);
      await ensurePersonalProfile(page, onLog);
      await page.goto('https://www.facebook.com/pages/create/', { waitUntil: 'domcontentloaded', timeout: 35000 }).catch(() => {});
      await page.waitForTimeout(3500);
    }
  }

  const resolvedName = resolveSpintax(pageName) || generateRandomPageName();
  const resolvedCategory = resolveSpintax(category) || 'Digital creator';
  const resolvedBio = resolveSpintax(bio);

  onLog(`Filling Page Name: "${resolvedName}"...`);
  const nameFilled = await page.evaluate(`((name) => {
    const labels = Array.from(document.querySelectorAll('label'));
    const nameLabel = labels.find(l => (l.innerText || '').toLowerCase().includes('page name'));
    const nameInput = (nameLabel ? nameLabel.querySelector('input') : null) ||
      document.querySelector('input[aria-label*="Page name" i], input[name="page_name"]');
    if (!nameInput) return false;

    nameInput.focus();
    nameInput.select?.();
    document.execCommand('selectAll', false, null);
    document.execCommand('insertText', false, name);
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    nameInput.dispatchEvent(new Event('change', { bubbles: true }));
    nameInput.dispatchEvent(new Event('blur', { bubbles: true }));
    nameInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    return true;
  })(${JSON.stringify(resolvedName)})`);

  if (!nameFilled) throw new Error('Could not find or fill Page Name input.');
  await page.waitForTimeout(1500);

  onLog(`Selecting Category: "${resolvedCategory}"...`);

  // 1. Focus Category input
  const catFocused = await page.evaluate(`(() => {
    const labels = Array.from(document.querySelectorAll('label'));
    const catLabel = labels.find(l => (l.innerText || '').toLowerCase().includes('category'));
    const catInput = (catLabel ? catLabel.querySelector('input') : null) ||
      document.querySelector('input[aria-label*="Category" i], input[aria-autocomplete="list"], input[role="combobox"]');
    if (!catInput) return false;
    catInput.focus();
    catInput.click();
    return true;
  })()`);

  if (!catFocused) {
    throw new Error('Could not find Category input field on Facebook form.');
  }

  await page.waitForTimeout(450);

  // 2. Type category using real CDP keyboard keystrokes, then verify no chars were dropped under parallel load
  await page.forceActive?.().catch(() => {});
  await disableBeforeUnloadOnPage(page);
  onLog(`Typing "${resolvedCategory}" into Category combobox...`);
  if (typeof page.keyboardType === 'function') {
    await page.keyboardType(resolvedCategory, 35);
  }
  const fixedCatVal = await page.evaluate(`((cat) => {
    const labels = Array.from(document.querySelectorAll('label'));
    const catLabel = labels.find(l => (l.innerText || '').toLowerCase().includes('category'));
    const catInput = (catLabel ? catLabel.querySelector('input') : null) ||
      document.querySelector('input[aria-label*="Category" i], input[aria-autocomplete="list"], input[role="combobox"]');
    if (catInput && (catInput.value || '').trim().toLowerCase() !== cat.toLowerCase()) {
      catInput.focus();
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, cat);
      catInput.dispatchEvent(new Event('input', { bubbles: true }));
      catInput.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    return false;
  })(${JSON.stringify(resolvedCategory)})`).catch(() => false);
  if (fixedCatVal) await page.waitForTimeout(600);

  onLog('Waiting for Facebook category autocomplete dropdown...');
  await page.waitForTimeout(1800);

  // 3. Click suggestion from listbox with mouse (scroll into view first for narrow parallel windows)
  const suggestionCoords = await page.evaluate(`((cat) => {
    const options = Array.from(document.querySelectorAll('[role="option"], li[role="option"], [data-visualcompletion*="snippet"]'));
    let match = options.find(o => (o.innerText || '').toLowerCase().includes(cat.toLowerCase()));
    if (!match && options.length > 0) match = options[0];

    if (match) {
      match.scrollIntoView({ block: 'center', inline: 'nearest' });
      const rect = match.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, text: match.innerText };
      }
    }

    const listbox = document.querySelector('[role="listbox"], ul[role="listbox"]');
    if (listbox) {
      const firstChild = listbox.firstElementChild;
      if (firstChild) {
        firstChild.scrollIntoView({ block: 'center', inline: 'nearest' });
        const rect = firstChild.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, text: firstChild.innerText || 'first option' };
        }
      }
    }

    return null;
  })(${JSON.stringify(resolvedCategory)})`);

  let clickedSuggestion = false;
  if (suggestionCoords && typeof page.mouseClick === 'function') {
    onLog(`Clicking category suggestion "${suggestionCoords.text}" with mouse at (${Math.round(suggestionCoords.x)}, ${Math.round(suggestionCoords.y)})...`);
    await page.mouseClick(suggestionCoords.x, suggestionCoords.y);
    clickedSuggestion = true;
    await page.waitForTimeout(900);
  }

  // Verify category pill appeared; if not, press ArrowDown + Enter once
  const pillEarly = await page.evaluate(`(() => {
    return Array.from(document.querySelectorAll('[aria-label*="Remove"], [role="button"]')).some(el => {
      const l = (el.getAttribute('aria-label') || el.innerText || '').toLowerCase();
      return l.includes('remove') || l.includes('digital creator');
    });
  })()`).catch(() => false);

  if (!pillEarly || !clickedSuggestion) {
    onLog('Confirming category selection via keyboard...');
    if (typeof page.keyboardPress === 'function') {
      await page.keyboardPress('ArrowDown');
      await page.waitForTimeout(250);
      await page.keyboardPress('Enter');
      await page.waitForTimeout(800);
    }
    await page.evaluate(`(() => {
      const labels = Array.from(document.querySelectorAll('label'));
      const catLabel = labels.find(l => (l.innerText || '').toLowerCase().includes('category'));
      const catInput = catLabel ? catLabel.querySelector('input') : document.querySelector('input[aria-autocomplete="list"], input[role="combobox"]');
      if (catInput) {
        catInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        catInput.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        catInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        catInput.dispatchEvent(new Event('blur', { bubbles: true }));
      }
    })()`);
  }

  await page.waitForTimeout(1500);

  // Verify category pill presence
  const categoryVerified = await page.evaluate(`(() => {
    const pills = Array.from(document.querySelectorAll('[aria-label*="Remove"], [role="button"]')).filter(el => {
      const l = (el.getAttribute('aria-label') || el.innerText || '').toLowerCase();
      return l.includes('remove') || l.includes('digital creator');
    });
    return pills.length > 0;
  })()`);

  onLog(`Category tag verified in DOM: ${categoryVerified ? 'YES' : 'Pending button check'}`);

  // Fill Bio if provided
  if (resolvedBio) {
    onLog(`Filling Bio: "${resolvedBio}"...`);
    await page.evaluate(`((bio) => {
      const labels = Array.from(document.querySelectorAll('label'));
      const bioLabel = labels.find(l => (l.innerText || '').includes('Bio'));
      const bioInput = bioLabel ? bioLabel.querySelector('textarea') : null;
      if (bioInput) {
        bioInput.focus();
        document.execCommand('selectAll', false, null);
        document.execCommand('insertText', false, bio);
        bioInput.dispatchEvent(new Event('input', { bubbles: true }));
        bioInput.dispatchEvent(new Event('change', { bubbles: true }));
        bioInput.dispatchEvent(new Event('blur', { bubbles: true }));
      }
    })(${JSON.stringify(resolvedBio)})`);
    await page.waitForTimeout(800);
  }

  // Check visible Create Page button state (prefer enabled visible button over hidden duplicates)
  onLog('Checking "Create Page" button readiness...');
  let buttonReady = false;
  let createBtnCoords = null;
  for (let attempt = 0; attempt < 12; attempt++) {
    const btnState = await page.evaluate(`(() => {
      const nodes = Array.from(document.querySelectorAll('div[role="button"], button, input[type="submit"]'));
      const candidates = [];
      for (const el of nodes) {
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;
        const r = el.getBoundingClientRect();
        if (r.width < 40 || r.height < 20) continue;
        const aria = (el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        const txt = (el.innerText || el.value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        const isMatch = aria === 'create page' || txt === 'create page' || aria.includes('create page') || txt === 'create a page';
        if (!isMatch) continue;
        const isDisabled = el.getAttribute('aria-disabled') === 'true' || !!el.disabled || !!el.closest('[aria-disabled="true"]');
        candidates.push({ el, isDisabled, exact: aria === 'create page' || txt === 'create page' });
      }
      if (!candidates.length) return { exists: false, disabled: true };
      candidates.sort((a, b) => (Number(a.isDisabled) - Number(b.isDisabled)) || (Number(b.exact) - Number(a.exact)));
      const best = candidates[0];
      best.el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const rect = best.el.getBoundingClientRect();
      return {
        exists: true,
        disabled: best.isDisabled,
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2
      };
    })()`).catch(() => ({ exists: false, disabled: true }));

    if (btnState.exists && !btnState.disabled) {
      buttonReady = true;
      createBtnCoords = btnState.x > 0 ? { x: btnState.x, y: btnState.y } : null;
      break;
    }

    // Halfway nudge: close any open dropdown & scroll form into view in case narrow parallel viewport hid/paused button state
    if (attempt === 2 || attempt === 5) {
      await page.evaluate(`(() => {
        document.activeElement?.blur?.();
        document.querySelector('h1, h2, [role="heading"]')?.click?.();
        window.scrollTo(0, document.body.scrollHeight);
      })()`).catch(() => {});
    }
    await page.waitForTimeout(1200);
  }

  if (!buttonReady) {
    const validationText = await page.evaluate(`(() => {
      return Array.from(document.querySelectorAll('[role="alert"], [aria-invalid], [id*="error"]')).map(el => el.innerText).filter(Boolean).join('; ');
    })()`);
    throw new Error(`Create Page button not ready. Validation notice: ${validationText || 'Please check Page Name and Category.'}`);
  }

  onLog('Clicking "Create Page" button...');
  if (createBtnCoords && typeof page.mouseClick === 'function') {
    await page.mouseClick(createBtnCoords.x, createBtnCoords.y);
  } else {
    await page.evaluate(`(() => {
      const nodes = Array.from(document.querySelectorAll('div[role="button"], button, input[type="submit"]'));
      const candidates = nodes.filter(el => {
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        if (r.width < 40 || r.height < 20) return false;
        const aria = (el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        const txt = (el.innerText || el.value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        return (aria === 'create page' || txt === 'create page' || aria.includes('create page')) &&
          el.getAttribute('aria-disabled') !== 'true' && !el.disabled;
      });
      const btn = candidates[0];
      if (btn) {
        btn.scrollIntoView({ block: 'center', inline: 'nearest' });
        btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        btn.click();
      }
    })()`);
  }

  // Check Create Page button & rate-limit toasts dynamically (1s per poll up to ~20s)
  onLog('Waiting for Facebook to process Page creation...');
  let creationSuccess = false;
  let pageId = null;

  for (let w = 0; w < 10; w++) {
    signal?.throwIfAborted?.();
    await page.waitForTimeout(2000);

    const postClickStatus = await page.evaluate(`(() => {
      const text = document.body.innerText || '';
      const lower = text.toLowerCase();
      const url = location.href;

      if (/\\/checkpoint(\\/|\\?|$)|\\/login(\\/|\\?|\\.php|$)/i.test(url) ||
          lower.includes("confirm you're human") ||
          lower.includes('we suspended your account') ||
          lower.includes('your account has been suspended') ||
          lower.includes('your account has been disabled') ||
          lower.includes('your account has been locked') ||
          lower.includes('account has been locked') ||
          lower.includes("help us confirm it's you") ||
          lower.includes('confirm your identity')) {
        return { checkpoint: true, url };
      }

      if (lower.includes('cannot create page') ||
          lower.includes('too many attempts to create a page') ||
          lower.includes('you have made too many attempts') ||
          lower.includes('you have created too many pages') ||
          lower.includes('an error occurred while creating your page') ||
          lower.includes('cannot be created') ||
          lower.includes('action blocked') ||
          lower.includes('temporarily blocked')) {
        const toastNode = Array.from(document.querySelectorAll('[role="alert"], [role="status"], div, span')).find(n => {
          if (!n.offsetWidth || !n.offsetHeight) return false;
          const nt = (n.innerText || '').trim();
          return nt.length >= 16 && nt.length <= 220 && /cannot create page|too many attempts|too many pages|error occurred|action blocked/i.test(nt);
        });
        return { error: toastNode ? toastNode.innerText.replace(/\\s+/g, ' ').trim() : 'Meta rate-limit: Too many attempts to create a Page recently.' };
      }

      const createdBanner =
        lower.includes('page was created') ||
        lower.includes('page created') ||
        lower.includes('set up your page') ||
        lower.includes('welcome to your new page');
      const urlChanged = !/\\/checkpoint|\\/login/i.test(url) &&
        (url.includes('/setup/') || url.includes('asset_id') || (!url.includes('/pages/create') && !url.includes('/pages/?')));

      return { success: createdBanner || urlChanged, url, textSnippet: text.slice(0, 300) };
    })()`).catch(() => ({}));

    if (postClickStatus.checkpoint) {
      onLog(`⛔ Checkpoint detected while creating Page (${postClickStatus.url || 'checkpoint'})!`);
      return { success: false, checkpoint: true, error: 'Account hit Facebook Checkpoint during Page creation.', profileName };
    }

    if (postClickStatus.error) {
      throw new Error(postClickStatus.error);
    }

    if (postClickStatus.success) {
      creationSuccess = true;
      const mUrl = /[?&]asset_id=(\d+)|facebook\.com\/(?:profile\.php\?id=)?(\d{8,})/i.exec(postClickStatus.url || '');
      if (mUrl) pageId = mUrl[1] || mUrl[2] || null;
      onLog(`Page creation confirmed! (${postClickStatus.url})`);
      break;
    }
  }

  if (!creationSuccess) {
    onLog('Proceeding to check if Page was created in the background...');
  }

  if (!skipStatusScan && !pageId) {
    onLog('Scanning Facebook pages for profile to update database...');
    try {
      const scanResult = await scanAccountStatus(page, null, 25000);
      if (scanResult && Array.isArray(scanResult.pages)) {
        const match = scanResult.pages.find(p => p.name.toLowerCase() === resolvedName.toLowerCase());
        if (match) {
          pageId = match.pageId;
          onLog(`Discovered new Page in profile: "${match.name}" (ID: ${match.pageId})`);
        }
      }
    } catch (err) {
      onLog(`Note during scan: ${err.message}`);
    }
  }

  // Final checkpoint verification & creation check before reporting Page success
  try {
    const finalState = await page.evaluate(() => ({
      url: location.href,
      lower: (document.body?.innerText || '').toLowerCase()
    }), 4000).catch(() => ({ url: '', lower: '' }));
    if (isCheckpointState(finalState.url, finalState.lower)) {
      return { success: false, checkpoint: true, error: 'Account hit Facebook Checkpoint right after Page creation.', profileName };
    }
    if (!creationSuccess && !pageId) {
      throw new Error('Page creation did not confirm on /pages/create/ (still on form or blocked).');
    }
  } catch (chkErr) {
    if (chkErr && /Page creation did not confirm/i.test(chkErr.message)) {
      throw chkErr;
    }
  }

  return {
    success: true,
    pageName: resolvedName,
    category: resolvedCategory,
    pageId: pageId || 'created',
    profileName
  };
}

/**
 * Creates a single Facebook Page for a given profile (launches browser & logs in)
 */
async function createFacebookPage(profileName, { pageName, category = 'Digital creator', bio = '', onLog = () => {}, signal } = {}) {
  const profile = loadProfile(profileName);
  if (!profile) throw new Error(`Profile ${profileName} not found.`);

  onLog(`Starting profile ${profileName}...`);
  await startProfile(profileName, { startMaximized: true });

  const session = getSession(profileName);
  if (!session || !session.cdpPort) {
    throw new Error(`Profile ${profileName} running but no CDP port detected.`);
  }

  const connection = await connectOverCDP(session.cdpPort);
  const page = connection.page || (await connection.context.newPage());

  onLog('Navigating to Facebook to check login session...');
  await page.goto('https://www.facebook.com/', { timeout: 45000 }).catch(() => {});
  await page.waitForTimeout(4000);

  const loginState = await ensureFacebookLogin(page, profile, { onLog });
  if (!loginState || (!loginState.ok && !loginState.loggedIn)) {
    throw new Error(`Profile ${profileName} is not logged in: ${loginState ? (loginState.error || loginState.status || 'unknown') : 'unknown'}`);
  }

  return createFacebookPageOnPage(page, { profileName, pageName, category, bio, onLog, signal, skipStatusScan: false });
}

/**
 * Runs a batch page creation job across multiple profiles with intelligent failover & rotation
 */
async function runBatchPageCreation({
  profiles = [],
  pageNames = [],
  category = 'Digital creator',
  bio = '',
  delaySec = 20,
  mode = 'failover',
  maxPerProfile = 1,
  autoRetryNext = true,
  jobId
} = {}) {
  const job = pageCreationJobs.get(jobId);
  if (!job) throw new Error(`Job ${jobId} not found`);

  job.state = 'running';
  job.total = pageNames.length;
  job.current = 0;
  logJob(job, `Starting batch page creation: ${pageNames.length} pages across ${profiles.length} profiles [Mode: ${mode}, Max/Profile: ${maxPerProfile}, AutoRetry: ${autoRetryNext}].`);

  const namesQueue = [...pageNames];
  const profileSuccessCount = new Map(profiles.map(p => [p, 0]));
  const exhaustedProfiles = new Set();
  let rrIndex = 0;
  let activeProfileRunning = null;

  try {
    while (namesQueue.length > 0) {
      if (job.controller.signal.aborted) {
        logJob(job, 'Job was cancelled by user.');
        job.state = 'cancelled';
        break;
      }

      // Filter profiles that are not rate-limited and haven't exceeded maxPerProfile
      const availableProfiles = profiles.filter(p => {
        if (exhaustedProfiles.has(p)) return false;
        const count = profileSuccessCount.get(p) || 0;
        if (maxPerProfile > 0 && count >= maxPerProfile) return false;
        return true;
      });

      if (availableProfiles.length === 0) {
        logJob(job, 'All selected profiles have either reached the max pages limit or Meta rate-limits. Ending batch.');
        while (namesQueue.length > 0) {
          const uncreated = namesQueue.shift();
          job.failedPages.push({
            pageName: uncreated,
            profileName: 'None (All profiles exhausted)',
            error: 'All selected profiles reached page limit or Meta rate limit.',
            failedAt: Date.now()
          });
        }
        break;
      }

      const pageName = namesQueue.shift();
      job.current++;

      // Pick target profile based on selected mode
      let profileName;
      if (mode === 'round_robin') {
        profileName = availableProfiles[rrIndex % availableProfiles.length];
        rrIndex++;
      } else if (mode === 'single_first') {
        profileName = availableProfiles[0];
      } else { // 'failover' / sequential
        profileName = availableProfiles[0];
      }

      // Close previous profile browser if switching to a new profile to free RAM
      if (activeProfileRunning && activeProfileRunning !== profileName) {
        logJob(job, `Switching profile: Closing previous browser (${activeProfileRunning}) to free memory...`);
        await stopProfile(activeProfileRunning).catch(() => {});
        activeProfileRunning = null;
      }
      activeProfileRunning = profileName;

      logJob(job, `[${job.current}/${job.total}] Attempting to create "${pageName}" on profile "${profileName}"...`);

      try {
        const result = await createFacebookPage(profileName, {
          pageName,
          category,
          bio,
          onLog: (msg) => logJob(job, msg),
          signal: job.controller.signal
        });

        job.createdPages.push({
          pageName: result.pageName,
          category: result.category,
          pageId: result.pageId,
          profileName,
          createdAt: Date.now()
        });

        const newCount = (profileSuccessCount.get(profileName) || 0) + 1;
        profileSuccessCount.set(profileName, newCount);
        logJob(job, `Successfully created "${result.pageName}" on ${profileName}! (Total pages on this profile: ${newCount})`);
      } catch (err) {
        const errMsg = err.message || '';
        const isRateLimit = /too many Pages|short time|Action Blocked|limit|restricted|temporarily blocked/i.test(errMsg);

        if (isRateLimit) {
          logJob(job, `Meta Rate-Limit detected on profile "${profileName}": "${errMsg}". Marking profile as limited.`);
          exhaustedProfiles.add(profileName);
        } else {
          logJob(job, `Failed to create "${pageName}" on ${profileName}: ${errMsg}`);
        }

        // Close this profile since it failed/hit limit
        if (activeProfileRunning) {
          await stopProfile(activeProfileRunning).catch(() => {});
          activeProfileRunning = null;
        }

        // Check if there are other available profiles to retry
        const canRetryProfiles = profiles.filter(p => {
          if (exhaustedProfiles.has(p) || p === profileName) return false;
          const count = profileSuccessCount.get(p) || 0;
          if (maxPerProfile > 0 && count >= maxPerProfile) return false;
          return true;
        });

        if (autoRetryNext && canRetryProfiles.length > 0) {
          logJob(job, `Auto-Failover: Will retry creating "${pageName}" on next profile (${canRetryProfiles[0]})...`);
          namesQueue.unshift(pageName);
          job.current--; // Keep current index consistent
        } else {
          job.failedPages.push({
            pageName,
            profileName,
            error: errMsg,
            failedAt: Date.now()
          });
        }
      }

      // Delay between page creations to stay safe from Meta rate limits
      if (namesQueue.length > 0 && !job.controller.signal.aborted) {
        const waitMs = Math.max(5, Number(delaySec) || 20) * 1000;
        logJob(job, `Waiting ${waitMs / 1000}s before next operation to keep profiles safe...`);
        await new Promise(r => setTimeout(r, waitMs));
      }
    }

    if (job.state !== 'cancelled') {
      job.state = 'completed';
      logJob(job, `Batch completed! Created: ${job.createdPages.length}, Failed: ${job.failedPages.length}.`);
    }
  } catch (fatalErr) {
    job.state = 'failed';
    logJob(job, `Fatal job error: ${fatalErr.message}`);
  } finally {
    if (activeProfileRunning) {
      await stopProfile(activeProfileRunning).catch(() => {});
      activeProfileRunning = null;
    }
    job.completedAt = Date.now();
  }
}

function startPageCreationJob(payload) {
  const jobId = 'page-job-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  const job = newJob(jobId, payload);
  pageCreationJobs.set(jobId, job);

  // Run in background asynchronously
  runBatchPageCreation({ ...payload, jobId }).catch((err) => {
    console.error(`Page creation job ${jobId} failed:`, err);
  });

  return jobId;
}

function getPageCreationJob(jobId) {
  const job = pageCreationJobs.get(jobId);
  if (!job) return null;
  return {
    id: job.id,
    state: job.state,
    total: job.total,
    current: job.current,
    createdPages: job.createdPages,
    failedPages: job.failedPages,
    logs: job.logs,
    startedAt: job.startedAt,
    completedAt: job.completedAt
  };
}

function cancelPageCreationJob(jobId) {
  const job = pageCreationJobs.get(jobId);
  if (!job) return false;
  job.controller.abort();
  job.state = 'cancelled';
  logJob(job, 'Cancel signal received.');
  return true;
}

function cancelAllPageCreationJobs() {
  let cancelled = 0;
  for (const [id, job] of pageCreationJobs.entries()) {
    if (job.state === 'queued' || job.state === 'running') {
      cancelPageCreationJob(id);
      cancelled++;
    }
  }
  return cancelled;
}

module.exports = {
  createFacebookPage,
  createFacebookPageOnPage,
  generateRandomPageName,
  runBatchPageCreation,
  startPageCreationJob,
  getPageCreationJob,
  cancelPageCreationJob,
  cancelAllPageCreationJobs,
  resolveSpintax
};
