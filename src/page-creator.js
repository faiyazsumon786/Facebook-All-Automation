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
  return str
    .replace(/^[•*-]\s+/, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/\\+$/g, '')
    .replace(/\{([^{}]+)\}/g, (match, choices) => {
      const arr = choices.split('|');
      return arr[Math.floor(Math.random() * arr.length)].trim();
    })
    .replace(/\\+$/g, '')
    .trim();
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

  // Poll up to ~40s for React Page Creation form (proxy connections can take 10-25s to hydrate /pages/create/)
  let pageCheck = { ok: false, error: null, checkpoint: false };
  for (let checkTry = 0; checkTry < 28; checkTry++) {
    signal?.throwIfAborted?.();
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
      if (lower.includes('you have created too many pages in a short time') ||
          lower.includes('you have made too many attempts') ||
          lower.includes('cannot create page')) {
        return { ok: false, error: 'Meta rate-limit: You have created too many Pages in a short time. Please try again later.' };
      }
      const nameByLabel = Array.from(document.querySelectorAll('label')).some(l => {
        const inp = l.querySelector('input');
        return inp && inp.offsetWidth > 20 && /page\\s*name/i.test(l.innerText || '');
      });
      const nameByAttr = !!Array.from(document.querySelectorAll('input[aria-label*="Page name" i], input[placeholder*="Page name" i], input[name="page_name"]'))
        .find(el => el.offsetWidth > 20 && el.offsetHeight > 12);
      const hasCatAndText = (() => {
        const cat = document.querySelector('input[aria-label*="Category" i], input[aria-autocomplete="list"]');
        if (!cat) return false;
        const visTexts = Array.from(document.querySelectorAll('input[type="text"], input:not([type])')).filter(el => el.offsetWidth > 60 && el.offsetHeight > 18 && el !== cat);
        return visTexts.length > 0;
      })();
      const hasNameInput = nameByLabel || nameByAttr || hasCatAndText;
      return { ok: hasNameInput, error: hasNameInput ? null : 'Page creation form inputs not found' };
    })()`).catch(() => ({ ok: false, error: 'Page check failed' }));
    if (pageCheck.checkpoint) {
      return { success: false, checkpoint: true, error: pageCheck.error, profileName };
    }
    if (pageCheck.ok || (pageCheck.error && pageCheck.error.includes('Meta rate-limit'))) break;
    if (pageCheck.error && pageCheck.error.includes("This content isn't available")) break;
    if (checkTry === 14) {
      onLog('⏳ Page Creation screen taking longer on proxy — refreshing /pages/create/...');
      await disableBeforeUnloadOnPage(page);
      await page.goto('https://www.facebook.com/pages/create/', { waitUntil: 'domcontentloaded', timeout: 35000 }).catch(() => {});
      await page.waitForTimeout(2500);
      continue;
    }
    await page.waitForTimeout(1200);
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
      await page.waitForTimeout(4500);
    }
  }

  const resolvedName = resolveSpintax(pageName) || generateRandomPageName();
  const resolvedCategory = resolveSpintax(category) || 'Digital creator';
  const resolvedBio = resolveSpintax(bio);

  onLog(`Filling Page Name: "${resolvedName}"...`);
  const nameFilled = await page.evaluate(`((name) => {
    const labels = Array.from(document.querySelectorAll('label'));
    const nameLabel = labels.find(l => l.querySelector('input') && /page\\s*name/i.test(l.innerText || ''));
    let nameInput = (nameLabel ? nameLabel.querySelector('input') : null) ||
      Array.from(document.querySelectorAll('input[aria-label*="Page name" i], input[placeholder*="Page name" i], input[name="page_name"]'))
        .find(el => el.offsetWidth > 20 && el.offsetHeight > 12);
    if (!nameInput) {
      const cat = document.querySelector('input[aria-label*="Category" i], input[aria-autocomplete="list"]');
      const visTexts = Array.from(document.querySelectorAll('input[type="text"], input:not([type])'))
        .filter(el => el.offsetWidth > 60 && el.offsetHeight > 18 && el !== cat);
      if (visTexts.length > 0) nameInput = visTexts[0];
    }
    if (!nameInput) return false;

    nameInput.scrollIntoView({ block: 'center' });
    nameInput.focus();
    const tracker = nameInput._valueTracker;
    if (tracker && typeof tracker.setValue === 'function') tracker.setValue('__force_diff__');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(nameInput, name);
    else nameInput.value = name;
    nameInput.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: name }));
    nameInput.dispatchEvent(new Event('change', { bubbles: true }));
    nameInput.dispatchEvent(new Event('blur', { bubbles: true }));
    nameInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    return (nameInput.value || '') === name;
  })(${JSON.stringify(resolvedName)})`);

  if (!nameFilled) throw new Error('Could not find or fill Page Name input.');
  await page.waitForTimeout(1500);

  onLog(`Selecting Category: "${resolvedCategory}"...`);

  const checkCategoryPill = async () => {
    return page.evaluate(`((cat) => {
      const catLow = String(cat || '').toLowerCase().trim();
      const labels = Array.from(document.querySelectorAll('label'));
      const catLabel = labels.find(l => /category/i.test(l.innerText || ''));
      const scope = catLabel?.closest('div')?.parentElement || document;
      const pills = Array.from(scope.querySelectorAll('[aria-label*="Remove" i], [role="button"], span, div')).filter(el => {
        if (!el.offsetWidth || !el.offsetHeight) return false;
        const aria = (el.getAttribute('aria-label') || '').toLowerCase();
        const txt = (el.innerText || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        if (aria.includes('remove')) return true;
        return catLow && txt === catLow && el.closest('[aria-label*="Category" i], [role="combobox"], label') === null && el.getBoundingClientRect().height <= 46;
      });
      const catInput = (catLabel ? catLabel.querySelector('input') : null) ||
        document.querySelector('input[aria-label*="Category" i], input[aria-autocomplete="list"], input[role="combobox"]');
      return {
        hasPill: pills.length > 0,
        inputVal: catInput ? (catInput.value || '') : '',
        inputExists: !!catInput
      };
    })(${JSON.stringify(resolvedCategory)})`, 3000).catch(() => ({ hasPill: false, inputVal: '', inputExists: false }));
  };

  let categorySelected = false;
  for (let catAttempt = 1; catAttempt <= 3; catAttempt++) {
    signal?.throwIfAborted?.();

    const catTarget = await page.evaluate(`(() => {
      const labels = Array.from(document.querySelectorAll('label'));
      const catLabel = labels.find(l => (l.innerText || '').toLowerCase().includes('category'));
      const catInput = (catLabel ? catLabel.querySelector('input') : null) ||
        document.querySelector('input[aria-label*="Category" i], input[aria-autocomplete="list"], input[role="combobox"]');
      if (!catInput) return null;
      catInput.scrollIntoView({ block: 'center', inline: 'nearest' });
      catInput.focus();
      const tracker = catInput._valueTracker;
      if (tracker && typeof tracker.setValue === 'function') tracker.setValue('__force_clear__');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(catInput, '');
      else catInput.value = '';
      catInput.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward', data: '' }));
      const r = catInput.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`, 3000).catch(() => null);

    if (!catTarget) {
      throw new Error('Could not find Category input field on Facebook form.');
    }

    if (typeof page.mouseClick === 'function') {
      await page.mouseClick(catTarget.x, catTarget.y);
      await page.waitForTimeout(250);
    }

    onLog(`Typing "${resolvedCategory}" into Category combobox${catAttempt > 1 ? ` (retry ${catAttempt}/3)` : ''}...`);
    if (typeof page.keyboardType === 'function') {
      await page.keyboardType(resolvedCategory, 22);
      await page.waitForTimeout(250);
    }

    // Verify full text stayed in Category input (in case parallel background window missed CDP keystrokes) — DO NOT blur before option click!
    const catFix = await page.evaluate(`((cat) => {
      const labels = Array.from(document.querySelectorAll('label'));
      const catLabel = labels.find(l => (l.innerText || '').toLowerCase().includes('category'));
      const catInput = (catLabel ? catLabel.querySelector('input') : null) ||
        document.querySelector('input[aria-label*="Category" i], input[aria-autocomplete="list"], input[role="combobox"]');
      if (!catInput) return false;
      const cur = (catInput.value || '').trim().toLowerCase();
      if (cur !== cat.toLowerCase()) {
        catInput.scrollIntoView({ block: 'center' });
        catInput.focus();
        const tracker = catInput._valueTracker;
        if (tracker && typeof tracker.setValue === 'function') tracker.setValue('__force_diff__');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(catInput, cat);
        else catInput.value = cat;
        catInput.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: cat }));
        catInput.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      return false;
    })(${JSON.stringify(resolvedCategory)})`, 3000).catch(() => false);
    if (catFix) await page.waitForTimeout(450);

    // Wait dynamically up to 8s for Facebook's Category autocomplete listbox options to load over proxy
    onLog('Waiting for Facebook category autocomplete dropdown...');
    let suggestionHit = null;
    for (let optWait = 0; optWait < 16; optWait++) {
      signal?.throwIfAborted?.();
      suggestionHit = await page.evaluate(`((cat) => {
        const catLow = String(cat || '').toLowerCase().trim();
        const listboxes = Array.from(document.querySelectorAll('[role="listbox"], ul[role="listbox"]')).filter(lb => lb.offsetWidth > 20 && lb.offsetHeight > 10);
        let options = [];
        for (const lb of listboxes) {
          options.push(...Array.from(lb.querySelectorAll('[role="option"], li, div[tabindex]')));
        }
        if (!options.length) {
          options = Array.from(document.querySelectorAll('[role="option"], li[role="option"]'));
        }
        const visibleOpts = options.filter(o => {
          const r = o.getBoundingClientRect();
          const t = (o.innerText || '').trim();
          return r.width > 30 && r.height > 14 && t.length > 0 && !/search facebook|no results/i.test(t);
        });
        if (!visibleOpts.length) return null;

        let match = visibleOpts.find(o => (o.innerText || '').replace(/\\s+/g, ' ').trim().toLowerCase() === catLow);
        if (!match) match = visibleOpts.find(o => (o.innerText || '').replace(/\\s+/g, ' ').trim().toLowerCase().includes(catLow));
        if (!match) match = visibleOpts[0];

        match.scrollIntoView({ block: 'center', inline: 'nearest' });
        match.setAttribute('data-pc-cat-opt', '1');
        const rect = match.getBoundingClientRect();
        return {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          text: (match.innerText || '').replace(/\\s+/g, ' ').trim()
        };
      })(${JSON.stringify(resolvedCategory)})`, 2500).catch(() => null);

      if (suggestionHit) break;
      // Nudge React input focus once halfway if dropdown hasn't opened yet
      if (optWait === 6) {
        await page.evaluate(`(() => {
          const labels = Array.from(document.querySelectorAll('label'));
          const catLabel = labels.find(l => (l.innerText || '').toLowerCase().includes('category'));
          const catInput = (catLabel ? catLabel.querySelector('input') : null) ||
            document.querySelector('input[aria-label*="Category" i], input[aria-autocomplete="list"], input[role="combobox"]');
          if (catInput) {
            catInput.focus();
            catInput.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: catInput.value || '' }));
          }
        })()`, 2000).catch(() => {});
      }
      await page.waitForTimeout(500);
    }

    if (suggestionHit) {
      onLog(`Clicking category suggestion "${suggestionHit.text}"...`);
      if (typeof page.mouseClick === 'function') {
        await page.mouseClick(suggestionHit.x, suggestionHit.y);
        await page.waitForTimeout(500);
      }
      const afterMouse = await checkCategoryPill();
      if (!afterMouse.hasPill) {
        // Fallback direct DOM pointer/click inside option (works even in background parallel Chrome windows)
        await page.evaluate(`(() => {
          const opt = document.querySelector('[data-pc-cat-opt="1"]');
          if (opt) {
            opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            opt.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
            opt.click();
          }
        })()`, 2500).catch(() => {});
        await page.waitForTimeout(600);
      }
    } else if (typeof page.keyboardPress === 'function') {
      onLog('Dropdown slow — trying ArrowDown + Enter selection...');
      await page.keyboardPress('ArrowDown');
      await page.waitForTimeout(250);
      await page.keyboardPress('Enter');
      await page.waitForTimeout(600);
    }

    await page.waitForTimeout(700);
    const pillNow = await checkCategoryPill();
    if (pillNow.hasPill) {
      categorySelected = true;
      onLog(`✅ Category pill selected & locked: "${resolvedCategory}"`);
      break;
    }
    onLog(`⚠️ Category pill did not stick on attempt ${catAttempt}/3 (input="${pillNow.inputVal || 'cleared'}") — retrying cleanly...`);
    await page.waitForTimeout(500);
  }

  if (!categorySelected) {
    throw new Error(`Could not lock Facebook Category pill ("${resolvedCategory}") — dropdown did not confirm selection.`);
  }

  // Fill Bio if provided
  if (resolvedBio) {
    onLog(`Filling Bio: "${resolvedBio}"...`);
    await page.evaluate(`((bio) => {
      const labels = Array.from(document.querySelectorAll('label'));
      const bioLabel = labels.find(l => (l.innerText || '').includes('Bio'));
      const bioInput = bioLabel ? bioLabel.querySelector('textarea') : null;
      if (bioInput) {
        bioInput.focus();
        const tracker = bioInput._valueTracker;
        if (tracker && typeof tracker.setValue === 'function') tracker.setValue('__force_diff__');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
        if (setter) setter.call(bioInput, bio);
        else bioInput.value = bio;
        bioInput.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: bio }));
        bioInput.dispatchEvent(new Event('change', { bubbles: true }));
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
async function createFacebookPage(profileName, { pageName, category = 'Digital creator', bio = '', proxy = null, tileBounds = null, onLog = () => {}, signal } = {}) {
  const profile = loadProfile(profileName);
  if (!profile) throw new Error(`Profile ${profileName} not found.`);

  const launchOpts = tileBounds
    ? {
        startMaximized: false,
        ephemeralDebugPort: true,
        windowOverride: { width: tileBounds.width, height: tileBounds.height },
        windowPosition: { x: tileBounds.x, y: tileBounds.y }
      }
    : { startMaximized: true };
  if (proxy && (proxy.host || proxy.server)) {
    launchOpts.proxy = proxy;
    launchOpts.webrtc = 'proxy-udp';
    onLog(`🌐 Using Proxy (${proxy.scheme || 'http'}://${proxy.host}:${proxy.port}${proxy.username ? ` · ${proxy.username}` : ''}) for ${profileName}...`);
  }

  onLog(`Starting profile ${profileName}...`);
  await startProfile(profileName, launchOpts);

  const session = getSession(profileName);
  if (!session || !session.cdpPort) {
    throw new Error(`Profile ${profileName} running but no CDP port detected.`);
  }

  const connection = await connectOverCDP(session.cdpPort);
  const page = connection.page || (await connection.context.newPage());
  if (tileBounds && typeof page.setWindowBounds === 'function') {
    await page.setWindowBounds({ left: tileBounds.x, top: tileBounds.y, width: tileBounds.width, height: tileBounds.height, windowState: 'normal' }).catch(() => {});
  }

  onLog('Navigating to Facebook to check login session...');
  await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
  await page.waitForTimeout(2200);

  const preLoginState = await page.evaluate(() => ({
    url: location.href,
    lower: (document.body?.innerText || '').toLowerCase()
  }), 4000).catch(() => ({ url: '', lower: '' }));
  if (isCheckpointState(preLoginState.url, preLoginState.lower)) {
    onLog(`⛔ Account is suspended / checkpointed (${preLoginState.url || 'checkpoint'})!`);
    return { success: false, checkpoint: true, error: 'Account suspended or blocked by Facebook Checkpoint.', profileName };
  }

  const loginState = await ensureFacebookLogin(page, profile, { onLog });
  const postLoginState = await page.evaluate(() => ({
    url: location.href,
    lower: (document.body?.innerText || '').toLowerCase()
  }), 4000).catch(() => ({ url: '', lower: '' }));
  if (isCheckpointState(postLoginState.url, postLoginState.lower)) {
    onLog(`⛔ Account hit Checkpoint / Suspended after login check (${postLoginState.url || 'checkpoint'})!`);
    return { success: false, checkpoint: true, error: 'Account suspended or blocked by Facebook Checkpoint.', profileName };
  }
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
  proxyString = '',
  proxyScheme = 'http',
  autoStickySession = true,
  jobId
} = {}) {
  const job = pageCreationJobs.get(jobId);
  if (!job) throw new Error(`Job ${jobId} not found`);

  const { parseProxyInput, supportsStickySessionTag, applyProxyStickySession } = require('./fb-creator');
  const crypto = require('crypto');
  let baseProxy = null;
  if (proxyString && String(proxyString).trim()) {
    baseProxy = parseProxyInput(proxyString, proxyScheme || 'http');
  }
  const profileProxyMap = new Map();
  const restartedForProxy = new Set();

  job.state = 'running';
  job.total = pageNames.length;
  job.current = 0;
  logJob(job, `Starting batch page creation: ${pageNames.length} pages across ${profiles.length} profiles [Mode: ${mode}, Max/Profile: ${maxPerProfile}, AutoRetry: ${autoRetryNext}].`);
  if (baseProxy) {
    const stickyActive = autoStickySession !== false && supportsStickySessionTag(baseProxy.username);
    logJob(job, `🔒 Proxy active: ${baseProxy.scheme}://${baseProxy.host}:${baseProxy.port}${stickyActive ? ' [Unique Sticky Session per Profile]' : ''}`);
  }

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

      let effectiveProxy = null;
      if (baseProxy) {
        if (!profileProxyMap.has(profileName)) {
          const sticky = (autoStickySession !== false && supportsStickySessionTag(baseProxy.username))
            ? applyProxyStickySession(baseProxy, 'pg' + crypto.randomBytes(3).toString('hex'))
            : baseProxy;
          profileProxyMap.set(profileName, sticky);
        }
        effectiveProxy = profileProxyMap.get(profileName);
        if (!restartedForProxy.has(profileName)) {
          restartedForProxy.add(profileName);
          if (getSession(profileName)) {
            logJob(job, `🔄 Restarting "${profileName}" to apply selected proxy...`);
            await stopProfile(profileName).catch(() => {});
          }
        }
      }

      try {
        const result = await createFacebookPage(profileName, {
          pageName,
          category,
          bio,
          proxy: effectiveProxy,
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

function classifySheetPageFailure(errMsg = '') {
  const msg = String(errMsg || '').toLowerCase();
  if (/checkpoint|confirm you're human|suspend|disabled|locked|confirm your identity|two_step_verification|two_factor/.test(msg)) {
    return { suspended: true, pageText: 'Suspended' };
  }
  if (/too many pages|too many attempts|short time|action blocked|cannot create page|rate-limit|temporarily blocked/.test(msg)) {
    return { suspended: false, pageText: 'Limit' };
  }
  if (/not logged in|cookies expired|no credentials|2fa required|login not confirmed|wrong credentials/.test(msg)) {
    return { suspended: false, pageText: 'Login Failed' };
  }
  return { suspended: false, pageText: 'Create Failed' };
}

/**
 * Parallel/Serial Google Sheet ("Without 2FA" -> "No Create" rows) Page Creator runner
 */
async function runSheetWithout2faPageCreation({
  pageNames = [],
  category = 'Digital creator',
  bio = '',
  delaySec = 20,
  maxPerProfile = 1,
  parallel = 1,
  screenBounds = null,
  proxyString = '',
  proxyScheme = 'http',
  autoStickySession = true,
  sheetUrl = '',
  jobId
} = {}) {
  const job = pageCreationJobs.get(jobId);
  if (!job) throw new Error(`Job ${jobId} not found`);

  const { parseProxyInput, supportsStickySessionTag, applyProxyStickySession, enqueueBackgroundDataDelete, computeParallelWindowBounds } = require('./fb-creator');
  const { fetchWithout2faPendingPages, updateSheetPageStatus, loadSheetUrl } = require('./sheet-sync');
  const { generateRandomProfile, detectInstalledChromeVersion } = require('./random');
  const crypto = require('crypto');

  const targetSheetUrl = String(sheetUrl || loadSheetUrl() || '').trim();
  const baseProxy = (proxyString && String(proxyString).trim())
    ? parseProxyInput(proxyString, proxyScheme || 'http')
    : null;
  const parallelLimit = Math.min(8, Math.max(1, Math.floor(Number(parallel) || 1)));

  job.state = 'running';
  logJob(job, `📊 Reading pending "No Create" rows from Google Sheet [Without 2FA]...`);
  if (baseProxy) {
    const stickyActive = autoStickySession !== false && supportsStickySessionTag(baseProxy.username);
    logJob(job, `🔒 Proxy active: ${baseProxy.scheme}://${baseProxy.host}:${baseProxy.port}${stickyActive ? ' [Unique Sticky IP per Browser]' : ''}`);
  } else {
    logJob(job, '🌐 No proxy specified — launching browsers with direct network.');
  }

  const pendingBgUpdates = [];
  const queueSheetRowUpdate = (payload) => {
    const p = updateSheetPageStatus(targetSheetUrl, payload)
      .then((res) => {
        if (res?.ok) {
          logJob(job, payload.suspended
            ? `🔴 Google Sheet [${res.tab || 'Without 2FA'}] Row #${res.row || payload.rowIndex} marked RED ("${payload.page}")!`
            : `📤 Google Sheet [${res.tab || 'Without 2FA'}] Row #${res.row || payload.rowIndex} updated → Page: "${payload.page}"`);
        } else if (!res?.skipped) {
          logJob(job, `⚠️ Sheet update failed (Row #${payload.rowIndex}): ${res?.message || 'unknown error'}`);
        }
      })
      .catch((e) => logJob(job, `⚠️ Sheet update error (Row #${payload.rowIndex}): ${e.message}`));
    pendingBgUpdates.push(p);
  };

  try {
    const pending = await fetchWithout2faPendingPages(targetSheetUrl);
    const rows = Array.isArray(pending.rows) ? pending.rows : [];
    if (!rows.length) {
      logJob(job, `✅ Google Sheet [${pending.tab || 'Without 2FA'}]-এ কোনো "No Create" আইডি বাকি নেই।`);
      job.state = 'completed';
      job.completedAt = Date.now();
      return;
    }

    const cleanNames = (Array.isArray(pageNames) ? pageNames : []).map(s => String(s || '').trim()).filter(Boolean);
    const allSpintax = cleanNames.length > 0 && cleanNames.every(n => n.includes('{') && n.includes('}'));
    const perIdTarget = Math.max(1, Number(maxPerProfile) || 1);
    const namesQueue = [...cleanNames];
    const spintaxTemplates = [...cleanNames];
    let spintaxCursor = 0;
    const takeNextPageName = () => {
      if (namesQueue.length > 0) return namesQueue.shift();
      if (allSpintax && spintaxTemplates.length > 0) {
        const tpl = spintaxTemplates[spintaxCursor % spintaxTemplates.length];
        spintaxCursor++;
        return tpl;
      }
      return null;
    };

    const targetCount = allSpintax ? rows.length : Math.min(rows.length, Math.max(1, Math.ceil(cleanNames.length / perIdTarget)));
    const workerCount = Math.min(parallelLimit, targetCount, rows.length);
    job.total = targetCount;
    job.current = 0;
    logJob(job, `📋 Found ${rows.length} "No Create" account(s) in "${pending.tab || 'Without 2FA'}". Launching ${workerCount} parallel browser(s)...`);

    const profilesDir = path.join(storageRoot, 'profiles');
    fs.mkdirSync(profilesDir, { recursive: true });
    const detectedVer = detectInstalledChromeVersion();
    const rowsQueue = [...rows];
    let activeWorkers = 0;

    const worker = async (slotIndex) => {
      if (slotIndex > 0) {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, slotIndex * 1800);
          job.controller.signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
        });
      }

      const slotBounds = workerCount > 1
        ? computeParallelWindowBounds(slotIndex, workerCount, screenBounds, { mobileCompact: false })
        : null;

      while (!job.controller.signal.aborted) {
        const row = rowsQueue.shift();
        if (!row) break;

        const firstWantedName = takeNextPageName();
        if (!firstWantedName) {
          rowsQueue.unshift(row);
          if (activeWorkers > 0) {
            await new Promise(r => setTimeout(r, 800));
            continue;
          }
          break;
        }

        activeWorkers++;
        try {
          job.current++;
          const seqNo = job.current;
          const uidLabel = row.uid || row.number || `Row ${row.rowIndex}`;
          const slotTag = workerCount > 1 ? `[Slot ${slotIndex + 1}] ` : '';
          logJob(job, `[${seqNo}/${job.total}] ${slotTag}🔑 Sheet Row #${row.rowIndex} · UID: ${row.uid || 'N/A'} (${row.number || 'No Number'}) — opening browser with Cookies...`);

          const effectiveProxy = baseProxy
            ? ((autoStickySession !== false && supportsStickySessionTag(baseProxy.username))
                ? applyProxyStickySession(baseProxy, `pgs${slotIndex + 1}x` + crypto.randomBytes(3).toString('hex'))
                : baseProxy)
            : null;

          const tempName = `pg-sheet-${crypto.randomBytes(4).toString('hex')}`;
          const tempProfileFile = path.join(profilesDir, `${tempName}.json`);
          const tempProfile = generateRandomProfile({ platforms: ['Windows'], locale: 'en-US' });
          tempProfile.name = tempName;
          tempProfile.createdAt = new Date().toISOString();
          tempProfile.nativeGuestMode = true;
          tempProfile.useGuestFlag = true;
          tempProfile.hardwareAcceleration = 'default';
          tempProfile.webgpu = 'on';
          tempProfile.tlsFeaturesDisabled = false;
          tempProfile.canvas = { mode: 'real' };
          tempProfile.audioContext = { mode: 'real' };
          tempProfile.clientRects = { mode: 'real' };
          tempProfile.webrtc = effectiveProxy ? 'proxy-udp' : 'real';
          tempProfile.userAgent = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${detectedVer.full} Safari/537.36`;
          tempProfile.skipUserAgentFlag = true;
          tempProfile.skipCdpUaOverride = true;
          tempProfile.importCookie = String(row.cookies || '').trim();
          tempProfile.phone = String(row.number || '').trim();
          tempProfile.uid = String(row.uid || '').trim();
          tempProfile.password = String(row.pass || '').trim();
          if (effectiveProxy) tempProfile.proxy = effectiveProxy;
          fs.writeFileSync(tempProfileFile, JSON.stringify(tempProfile, null, 2));

          const createdForRow = [];
          let rowSuspended = false;
          let rowErrorMsg = '';
          let currentTargetName = firstWantedName;

          const maxLoadRetries = baseProxy ? 1 : 0;
          for (let loadTry = 0; loadTry <= maxLoadRetries; loadTry++) {
            if (loadTry > 0) {
              logJob(job, `🔄 ${slotTag}[Row #${row.rowIndex}] Slow/proxy load (${rowErrorMsg}) — retrying once with a fresh IP...`);
              rowErrorMsg = '';
              const freshProxy = (baseProxy && autoStickySession !== false && supportsStickySessionTag(baseProxy.username))
                ? applyProxyStickySession(baseProxy, `pgs${slotIndex + 1}x` + crypto.randomBytes(3).toString('hex'))
                : baseProxy;
              if (freshProxy) tempProfile.proxy = freshProxy;
              fs.writeFileSync(tempProfileFile, JSON.stringify(tempProfile, null, 2));
            }

            try {
              for (let pNum = 0; pNum < perIdTarget; pNum++) {
                if (pNum > 0) {
                  currentTargetName = takeNextPageName();
                  if (!currentTargetName) break;
                }
                const res = await createFacebookPage(tempName, {
                  pageName: currentTargetName,
                  category,
                  bio,
                  proxy: tempProfile.proxy || effectiveProxy,
                  tileBounds: slotBounds,
                  onLog: (m) => logJob(job, `${slotTag}[Row #${row.rowIndex}] ${m}`),
                  signal: job.controller.signal
                });
                if (res && res.checkpoint) {
                  rowSuspended = true;
                  rowErrorMsg = res.error || 'Account suspended / checkpointed during Page creation.';
                  if (!allSpintax && currentTargetName) namesQueue.unshift(currentTargetName);
                  break;
                }
                if (res && res.success) {
                  createdForRow.push(res.pageName);
                  job.createdPages.push({
                    pageName: res.pageName,
                    category: res.category,
                    pageId: res.pageId,
                    profileName: `${row.uid || row.number} (Row #${row.rowIndex})`,
                    createdAt: Date.now()
                  });
                  logJob(job, `✅ ${slotTag}[Row #${row.rowIndex}] Created Page "${res.pageName}" on UID ${row.uid || row.number}!`);
                }
              }
            } catch (err) {
              rowErrorMsg = err?.message || 'Page creation failed';
              if (!allSpintax && currentTargetName) namesQueue.unshift(currentTargetName);
              if (/checkpoint|confirm you're human|suspend|disabled|locked|confirm your identity|two_step_verification|two_factor/i.test(rowErrorMsg)) {
                rowSuspended = true;
              }
            } finally {
              logJob(job, `🔒 ${slotTag}Closing browser for Row #${row.rowIndex} (${uidLabel})...`);
              await stopProfile(tempName).catch(() => {});
            }

            const isLoadRetryable = !rowSuspended && createdForRow.length === 0 && !job.controller.signal.aborted &&
              /Could not find or fill Page Name|Could not find Category|timed out|ERR_|CDP|exited during startup/i.test(rowErrorMsg);
            if (!isLoadRetryable || loadTry >= maxLoadRetries) break;
            currentTargetName = takeNextPageName() || firstWantedName;
          }
          try { if (fs.existsSync(tempProfileFile)) fs.unlinkSync(tempProfileFile); } catch {}
          try { enqueueBackgroundDataDelete?.(tempName); } catch {}

          if (job.controller.signal.aborted) break;

          if (createdForRow.length > 0) {
            const finalPageNameStr = createdForRow.join(', ');
            queueSheetRowUpdate({
              rowIndex: row.rowIndex,
              uid: row.uid,
              number: row.number,
              profileName: row.profileName,
              page: finalPageNameStr,
              suspended: false,
              failed: false
            });
          } else if (rowSuspended) {
            logJob(job, `⛔ ${slotTag}[Row #${row.rowIndex}] UID ${row.uid || row.number} SUSPENDED/CHECKPOINTED — marking Google Sheet row RED in background...`);
            job.failedPages.push({
              pageName: firstWantedName,
              profileName: `${row.uid || row.number} (Row #${row.rowIndex})`,
              error: rowErrorMsg || 'Suspended / Checkpoint',
              failedAt: Date.now()
            });
            queueSheetRowUpdate({
              rowIndex: row.rowIndex,
              uid: row.uid,
              number: row.number,
              profileName: row.profileName,
              page: 'Suspended',
              suspended: true,
              failed: true
            });
          } else {
            const failInfo = classifySheetPageFailure(rowErrorMsg);
            logJob(job, `⚠️ ${slotTag}[Row #${row.rowIndex}] Failed (${rowErrorMsg}) — updating Sheet status to "${failInfo.pageText}"...`);
            job.failedPages.push({
              pageName: firstWantedName,
              profileName: `${row.uid || row.number} (Row #${row.rowIndex})`,
              error: rowErrorMsg,
              failedAt: Date.now()
            });
            queueSheetRowUpdate({
              rowIndex: row.rowIndex,
              uid: row.uid,
              number: row.number,
              profileName: row.profileName,
              page: failInfo.pageText,
              suspended: failInfo.suspended,
              failed: true
            });
          }

          const hasWorkLeft = rowsQueue.length > 0 && (allSpintax || namesQueue.length > 0);
          if (hasWorkLeft && !job.controller.signal.aborted) {
            const waitMs = createdForRow.length > 0
              ? Math.max(3, Math.round((Number(delaySec) || 15) / workerCount)) * 1000
              : 1500;
            await new Promise((resolve) => {
              const t = setTimeout(resolve, waitMs);
              job.controller.signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
            });
          }
        } finally {
          activeWorkers--;
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, (_, slotIdx) => worker(slotIdx)));

    await Promise.allSettled(pendingBgUpdates);
    if (job.controller.signal.aborted) {
      job.state = 'cancelled';
    } else if (job.state !== 'cancelled') {
      job.state = 'completed';
      logJob(job, `✅ Without 2FA Sheet Batch completed! Created: ${job.createdPages.length}, Failed/Skipped: ${job.failedPages.length}.`);
    }
  } catch (fatalErr) {
    await Promise.allSettled(pendingBgUpdates);
    job.state = 'failed';
    logJob(job, `❌ Fatal Sheet Page Creator error: ${fatalErr.message}`);
  } finally {
    job.completedAt = Date.now();
  }
}

function startPageCreationJob(payload) {
  const jobId = 'page-job-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  const job = newJob(jobId, payload);
  pageCreationJobs.set(jobId, job);

  const runner = (payload?.sourceMode === 'sheet_without_2fa')
    ? runSheetWithout2faPageCreation({ ...payload, jobId })
    : runBatchPageCreation({ ...payload, jobId });

  // Run in background asynchronously
  runner.catch((err) => {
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
