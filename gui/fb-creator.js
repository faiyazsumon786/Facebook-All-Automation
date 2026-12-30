(() => {
  const DEFAULT_PROXY = 'resi-ipv4-6.gw.tprx.io:8080:nwbjefc8qs4w-country-us-rotate:9lhdPEPQzc25uV6vMjrq';
  const DEFAULT_SHEET_URL = 'https://script.google.com/macros/s/AKfycbxM12u5HCEB099mG248SN1dlwoSQsHq4UU29SE0H1nz8FXlmtNtn_x45ZYPKe6hdLhm/exec';
  const STORAGE_KEYS = {
    proxyString: 'reels-fc-proxy-string',
    proxyScheme: 'reels-fc-proxy-scheme',
    stickySession: 'reels-fc-sticky-session',
    platform: 'reels-fc-platform',
    browserProfileMode: 'reels-fc-browser-mode',
    pauseAfterOtp: 'reels-fc-pause-after-otp',
    loginConfirmMode: 'reels-fc-login-confirm-mode',
    loginPassword: 'reels-fc-login-password',
    limitedMode: 'reels-fc-limited-mode',
    limitedResendOtp: 'reels-fc-limited-resend-otp',
    mumuMode: 'reels-fc-mumu-mode',
    mumuApp: 'reels-fc-mumu-app',
    mumuPauseRound: 'reels-fc-mumu-pause-round',
    realPhoneMode: 'reels-fc-real-phone-mode',
    realPhoneApp: 'reels-fc-real-phone-app',
    mumuDeviceCount: 'reels-fc-mumu-count',
    folder: 'reels-fc-folder',
    alwaysRandomUa: 'reels-fc-always-random-ua',
    autoFill: 'reels-fc-auto-fill',
    warmupFirst: 'reels-fc-warmup-first-v2',
    password: 'reels-fc-password',
    randomPassword: 'reels-fc-random-password',
    phoneOtpList: 'reels-fc-phone-otp-list',
    autoPlus: 'reels-fc-auto-plus',
    autoFilter: 'reels-fc-auto-filter',
    filterOnlyMode: 'reels-fc-filter-only-mode',
    parallel: 'reels-fc-parallel',
    auto2fa: 'reels-fc-auto-2fa',
    creatorMode: 'reels-fc-creator-mode',
    sheetUrl: 'reels-fc-sheet-url',
    autoPic: 'reels-fc-auto-pic',
    picFolder: 'reels-fc-pic-folder',
    aiPicFallback: 'reels-fc-ai-pic-fallback',
    autoCreatePage: 'reels-fc-auto-create-page',
    customNames: 'reels-fc-custom-names',
    repeatCustomNames: 'reels-fc-repeat-custom-names',
    genderMode: 'reels-fc-gender-mode'
  };

  async function apiGet(subPath) {
    if (window.api) return window.api.get(subPath);
    const r = await fetch(`/api${subPath}`);
    return r.json();
  }

  async function apiPost(subPath, body = {}) {
    if (window.api) return window.api.post(subPath, body);
    const r = await fetch(`/api${subPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return r.json();
  }

  let isInitialized = false;
  let activeJobId = null;
  let isJobPaused = false;
  let wasAutoPausedToastShown = false;
  let pollTimer = null;
  let clearedLogOffset = 0;
  let lastPolledLogCount = 0;
  let cachedReports = [];
  let cachedSettledNumbers = [];
  let lastReportSettledCount = -1;
  const consumedItemIndices = new Set();
  let sessionUsedCount = 0;
  let lastFilterSummary = '';

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[ch]));
  }

  function parseProxyPreview(rawInput, defaultScheme = 'http') {
    const raw = String(rawInput || '').trim();
    if (!raw) return { empty: true };

    const allowed = ['http', 'https', 'socks5'];
    let scheme = allowed.includes(defaultScheme) ? defaultScheme : 'http';
    let body = raw;

    const schemeMatch = /^([a-zA-Z0-9]+):\/\/(.+)$/.exec(raw);
    if (schemeMatch) {
      const found = schemeMatch[1].toLowerCase();
      if (allowed.includes(found)) scheme = found;
      body = schemeMatch[2].trim();
    }

    if (body.includes('@')) {
      const atIdx = body.lastIndexOf('@');
      const auth = body.slice(0, atIdx);
      const hp = body.slice(atIdx + 1);
      const cIdx = hp.lastIndexOf(':');
      if (cIdx === -1) return { error: 'Missing port after host' };
      const host = hp.slice(0, cIdx).trim();
      const port = Number(hp.slice(cIdx + 1).trim());
      if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
        return { error: 'Invalid host or port (1-65535)' };
      }
      const ac = auth.indexOf(':');
      const username = ac === -1 ? auth : auth.slice(0, ac);
      const password = ac === -1 ? '' : auth.slice(ac + 1);
      return { scheme, host, port, username, password };
    }

    const parts = body.split(':');
    if (parts.length < 2) {
      return { error: 'Use host:port or host:port:username:password' };
    }
    const host = parts[0].trim();
    const port = Number(parts[1].trim());
    if (!host || /[\s/@\\?#]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
      return { error: 'Invalid proxy host or port (1-65535)' };
    }
    const username = parts.length >= 3 ? parts[2].trim() : '';
    const password = parts.length >= 4 ? parts.slice(3).join(':').trim() : '';
    return { scheme, host, port, username, password, raw };
  }

  function parseProxyListPreview(rawInput, defaultScheme = 'http') {
    const lines = String(rawInput || '')
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(s => s && !s.startsWith('#'));
    if (!lines.length) return { empty: true, list: [] };

    const list = [];
    for (let i = 0; i < lines.length; i++) {
      const parsed = parseProxyPreview(lines[i], defaultScheme);
      if (parsed.error) {
        return { error: `Line ${i + 1}: ${parsed.error}`, errorLine: i + 1, list };
      }
      list.push(parsed);
    }
    return { list, first: list[0], count: list.length };
  }

  function parseSingleLine(line, autoPlus = true) {
    const raw = String(line || '').trim();
    if (!raw) return null;

    let phoneRaw = '';
    let pass = '';
    let otp = '';

    if (/[|\t,:;/]/.test(raw)) {
      const parts = raw.split(/[|\t,:;/]+/).map(s => s.trim()).filter(Boolean);
      phoneRaw = parts[0] || '';
      if (parts.length >= 3) {
        pass = parts[1] || '';
        otp = (parts[2] || '').split(/\s+/)[0] || '';
      } else {
        otp = (parts[1] || '').split(/\s+/)[0] || '';
      }
    } else {
      const tokens = raw.split(/\s+/).filter(Boolean);
      if (tokens.length >= 2 && /^\d{4,8}$/.test(tokens[tokens.length - 1])) {
        otp = tokens.pop();
        if (tokens.length >= 2 && /[A-Za-z@#!$%^&*]/.test(tokens[tokens.length - 1])) {
          pass = tokens.pop();
        }
        phoneRaw = tokens.join('');
      } else {
        phoneRaw = tokens.join('');
      }
    }

    let phone = phoneRaw.replace(/[^\d+]/g, '');
    if (autoPlus && phone && !phone.startsWith('+') && phone.length >= 11) {
      phone = '+' + phone;
    }

    if (!phone && !otp) return null;
    return pass ? { phone, pass, otp } : { phone, otp };
  }

  function normalizePhoneDigits(value) {
    return String(value || '').replace(/[^\d]/g, '');
  }

  function isValidPhoneDigits(digits) {
    if (!digits || digits.length < 8 || digits.length > 15) return false;
    if (/^0{4,}/.test(digits)) return false;
    if (/^(\d)\1{6,}$/.test(digits)) return false;
    if (/^(?:0123456789|1234567890|9876543210)/.test(digits)) return false;
    return true;
  }

  function getKnownSettledPhoneDigits() {
    const settled = new Set();
    if (Array.isArray(cachedSettledNumbers)) {
      for (const rawNum of cachedSettledNumbers) {
        const d = normalizePhoneDigits(rawNum);
        if (d.length >= 8) settled.add(d);
      }
    }
    if (Array.isArray(cachedReports)) {
      for (const r of cachedReports) {
        if (!r) continue;
        if (r.status === 'success' || isNumberProblemReport(r) || isCheckpointReport(r)) {
          const d = normalizePhoneDigits(r.number);
          if (d.length >= 8) settled.add(d);
        }
      }
    }
    return settled;
  }

  function filterPhoneListEntries(rawText, autoPlus = true) {
    const lines = String(rawText || '').split(/\r?\n/);
    const badSet = getKnownSettledPhoneDigits();
    const seenIndexByDigits = new Map();
    const keptItems = [];
    let removedInvalid = 0;
    let removedDuplicate = 0;
    let removedKnownBad = 0;

    for (const rawLine of lines) {
      const trimmed = String(rawLine || '').trim();
      if (!trimmed) continue;
      const parsed = parseSingleLine(trimmed, autoPlus);
      const digits = parsed ? normalizePhoneDigits(parsed.phone) : '';
      if (!parsed || !isValidPhoneDigits(digits)) {
        removedInvalid++;
        continue;
      }
      if (badSet.has(digits)) {
        removedKnownBad++;
        continue;
      }
      if (seenIndexByDigits.has(digits)) {
        removedDuplicate++;
        const existingIdx = seenIndexByDigits.get(digits);
        if (existingIdx !== undefined && !keptItems[existingIdx].otp && parsed.otp) {
          keptItems[existingIdx].otp = parsed.otp;
          keptItems[existingIdx].line = trimmed.includes('|') ? `${keptItems[existingIdx].rawPhone}|${parsed.otp}` : `${keptItems[existingIdx].rawPhone} ${parsed.otp}`;
        }
        continue;
      }
      const rawPhoneToken = parsed.phone.replace(/^\+/, '');
      seenIndexByDigits.set(digits, keptItems.length);
      keptItems.push({
        rawPhone: trimmed.startsWith('+') ? `+${rawPhoneToken}` : rawPhoneToken,
        otp: parsed.otp,
        line: trimmed
      });
    }

    return {
      cleanedText: keptItems.map(item => item.line).join('\n'),
      keptCount: keptItems.length,
      removedInvalid,
      removedDuplicate,
      removedKnownBad,
      totalRemoved: removedInvalid + removedDuplicate + removedKnownBad
    };
  }

  function applySmartNumberFilter({ reason = 'manual', quietIfClean = false } = {}) {
    const ta = $('fc-phone-otp-list');
    if (!ta) return { totalRemoved: 0, keptCount: 0 };
    const autoPlus = $('fc-auto-plus')?.checked !== false;
    const raw = ta.value || '';
    if (!raw.trim()) {
      lastFilterSummary = '';
      if (!quietIfClean && window.toast) window.toast('Number list is empty.');
      return { totalRemoved: 0, keptCount: 0 };
    }

    const res = filterPhoneListEntries(raw, autoPlus);
    if (res.totalRemoved > 0) {
      const prevScroll = ta.scrollTop;
      ta.value = res.cleanedText;
      ta.scrollTop = prevScroll;
      try { localStorage.setItem(STORAGE_KEYS.phoneOtpList, res.cleanedText); } catch {}

      const parts = [];
      if (res.removedInvalid > 0) parts.push(`${res.removedInvalid} invalid`);
      if (res.removedDuplicate > 0) parts.push(`${res.removedDuplicate} duplicate`);
      if (res.removedKnownBad > 0) parts.push(`${res.removedKnownBad} already created/checkpoint`);
      lastFilterSummary = `🧹 Auto-filtered (${parts.join(' · ')})`;
      if (window.toast) window.toast(`${lastFilterSummary} — ${res.keptCount} valid left`);
    } else {
      if (reason === 'manual') {
        lastFilterSummary = '';
        if (!quietIfClean && window.toast) window.toast(`✅ All ${res.keptCount} number(s) look valid & unique!`);
      }
    }
    updateCredPreview();
    return res;
  }

  function parseBulkAccounts(rawText, autoPlus = true) {
    const lines = String(rawText || '').split(/\r?\n/);
    const accounts = [];
    for (const line of lines) {
      const parsed = parseSingleLine(line, autoPlus);
      if (parsed) accounts.push(parsed);
    }
    return accounts;
  }

  function cleanCustomNameLine(rawLine) {
    let s = String(rawLine || '').replace(/[\t\u00A0\u3000]+|\s+/g, ' ').trim();
    if (!s) return '';
    // Strip leading list/serial markers: "1.", "1\.", "1)", "1-", "1:", "[1]", "#1", "-", "*", "•"
    s = s.replace(/^\s*(?:[#•*\-–—]+|\[\s*\d+\s*\]|\(?\s*\d+\s*(?:\\?\.|[)\]:\-–—])+)\s*/u, '');
    // Strip trailing markdown/CSV escapes & punctuation like ",\", "\", ",", ";"
    s = s.replace(/[\s\\,;:"'`]+$/gu, '').replace(/\.+$/g, '').trim();
    s = s.replace(/^[\s\\,;:"'`]+/u, '').trim();
    // Accept any language/script worldwide as long as it contains at least one Unicode letter (\p{L})
    if (!s || !/\p{L}/u.test(s)) return '';
    return s;
  }

  function parseCustomNamesList(rawText) {
    return String(rawText || '')
      .split(/\r?\n/)
      .map(cleanCustomNameLine)
      .filter(Boolean);
  }

  function getSelectedGenderMode() {
    const checked = document.querySelector('input[name="fc-gender-mode"]:checked');
    const val = checked ? String(checked.value || '').toLowerCase() : 'auto';
    return ['auto', 'female', 'male', 'random'].includes(val) ? val : 'auto';
  }

  function updateCustomNamesPreview() {
    const previewEl = $('fc-names-preview');
    const genderHintEl = $('fc-gender-hint');
    const names = parseCustomNamesList($('fc-custom-names')?.value || '');
    const repeatOn = $('fc-repeat-names')?.checked !== false;
    const genderMode = getSelectedGenderMode();
    const accountCount = parseBulkAccounts($('fc-phone-otp-list')?.value || '', $('fc-auto-plus')?.checked !== false).length;

    if (previewEl) {
      if (!names.length) {
        previewEl.innerHTML = genderMode === 'male'
          ? 'Empty (0 names) — অটো Random <b>👨 Male</b> নাম দিয়ে অ্যাকাউন্ট তৈরি হবে।'
          : (genderMode === 'female'
              ? 'Empty (0 names) — অটো Random <b>👩 Female</b> নাম দিয়ে অ্যাকাউন্ট তৈরি হবে।'
              : 'Empty (0 names) — অটো Random নাম দিয়ে অ্যাকাউন্ট তৈরি হবে।');
      } else {
        const repeatBadge = repeatOn
          ? (accountCount > names.length
              ? ` · <b style="color:#4ade80;">♻️ ${accountCount}টি অ্যাকাউন্টের জন্য Repeat হবে</b>`
              : ` · <span style="color:#93c5fd;">♻️ Repeat ON (কম হলে প্রথম থেকে আবার নেবে)</span>`)
          : (accountCount > names.length
              ? ` · <span style="color:#fbbf24;">⚠️ ${names.length}টির পর বাকি ${accountCount - names.length}টিতে অটো Random নাম নেবে</span>`
              : ` · <span style="color:var(--muted);">Repeat OFF (নাম শেষ হলে অটো Random)</span>`);
        previewEl.innerHTML = `📝 Custom Names: <b style="color:#34d399;">${names.length}</b>টি · ১ম: <code>${escapeHtml(names[0])}</code>${repeatBadge}`;
      }
    }

    if (genderHintEl) {
      if (genderMode === 'male') {
        genderHintEl.innerHTML = '👨 <b>Male</b> সিলেক্টেড: সব আইডি <b>Male</b> জেন্ডারে খুলবে (নাম খালি থাকলে Male র‍্যান্ডম নাম নেবে)।';
      } else if (genderMode === 'female') {
        genderHintEl.innerHTML = '👩 <b>Female</b> সিলেক্টেড: সব আইডি <b>Female</b> জেন্ডারে খুলবে (নাম খালি থাকলে Female র‍্যান্ডম নাম নেবে)।';
      } else if (genderMode === 'random') {
        genderHintEl.innerHTML = '🔀 <b>Mix (M/F)</b> সিলেক্টেড: প্রতি আইডিতে র‍্যান্ডমভাবে <b>Male</b> বা <b>Female</b> হবে।';
      } else {
        genderHintEl.innerHTML = '<b>Auto</b>: মোড অনুযায়ী ডিফল্ট জেন্ডার (Limited: Male / Desktop: Female)। নির্দিষ্ট <b>Female</b> বা <b>Male</b> সিলেক্ট করলে সব আইডি ওই জেন্ডারেই খুলবে।';
      }
    }
  }

  function updateCredPreview() {
    const previewEl = $('fc-cred-preview');
    if (!previewEl) return;
    const rawList = $('fc-phone-otp-list')?.value || '';
    const autoPlus = $('fc-auto-plus')?.checked !== false;
    const password = $('fc-password')?.value || '';
    const randomPassword = $('fc-random-password')?.checked === true;

    const auto2fa = getSelectedAuto2fa();
    const sheetUrl = $('fc-sheet-url')?.value.trim() || '';
    const autoProfilePic = $('fc-auto-pic')?.checked !== false;
    const profilePicFolder = $('fc-pic-folder')?.value.trim() || '';
    const aiPicFallback = $('fc-ai-pic-fallback')?.checked !== false;
    const accounts = parseBulkAccounts(rawList, autoPlus);
    const passText = randomPassword
      ? '🔒 Password: <b style="color:#60a5fa;">🎲 Auto Random Unique</b>'
      : (password
          ? `🔒 Password: <b style="color:#60a5fa;">Saved (${password.length} chars)</b>`
          : '🔒 Password: <i>Not set</i>');

    const usedBadge = sessionUsedCount > 0
      ? ` · ✅ Used: <b style="color:#4ade80;">${sessionUsedCount}</b>`
      : '';
    const filterNote = lastFilterSummary
      ? `<div style="margin-top:4px;color:#fbbf24;font-size:11.5px;">${escapeHtml(lastFilterSummary)}</div>`
      : '';
    const missingPlusWarn = (!autoPlus && accounts.some(a => /^\d{11,15}$/.test(a.phone)))
      ? `<div style="margin-top:4px;color:#f59e0b;font-size:11.5px;">⚠️ <code>+</code> prefix বন্ধ আছে — কিছু নাম্বার Reject হলে <b>Auto-add +</b> চালু করে দেখুন।</div>`
      : '';
    const filterModeOn = $('fc-filter-only-mode')?.checked === true;
    const loginConfirmOn = $('fc-login-confirm-mode')?.checked === true;
    const loginPassVal = $('fc-login-password')?.value.trim() || password.trim() || 'Jahid@7';
    const filterModeBadge = filterModeOn
      ? `<div style="margin-top:4px;color:#38bdf8;font-size:11.5px;">🔍 <b>Live Number Filter Mode ON:</b> শুধুমাত্র নাম্বার চেক হবে (Valid → Google Sheet <b>Valid Number</b> | Red Alert → <b>Failed Number</b>)</div>`
      : (loginConfirmOn
          ? `<div style="margin-top:4px;color:#a7f3d0;font-size:11.5px;">🔐 <b>Login &amp; Confirm Mode ON:</b> Step 2-এর Number &amp; OTP List · Pass: <code>${escapeHtml(loginPassVal)}</code> → Login → Allow Cookies → OTP → Console &amp; Sheet Update</div>`
          : '');

    if (!accounts.length) {
      previewEl.innerHTML = `📋 Remaining: <i>0 lines (will open 1 blank browser)</i>${usedBadge} &nbsp;·&nbsp; ${passText}${filterNote}${filterModeBadge}`;
      return;
    }

    const first = accounts[0];
    const otpCount = accounts.filter(a => a.otp).length;
    previewEl.innerHTML = `📋 Remaining: <b>${accounts.length}</b> (<b>${otpCount}</b> with OTP)${usedBadge} · Next: 📱 <b style="color:#34d399;">${escapeHtml(first.phone)}</b>${first.otp ? ` · 🔑 <b style="color:#fbbf24;">${escapeHtml(first.otp)}</b>` : ''} &nbsp;·&nbsp; ${passText}${filterNote}${missingPlusWarn}${filterModeBadge}`;
  }

  let proxyGeoCache = { key: '', status: '', data: null };
  let proxyGeoTimer = null;

  function formatCountryFromCode(code) {
    const clean = String(code || '').trim().toUpperCase();
    const iso = clean === 'UK' ? 'GB' : clean;
    if (!/^[A-Z]{2}$/.test(iso)) return null;
    const flag = String.fromCodePoint(...iso.split('').map(c => 127397 + c.charCodeAt(0)));
    let name = iso;
    try {
      if (typeof Intl !== 'undefined' && Intl.DisplayNames) {
        name = new Intl.DisplayNames(['en'], { type: 'region' }).of(iso) || iso;
      }
    } catch {}
    return { code: iso, flag, name, label: `${flag} ${name} (${iso})` };
  }

  function extractCountryCodeFromProxy(res, raw) {
    const src = `${res?.username || ''} ${res?.password || ''} ${res?.host || ''} ${raw || ''}`;
    const m = /(?:country|geo|cc|region|loc)[-_=:]([a-z]{2})\b/i.exec(src);
    if (m) return m[1].toUpperCase();
    const hostPrefix = /^([a-z]{2})\d*\./i.exec(res?.host || '');
    if (hostPrefix && ['us', 'uk', 'gb', 'bd', 'in', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'au', 'sg', 'jp'].includes(hostPrefix[1].toLowerCase())) {
      return hostPrefix[1].toUpperCase();
    }
    return '';
  }

  async function checkLiveProxyCountry(force = false) {
    const raw = $('fc-proxy-string')?.value.trim() || '';
    const scheme = $('fc-proxy-scheme')?.value || 'http';
    const parsedList = parseProxyListPreview(raw, scheme);
    if (parsedList.empty || parsedList.error || !parsedList.first) return;
    const targetRaw = parsedList.first.raw;

    const cacheKey = `${scheme}://${targetRaw}`;
    if (!force && proxyGeoCache.key === cacheKey && proxyGeoCache.status === 'done') return;

    proxyGeoCache = { key: cacheKey, status: 'loading', data: null };
    updateProxyPreview();

    const btn = $('fc-proxy-check');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Checking...';
    }
    try {
      const res = await apiPost('/fb-creator/check-proxy', { proxyString: targetRaw, proxyScheme: scheme });
      const curList = parseProxyListPreview($('fc-proxy-string')?.value || '', scheme);
      if (curList.first?.raw === targetRaw) {
        proxyGeoCache = { key: cacheKey, status: 'done', data: res };
        updateProxyPreview();
      }
    } catch (err) {
      const curList = parseProxyListPreview($('fc-proxy-string')?.value || '', scheme);
      if (curList.first?.raw === targetRaw) {
        proxyGeoCache = { key: cacheKey, status: 'done', data: { ok: false, error: err.message } };
        updateProxyPreview();
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '🌍 Check IP';
      }
    }
  }

  function updateProxyPreview() {
    const previewEl = $('fc-proxy-preview');
    if (!previewEl) return;
    const raw = $('fc-proxy-string')?.value || '';
    const scheme = $('fc-proxy-scheme')?.value || 'http';
    const parsedList = parseProxyListPreview(raw, scheme);

    if (parsedList.empty) {
      proxyGeoCache = { key: '', status: '', data: null };
      previewEl.style.color = 'var(--muted)';
      previewEl.style.borderColor = 'var(--line)';
      previewEl.innerHTML = 'No proxy set — browser will launch using your direct network connection.';
      return;
    }
    if (parsedList.error) {
      proxyGeoCache = { key: '', status: '', data: null };
      previewEl.style.color = '#f87171';
      previewEl.style.borderColor = 'rgba(244,63,94,0.4)';
      previewEl.innerHTML = `⚠️ ${escapeHtml(parsedList.error)}`;
      return;
    }

    const res = parsedList.first;
    const count = parsedList.count || 1;
    previewEl.style.color = '#34d399';
    previewEl.style.borderColor = 'rgba(16,185,129,0.35)';
    const authLabel = res.username ? `User: <b>${escapeHtml(res.username)}</b> · Pass: <b>••••</b>` : 'No Auth';
    const isRotating = parsedList.list.some(p => /-rotate\b/i.test(p.username || p.raw || ''));
    const cacheKey = `${scheme}://${res.raw}`;
    const liveData = proxyGeoCache.key === cacheKey ? proxyGeoCache.data : null;
    const isChecking = proxyGeoCache.key === cacheKey && proxyGeoCache.status === 'loading';

    const hintCode = extractCountryCodeFromProxy(res, res.raw);
    const hintCountry = formatCountryFromCode(hintCode);

    let countryLine = '';
    const checkPrefix = count > 1 ? 'Proxy #1 Country' : 'Proxy Country';
    if (liveData && liveData.ok && liveData.countryCode) {
      const liveBadge = formatCountryFromCode(liveData.countryCode);
      const cityPart = liveData.city ? ` · ${escapeHtml(liveData.city)}` : '';
      const ipPart = liveData.ip ? ` · IP: <code style="color:#93c5fd;">${escapeHtml(liveData.ip)}</code>` : '';
      countryLine = `<div style="margin-top:5px;color:#60a5fa;font-size:11.5px;">🌍 ${checkPrefix}: <b style="color:#f8fafc;">${escapeHtml(liveBadge ? liveBadge.label : liveData.countryCode)}</b>${cityPart}${ipPart}</div>`;
    } else if (hintCountry) {
      const liveCheckingTag = isChecking ? ' <span style="color:#94a3b8;">(checking live IP...)</span>' : '';
      countryLine = `<div style="margin-top:5px;color:#60a5fa;font-size:11.5px;">🌍 ${checkPrefix}: <b style="color:#f8fafc;">${escapeHtml(hintCountry.label)}</b>${liveCheckingTag}</div>`;
    } else if (isChecking) {
      countryLine = `<div style="margin-top:5px;color:#93c5fd;font-size:11.5px;">⏳ Detecting ${checkPrefix.toLowerCase()} &amp; IP...</div>`;
    } else if (liveData && !liveData.ok) {
      countryLine = `<div style="margin-top:5px;color:#fbbf24;font-size:11.5px;">⚠️ Country check: ${escapeHtml(liveData.error || 'Could not verify live IP')}</div>`;
    } else {
      countryLine = `<div style="margin-top:5px;color:#94a3b8;font-size:11.5px;">🌍 ${checkPrefix}: <i>Click "🌍 Check IP" to detect country</i></div>`;
      // Auto-detect once when proxy has no country tag in username/host
      clearTimeout(proxyGeoTimer);
      proxyGeoTimer = setTimeout(() => {
        const cur = parseProxyListPreview($('fc-proxy-string')?.value || '', scheme);
        if (cur.first?.raw === res.raw) {
          checkLiveProxyCountry(false);
        }
      }, 650);
    }

    const rotateWarn = isRotating
      ? `<div style="margin-top:4px;color:#fbbf24;font-size:11px;">⚠️ Tip: <code>-rotate</code> প্রক্সিতে প্রতি কানেকশনে IP বদলায়। Checkpoint কমাতে সম্ভব হলে Sticky Session প্রক্সি ব্যবহার করুন।</div>`
      : '';
    if (count > 1) {
      previewEl.innerHTML = `✅ <b>${count} Proxies Loaded</b> (প্রতি ব্রাউজার / অ্যাকাউন্টে পর্যায়ক্রমে ঘুরিয়ে ব্যবহার করবে) · ১ম: <b>${escapeHtml(res.scheme.toUpperCase())}</b> <code>${escapeHtml(res.host)}:${escapeHtml(res.port)}</code>${countryLine}${rotateWarn}`;
    } else {
      previewEl.innerHTML = `✅ Valid ${escapeHtml(res.scheme.toUpperCase())} Proxy → Host: <b>${escapeHtml(res.host)}</b> · Port: <b>${escapeHtml(res.port)}</b> · ${authLabel}${countryLine}${rotateWarn}`;
    }
  }

  function updateParallel(val) {
    const input = $('fc-parallel');
    if (!input) return;
    const n = Math.min(10, Math.max(1, Math.round(Number(val) || 1)));
    input.value = n;
    if ($('fc-parallel-less')) $('fc-parallel-less').disabled = n <= 1;
    if ($('fc-parallel-more')) $('fc-parallel-more').disabled = n >= 10;
    try { localStorage.setItem(STORAGE_KEYS.parallel, String(n)); } catch {}
  }

  async function refreshRandomUa() {
    const preview = $('fc-ua-preview');
    if (!preview) return;
    const limitedMode = $('fc-limited-mode')?.checked === true;
    const selectedPlat = $('fc-platform')?.value || 'Windows';
    const platform = limitedMode ? (selectedPlat === 'iPhone' ? 'iPhone' : 'Android') : selectedPlat;
    try {
      const res = window.api
        ? await window.api.get(`/fb-creator/random-ua?platform=${encodeURIComponent(platform)}&limitedMode=${limitedMode ? '1' : '0'}`)
        : await fetch(`/api/fb-creator/random-ua?platform=${encodeURIComponent(platform)}&limitedMode=${limitedMode ? '1' : '0'}`).then(r => r.json());
      if (res && res.userAgent) {
        preview.value = res.userAgent;
        return;
      }
    } catch {}
    const majors = ['128', '130', '131', '132', '134', '136', '138', '153'];
    const m = majors[Math.floor(Math.random() * majors.length)];
    const b = 6500 + Math.floor(Math.random() * 600);
    const p = 40 + Math.floor(Math.random() * 160);
    preview.value = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${m}.0.${b}.${p} Safari/537.36`;
  }

  function restoreSavedInputs() {
    try {
      const savedProxy = localStorage.getItem(STORAGE_KEYS.proxyString);
      if ($('fc-proxy-string')) {
        $('fc-proxy-string').value = savedProxy === null ? DEFAULT_PROXY : savedProxy;
      }
      const savedScheme = localStorage.getItem(STORAGE_KEYS.proxyScheme);
      if ($('fc-proxy-scheme') && savedScheme) $('fc-proxy-scheme').value = savedScheme;
      const savedSticky = localStorage.getItem(STORAGE_KEYS.stickySession);
      if ($('fc-sticky-session') && savedSticky !== null) {
        $('fc-sticky-session').checked = savedSticky === 'true';
      }

      const savedPlatform = localStorage.getItem(STORAGE_KEYS.platform);
      if ($('fc-platform') && savedPlatform) $('fc-platform').value = savedPlatform;

      const savedBrowserMode = localStorage.getItem(STORAGE_KEYS.browserProfileMode);
      if (savedBrowserMode === 'fresh' && $('fc-browser-mode-fresh')) {
        $('fc-browser-mode-fresh').checked = true;
      } else if ($('fc-browser-mode-guest')) {
        $('fc-browser-mode-guest').checked = true;
      }

      const savedPauseOtp = localStorage.getItem(STORAGE_KEYS.pauseAfterOtp);
      if ($('fc-pause-after-otp') && savedPauseOtp !== null) {
        $('fc-pause-after-otp').checked = savedPauseOtp === 'true';
      }

      const savedLoginConfirm = localStorage.getItem(STORAGE_KEYS.loginConfirmMode);
      if ($('fc-login-confirm-mode') && savedLoginConfirm !== null) {
        $('fc-login-confirm-mode').checked = savedLoginConfirm === 'true';
      }
      const savedLoginPassword = localStorage.getItem(STORAGE_KEYS.loginPassword);
      if ($('fc-login-password')) {
        $('fc-login-password').value = (savedLoginPassword !== null && savedLoginPassword.trim()) ? savedLoginPassword : 'Jahid@7';
      }

      const savedLimited = localStorage.getItem(STORAGE_KEYS.limitedMode);
      if ($('fc-limited-mode') && savedLimited !== null) {
        $('fc-limited-mode').checked = savedLimited === 'true';
      }

      const savedLimitedResend = localStorage.getItem(STORAGE_KEYS.limitedResendOtp);
      if ($('fc-limited-resend-otp')) {
        $('fc-limited-resend-otp').checked = savedLimitedResend === 'true';
      }

      const savedMumu = localStorage.getItem(STORAGE_KEYS.mumuMode);
      if ($('fc-mumu-mode') && savedMumu !== null) {
        $('fc-mumu-mode').checked = savedMumu === 'true';
      }
      const savedMumuApp = localStorage.getItem(STORAGE_KEYS.mumuApp);
      if ($('fc-mumu-app') && savedMumuApp) {
        $('fc-mumu-app').value = savedMumuApp === 'fb_lite' ? 'fb_lite' : 'fbx';
      }
      const savedRealPhone = localStorage.getItem(STORAGE_KEYS.realPhoneMode);
      if ($('fc-real-phone-mode') && savedRealPhone !== null) {
        $('fc-real-phone-mode').checked = savedRealPhone === 'true';
      }
      const savedRealPhoneApp = localStorage.getItem(STORAGE_KEYS.realPhoneApp);
      if ($('fc-real-phone-app') && savedRealPhoneApp) {
        $('fc-real-phone-app').value = ['fbx', 'fb_lite', 'fb_lite_phone_id'].includes(savedRealPhoneApp)
          ? savedRealPhoneApp
          : 'fb_lite_phone_id';
      }
      const savedMumuCount = Number(localStorage.getItem(STORAGE_KEYS.mumuDeviceCount));
      if ($('fc-mumu-count') && Number.isFinite(savedMumuCount) && savedMumuCount >= 1) {
        $('fc-mumu-count').value = String(Math.round(savedMumuCount));
      }
      const savedMumuPauseRound = localStorage.getItem(STORAGE_KEYS.mumuPauseRound);
      if ($('fc-mumu-pause-round') && savedMumuPauseRound !== null) {
        $('fc-mumu-pause-round').checked = savedMumuPauseRound === 'true';
      }

      const savedFolder = localStorage.getItem(STORAGE_KEYS.folder);
      if ($('fc-folder') && savedFolder) {
        const sel = $('fc-folder');
        if (sel.tagName === 'SELECT' && ![...sel.options].some(o => o.value === savedFolder)) {
          const opt = document.createElement('option');
          opt.value = savedFolder;
          opt.textContent = `📁 ${savedFolder}`;
          sel.appendChild(opt);
        }
        sel.value = savedFolder;
      }

      const savedRandomUa = localStorage.getItem(STORAGE_KEYS.alwaysRandomUa);
      if ($('fc-always-random-ua') && savedRandomUa !== null) {
        $('fc-always-random-ua').checked = savedRandomUa === 'true';
      }

      const savedAutoFill = localStorage.getItem(STORAGE_KEYS.autoFill);
      if ($('fc-auto-fill') && savedAutoFill !== null) {
        $('fc-auto-fill').checked = savedAutoFill === 'true';
      }

      const savedWarmup = localStorage.getItem(STORAGE_KEYS.warmupFirst);
      if ($('fc-warmup-first') && savedWarmup !== null) {
        $('fc-warmup-first').checked = savedWarmup === 'true';
      }

      const savedPass = localStorage.getItem(STORAGE_KEYS.password);
      if ($('fc-password') && savedPass !== null) {
        $('fc-password').value = savedPass;
      }
      const savedRandomPass = localStorage.getItem(STORAGE_KEYS.randomPassword);
      if ($('fc-random-password') && savedRandomPass !== null) {
        $('fc-random-password').checked = savedRandomPass === 'true';
      }
      function syncRandomPassUi() {
        const passEl = $('fc-password');
        const isRnd = $('fc-random-password')?.checked === true;
        if (!passEl) return;
        passEl.disabled = isRnd;
        passEl.style.opacity = isRnd ? '0.6' : '1';
        passEl.placeholder = isRnd
          ? '🎲 Auto Random Unique Password per ID (uncheck to type fixed)'
          : 'Enter fixed password to always use...';
      }
      syncRandomPassUi();

      const savedAutoPlus = localStorage.getItem(STORAGE_KEYS.autoPlus);
      if ($('fc-auto-plus') && savedAutoPlus !== null) {
        $('fc-auto-plus').checked = savedAutoPlus === 'true';
      }

      const savedAutoFilter = localStorage.getItem(STORAGE_KEYS.autoFilter);
      if ($('fc-auto-filter') && savedAutoFilter !== null) {
        $('fc-auto-filter').checked = savedAutoFilter === 'true';
      }

      const savedFilterOnly = localStorage.getItem(STORAGE_KEYS.filterOnlyMode);
      if ($('fc-filter-only-mode') && savedFilterOnly !== null) {
        $('fc-filter-only-mode').checked = savedFilterOnly === 'true';
      }

      const savedList = localStorage.getItem(STORAGE_KEYS.phoneOtpList);
      if ($('fc-phone-otp-list') && savedList !== null) {
        $('fc-phone-otp-list').value = savedList;
      }

      const savedParallel = localStorage.getItem(STORAGE_KEYS.parallel);
      if ($('fc-parallel') && savedParallel !== null) {
        updateParallel(savedParallel);
      } else {
        updateParallel(1);
      }

      const modeEl = $('fc-creator-mode');
      if (modeEl) {
        const savedMode = localStorage.getItem(STORAGE_KEYS.creatorMode);
        const legacyAuto2fa = localStorage.getItem(STORAGE_KEYS.auto2fa);
        if (savedMode === 'no_2fa' || savedMode === 'with_2fa') {
          modeEl.value = savedMode;
        } else if (legacyAuto2fa !== null) {
          modeEl.value = legacyAuto2fa === 'false' ? 'no_2fa' : 'with_2fa';
        }
        updateCreatorModeHint();
      }

      const savedSheetUrl = localStorage.getItem(STORAGE_KEYS.sheetUrl);
      const effectiveSheetUrl = (savedSheetUrl === null || !savedSheetUrl.trim())
        ? DEFAULT_SHEET_URL
        : savedSheetUrl;
      if ($('fc-sheet-url')) {
        $('fc-sheet-url').value = effectiveSheetUrl;
      }
      if (effectiveSheetUrl && /^https?:\/\//i.test(effectiveSheetUrl.trim())) {
        apiPost('/fb-creator/save-sheet-config', { sheetUrl: effectiveSheetUrl.trim() }).catch(() => {});
      }

      const savedAutoPic = localStorage.getItem(STORAGE_KEYS.autoPic);
      if ($('fc-auto-pic') && savedAutoPic !== null) {
        $('fc-auto-pic').checked = savedAutoPic === 'true';
      }

      const savedPicFolder = localStorage.getItem(STORAGE_KEYS.picFolder);
      if ($('fc-pic-folder') && savedPicFolder !== null) {
        $('fc-pic-folder').value = savedPicFolder;
      }

      const savedAiPicFallback = localStorage.getItem(STORAGE_KEYS.aiPicFallback);
      if ($('fc-ai-pic-fallback') && savedAiPicFallback !== null) {
        $('fc-ai-pic-fallback').checked = savedAiPicFallback === 'true';
      }

      const savedAutoCreatePage = localStorage.getItem(STORAGE_KEYS.autoCreatePage);
      if ($('fc-auto-create-page') && savedAutoCreatePage !== null) {
        $('fc-auto-create-page').checked = savedAutoCreatePage === 'true';
      }

      const savedCustomNames = localStorage.getItem(STORAGE_KEYS.customNames);
      if ($('fc-custom-names') && savedCustomNames !== null) {
        const cleanedSaved = parseCustomNamesList(savedCustomNames).join('\n');
        $('fc-custom-names').value = cleanedSaved;
        if (cleanedSaved !== savedCustomNames) {
          try { localStorage.setItem(STORAGE_KEYS.customNames, cleanedSaved); } catch {}
        }
      }
      const savedRepeatNames = localStorage.getItem(STORAGE_KEYS.repeatCustomNames);
      if ($('fc-repeat-names') && savedRepeatNames !== null) {
        $('fc-repeat-names').checked = savedRepeatNames === 'true';
      }
      const savedGenderMode = localStorage.getItem(STORAGE_KEYS.genderMode);
      const validGender = ['auto', 'female', 'male', 'random'].includes(savedGenderMode) ? savedGenderMode : 'auto';
      const genderRadio = $(`fc-gender-${validGender}`);
      if (genderRadio) genderRadio.checked = true;
      updateCustomNamesPreview();

      updateCreatorModeHint();
    } catch {}
  }

  function appendLog(msg) {
    const box = $('fc-live-logs');
    if (!box) return;
    const row = document.createElement('div');
    row.textContent = msg;
    row.style.marginBottom = '3px';
    if (msg.includes('✅') || msg.includes('Done!') || msg.includes('Batch finished')) row.style.color = '#4ade80';
    else if (msg.includes('❌') || msg.includes('Error')) row.style.color = '#f87171';
    else if (msg.includes('⏳') || msg.includes('⚠️')) row.style.color = '#fbbf24';
    else if (msg.includes('Proxy') || msg.includes('User-Agent') || msg.includes('Typing') || msg.includes('OTP')) row.style.color = '#93c5fd';
    box.appendChild(row);
    box.scrollTop = box.scrollHeight;
  }

  function renderSessionInfo(job) {
    const info = $('fc-session-info');
    if (!info || !job) return;
    const items = Array.isArray(job.items) ? job.items : [];
    if (!items.length) {
      info.innerHTML = '<div style="color:var(--muted);">Preparing browser session(s)...</div>';
      return;
    }

    const header = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-weight:600;gap:8px;flex-wrap:wrap;">
      <span>📊 Progress: ${job.completed || 0} Done · ${job.failed || 0} Failed / ${job.total || items.length} Total</span>
      <span style="color:#93c5fd;">Parallel: ${job.parallel || 1}</span>
    </div>`;

    const rows = items.map(it => {
      const stateColor = it.state === 'completed' ? '#4ade80' : (it.state === 'failed' ? '#f87171' : (it.state === 'running' ? '#fbbf24' : '#94a3b8'));
      const run2faBtn = it.profileName
        ? `<button type="button" class="btn-secondary" data-run-2fa-profile="${escapeHtml(it.profileName)}" data-phone="${escapeHtml(it.phone || '')}" style="padding:2px 7px;font-size:10.5px;border-radius:5px;flex-shrink:0;" title="Run 2FA setup & sync to Live Sheet / CSV">🔐 2FA &amp; Sheet</button>`
        : '';
      return `<div style="padding:5px 7px;border-top:1px solid var(--line);display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:11.5px;flex-wrap:wrap;">
        <div style="min-width:0;flex:1 1 200px;overflow-wrap:anywhere;">
          <b>#${it.index}</b> ${it.femaleName ? `<span style="color:#e2e8f0;">${escapeHtml(it.femaleName)}</span>` : '<i>Pending</i>'}
          ${it.phone ? ` · <span style="color:#34d399;">${escapeHtml(it.phone)}</span>` : ''}
          ${it.otp ? ` · <span style="color:#fbbf24;">OTP:${escapeHtml(it.otp)}</span>` : ''}
          ${it.uid ? ` · <span style="color:#60a5fa;">UID:${escapeHtml(it.uid)}</span>` : ''}
          ${it.twoFactorSecret ? ` · <span style="color:#c084fc;">2FA:${escapeHtml(it.twoFactorSecret)}</span>` : ''}
          ${it.createdPageName ? ` · <span style="color:#38bdf8;">📄 ${escapeHtml(it.createdPageName)}</span>` : ''}
          ${it.sheetSynced ? ` · <span style="color:#4ade80;">Sheet ✓</span>` : ''}
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
          ${run2faBtn}
          <span style="color:${stateColor};font-weight:600;text-transform:capitalize;">${escapeHtml(it.state)}</span>
        </div>
      </div>`;
    }).join('');

    info.innerHTML = header + `<div style="max-height:130px;overflow-y:auto;">${rows}</div>`;
  }

  function buildLiveJobUpdates() {
    const proxyString = $('fc-proxy-string')?.value.trim() || '';
    const proxyScheme = $('fc-proxy-scheme')?.value || 'http';
    const autoStickySession = $('fc-sticky-session')?.checked !== false;
    const platform = $('fc-platform')?.value || 'Windows';
    const browserProfileMode = getSelectedBrowserProfileMode();
    const pauseAfterOtp = $('fc-pause-after-otp')?.checked === true;
    const loginConfirmMode = $('fc-login-confirm-mode')?.checked === true;
    const loginPassword = $('fc-login-password')?.value.trim() || $('fc-password')?.value.trim() || 'Jahid@7';
    const limitedMode = $('fc-limited-mode')?.checked === true;
    const limitedResendOtp = $('fc-limited-resend-otp')?.checked === true;
    const warmupFirst = $('fc-warmup-first')?.checked !== false;
    const randomPassword = $('fc-random-password')?.checked === true;
    const password = $('fc-password')?.value || '';
    const rawList = $('fc-phone-otp-list')?.value || '';
    const autoPlus = $('fc-auto-plus')?.checked !== false;
    const accounts = parseBulkAccounts(rawList, autoPlus);
    const customNames = parseCustomNamesList($('fc-custom-names')?.value || '');
    const repeatCustomNames = $('fc-repeat-names')?.checked !== false;
    const genderMode = getSelectedGenderMode();
    return {
      proxyString,
      proxyScheme,
      autoStickySession,
      platform,
      browserProfileMode,
      loginConfirmMode,
      loginPassword,
      limitedMode,
      limitedResendOtp,
      warmupFirst,
      pauseAfterOtp: $('fc-pause-after-otp')?.checked === true,
      randomPassword,
      password,
      accounts,
      customNames,
      repeatCustomNames,
      genderMode
    };
  }

  let liveSyncTimer = null;
  async function syncLiveQueueNow({ showAddedToast = false } = {}) {
    if (!activeJobId) return null;
    try {
      const res = await apiPost('/fb-creator/update-live', {
        id: activeJobId,
        ...buildLiveJobUpdates()
      });
      if (showAddedToast && res?.ok && res.addedCount > 0 && window.toast) {
        window.toast(`➕ ${res.addedCount}টি নতুন নাম্বার রানিং কিউতে যোগ হয়েছে! (মোট: ${res.total})`);
      }
      return res;
    } catch {
      return null;
    }
  }

  function scheduleLiveQueueSync({ allowWhileRunning = false, showAddedToast = false } = {}) {
    if (!activeJobId) return;
    if (!isJobPaused && !allowWhileRunning) return;
    if (liveSyncTimer) clearTimeout(liveSyncTimer);
    liveSyncTimer = setTimeout(() => {
      if (!activeJobId) return;
      if (!isJobPaused && !allowWhileRunning) return;
      syncLiveQueueNow({ showAddedToast });
    }, 350);
  }

  function scheduleLivePausedSync() {
    scheduleLiveQueueSync({ allowWhileRunning: false });
  }

  function hideIpAutoPauseBanner() {
    const existing = document.getElementById('fc-ip-autopause-banner');
    if (existing) existing.remove();
  }

  function showIpAutoPauseBanner(reason, jobId, autoPausedType = '') {
    const isRoundPause = autoPausedType === 'round_complete';
    const isOtpPause = autoPausedType === 'otp_ready';
    const isInfoPause = isRoundPause || isOtpPause;
    let banner = document.getElementById('fc-ip-autopause-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'fc-ip-autopause-banner';
      document.body.appendChild(banner);
    }
    banner.style.cssText = [
      'position:fixed', 'top:48px', 'left:50%', 'transform:translateX(-50%)',
      'z-index:99999', 'width:min(540px, 92vw)',
      isOtpPause
        ? 'background:linear-gradient(135deg, rgba(24,24,42,0.97), rgba(68,48,14,0.97))'
        : (isRoundPause
            ? 'background:linear-gradient(135deg, rgba(15,23,42,0.97), rgba(30,58,138,0.97))'
            : 'background:linear-gradient(135deg, rgba(69,10,10,0.97), rgba(127,29,29,0.97))'),
      isOtpPause ? 'border:2px solid #fbbf24' : (isRoundPause ? 'border:2px solid #60a5fa' : 'border:2px solid #f87171'),
      'border-radius:14px', 'padding:14px 18px',
      isOtpPause
        ? 'box-shadow:0 16px 42px rgba(245,158,11,0.38)'
        : (isRoundPause
            ? 'box-shadow:0 16px 42px rgba(59,130,246,0.42)'
            : 'box-shadow:0 16px 42px rgba(239,68,68,0.48)'),
      'color:#fef2f2', 'display:flex', 'flex-direction:column', 'gap:8px'
    ].join(';');
    const cleanReason = escapeHtml(String(reason || (isOtpPause
      ? 'OTP কোড বক্সে বসানো হয়েছে — Continue বা Resume চাপুন।'
      : (isRoundPause
          ? 'রাউন্ড শেষ — Airplane Mode On/Off করে নতুন IP নিন।'
          : 'Direct IP blocked / rate limited by Facebook.'))));
    const titleText = isOtpPause
      ? '⏸️ OTP বসানো হয়েছে — Pause!'
      : (isRoundPause ? '⏸️ রাউন্ড শেষ — IP চেঞ্জ করে Resume চাপুন!' : '🚨 IP BLOCKED — Auto-Paused!');
    const titleColor = isOtpPause ? '#fde68a' : (isRoundPause ? '#93c5fd' : '#fecaca');
    const bodyNote = isOtpPause
      ? 'OTP কোড বক্সে লেখা হয়ে গেছে। চাইলে ব্রাউজারে ম্যানুয়ালি <b>Continue / Next</b> চাপুন — অথবা সরাসরি <b>Resume</b> চাপলে টুলস অটো সাবমিট করে বাকি কাজ (2FA / Pic / Sheet) শেষ করবে।'
      : (isRoundPause
          ? 'এই রাউন্ডের সব MuMu ডিভাইস শেষ হয়ে Clear Web করা আছে। এখন ফোনে Airplane Mode On/Off করে নতুন Hotspot IP নিন, তারপর <b>Resume</b> চাপুন।'
          : 'সব প্রি-OTP ব্রাউজার বন্ধ করে আনইউজড নাম্বারগুলো কিউতে সেভ রাখা হয়েছে। এখন নতুন IP / নেটওয়ার্ক কানেক্ট করে <b>Resume</b> চাপুন।');
    const subNoteColor = isOtpPause ? '#fde68a' : (isRoundPause ? '#bfdbfe' : '#fca5a5');
    const resumeLabel = isOtpPause
      ? '▶️ Continue / বাকি কাজ Resume করুন'
      : (isRoundPause ? '▶️ নতুন IP নিয়েছি — পরের রাউন্ড Resume করুন' : '▶️ IP চেঞ্জ করেছি — Resume করুন');
    banner.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
        <div style="font-size:15px;font-weight:800;color:${titleColor};">${titleText}</div>
        <button type="button" id="fc-ip-banner-dismiss" style="background:rgba(255,255,255,0.12);border:none;color:${titleColor};border-radius:6px;padding:2px 8px;cursor:pointer;font-size:12px;">✕</button>
      </div>
      <div style="font-size:12.5px;color:#fde68a;line-height:1.45;">
        ${isInfoPause ? 'স্ট্যাটাস' : 'কারণ'}: <b>${cleanReason}</b><br/>
        ${bodyNote}
      </div>
      <div style="display:flex;align-items:center;gap:10px;margin-top:2px;">
        <button type="button" id="fc-ip-banner-resume" style="background:#22c55e;color:#052e16;border:none;border-radius:8px;padding:8px 16px;font-weight:800;font-size:13px;cursor:pointer;">${resumeLabel}</button>
        <span style="font-size:11.5px;color:${subNoteColor};">(Sticky Bar দিয়েও সরাসরি Resume করতে পারবেন)</span>
      </div>
    `;
    const dismissBtn = document.getElementById('fc-ip-banner-dismiss');
    if (dismissBtn) dismissBtn.onclick = hideIpAutoPauseBanner;
    const resumeBtn = document.getElementById('fc-ip-banner-resume');
    if (resumeBtn) {
      resumeBtn.onclick = async () => {
        if (!jobId) return;
        resumeBtn.disabled = true;
        resumeBtn.textContent = '⏳ Resuming...';
        try {
          await fetch(`${API_BASE}/fb-creator/resume`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: jobId, ...buildLiveJobUpdates() })
          });
          hideIpAutoPauseBanner();
        } catch {
          resumeBtn.disabled = false;
          resumeBtn.textContent = resumeLabel;
        }
      };
    }
  }

  function setStatusBadge(text, type = 'ready') {
    const badge = $('fc-status-badge');
    if (!badge) return;
    badge.textContent = text;
    if (type === 'running') {
      badge.style.background = 'rgba(245,158,11,0.18)';
      badge.style.color = '#fbbf24';
    } else if (type === 'paused') {
      badge.style.background = 'rgba(245,158,11,0.22)';
      badge.style.color = '#fde047';
    } else if (type === 'completed') {
      badge.style.background = 'rgba(16,185,129,0.18)';
      badge.style.color = '#34d399';
    } else if (type === 'failed') {
      badge.style.background = 'rgba(244,63,94,0.18)';
      badge.style.color = '#f87171';
    } else {
      badge.style.background = 'rgba(59,130,246,0.15)';
      badge.style.color = '#60a5fa';
    }
  }

  function getSelectedBrowserProfileMode() {
    return $('fc-browser-mode-fresh')?.checked ? 'fresh' : 'guest';
  }

  async function startFbCreator() {
    const proxyString = $('fc-proxy-string')?.value.trim() || '';
    const proxyScheme = $('fc-proxy-scheme')?.value || 'http';
    const platform = $('fc-platform')?.value || 'Windows';
    const browserProfileMode = getSelectedBrowserProfileMode();
    const pauseAfterOtp = $('fc-pause-after-otp')?.checked === true;
    const loginConfirmMode = $('fc-login-confirm-mode')?.checked === true;
    const loginPassword = $('fc-login-password')?.value.trim() || $('fc-password')?.value.trim() || 'Jahid@7';
    const limitedMode = $('fc-limited-mode')?.checked === true;
    const limitedResendOtp = $('fc-limited-resend-otp')?.checked === true;
    const mumuMode = $('fc-mumu-mode')?.checked === true;
    const realPhoneMode = $('fc-real-phone-mode')?.checked === true;
    const mumuDeviceCount = Math.max(1, Math.round(Number($('fc-mumu-count')?.value) || 5));
    const folder = $('fc-folder')?.value.trim() || 'General';
    const alwaysRandomUa = $('fc-always-random-ua')?.checked !== false;
    const autoFill = $('fc-auto-fill')?.checked !== false;
    const warmupFirst = $('fc-warmup-first')?.checked !== false;
    const password = $('fc-password')?.value || '';
    const rawListBefore = $('fc-phone-otp-list')?.value || '';
    if (rawListBefore.trim() && $('fc-auto-filter')?.checked !== false) {
      applySmartNumberFilter({ reason: 'start', quietIfClean: true });
    }
    const rawList = $('fc-phone-otp-list')?.value || '';
    const autoPlus = $('fc-auto-plus')?.checked !== false;
    const parallel = Math.min(10, Math.max(1, Math.round(Number($('fc-parallel')?.value) || 1)));

    const auto2fa = getSelectedAuto2fa();
    const sheetUrl = $('fc-sheet-url')?.value.trim() || '';
    const autoProfilePic = $('fc-auto-pic')?.checked !== false;
    const profilePicFolder = $('fc-pic-folder')?.value.trim() || '';
    const aiPicFallback = $('fc-ai-pic-fallback')?.checked !== false;
    const accounts = parseBulkAccounts(rawList, autoPlus);
    const filterOnlyMode = $('fc-filter-only-mode')?.checked === true;

    if (loginConfirmMode && !accounts.some(a => a && a.phone)) {
      if (window.toast) window.toast('⚠️ Login & Confirm Mode-এ চালানোর জন্য Step 2 লিস্টে অন্তত ১টি Number|OTP বা Number OTP দিন!', true);
      $('fc-phone-otp-list')?.focus();
      return;
    }

    if (filterOnlyMode && !accounts.length) {
      if (window.toast) window.toast('⚠️ Live Number Filter Mode-এ চালানোর জন্য অন্তত ১টি নাম্বার দিন!', true);
      $('fc-phone-otp-list')?.focus();
      return;
    }
    if (rawListBefore.trim() && !accounts.length) {
      if (window.toast) window.toast('⚠️ ফিল্টারের পর কোনো ভ্যালিড/নতুন নাম্বার বাকি নেই! পুরনো নাম্বার রি-ট্রাই করতে চাইলে Report Clear করুন।', true);
      $('fc-phone-otp-list')?.focus();
      return;
    }

    if (proxyString) {
      const check = parseProxyListPreview(proxyString, proxyScheme);
      if (check.error) {
        if (window.toast) window.toast('Invalid proxy: ' + check.error, true);
        $('fc-proxy-string')?.focus();
        return;
      }
    }

    const startBtn = $('btn-start-fb-creator');
    const pauseBtn = $('btn-pause-fb-creator');
    const cancelBtn = $('btn-cancel-fb-creator');
    if (startBtn) {
      startBtn.disabled = true;
      startBtn.textContent = filterOnlyMode
        ? `Filtering (${accounts.length} number${accounts.length > 1 ? 's' : ''})...`
        : (loginConfirmMode
            ? `Running Login & Confirm (${accounts.length || 1} account${accounts.length > 1 ? 's' : ''})...`
            : ((mumuMode && realPhoneMode)
                ? `Running MuMu + Phone (${accounts.length || 1} account${accounts.length > 1 ? 's' : ''})...`
                : (realPhoneMode
                    ? `Running Real Phone (${accounts.length || 1} account${accounts.length > 1 ? 's' : ''})...`
                    : (mumuMode
                        ? `Running MuMu Player (${accounts.length || 1} account${accounts.length > 1 ? 's' : ''})...`
                        : `Running (${accounts.length || 1} account${accounts.length > 1 ? 's' : ''})...`))));
    }
    if (pauseBtn) {
      isJobPaused = false;
      pauseBtn.disabled = false;
      pauseBtn.textContent = '⏸️ Pause';
      pauseBtn.style.color = '#fbbf24';
      pauseBtn.style.borderColor = 'rgba(251,191,36,0.45)';
      pauseBtn.classList.remove('hidden');
    }
    if (cancelBtn) {
      cancelBtn.disabled = false;
      cancelBtn.textContent = 'Cancel';
      cancelBtn.classList.remove('hidden');
    }
    clearedLogOffset = 0;
    lastPolledLogCount = 0;
    if ($('fc-live-logs')) $('fc-live-logs').innerHTML = '';
    setStatusBadge('Running', 'running');
    appendLog(filterOnlyMode
      ? `[System] Starting Live Number Filter Mode for ${accounts.length} number(s) [Parallel: ${parallel}] → facebook.com/reg/?entry_point=login...`
      : (loginConfirmMode
          ? `[System] Starting Login & Confirm Mode for ${accounts.length || 1} account(s) [facebook.com/login/ | ${browserProfileMode === 'fresh' ? 'Fresh Mode' : 'Guest Mode'} | Parallel: ${parallel}]...`
          : ((mumuMode && realPhoneMode)
              ? `[System] Starting Combined MuMu (${mumuDeviceCount}) + Real Android Phone Mode for ${accounts.length || 1} account(s)...`
              : (realPhoneMode
                  ? `[System] Starting Real Android Phone (ADB) Mode for ${accounts.length || 1} account(s)...`
                  : (mumuMode
                      ? `[System] Starting MuMu Player ID Create Mode for ${accounts.length || 1} account(s) [Devices: ${mumuDeviceCount}]...`
                      : `[System] Starting FB Creator for ${accounts.length || 1} account(s) [${limitedMode ? 'Limited Mobile' : platform} | ${browserProfileMode === 'fresh' ? 'Fresh Mode' : 'Guest Mode'} | Parallel: ${parallel}]...`)))));

    try {
      const payload = {
        proxyString,
        proxyScheme,
        autoStickySession: $('fc-sticky-session')?.checked !== false,
        platform,
        browserProfileMode,
        pauseAfterOtp,
        loginConfirmMode,
        loginPassword,
        limitedMode,
        limitedResendOtp,
        mumuMode,
        mumuApp: $('fc-mumu-app')?.value === 'fb_lite' ? 'fb_lite' : 'fbx',
        mumuPauseAfterRound: $('fc-mumu-pause-round')?.checked === true,
        realPhoneMode,
        realPhoneApp: ['fbx', 'fb_lite', 'fb_lite_phone_id'].includes($('fc-real-phone-app')?.value)
          ? $('fc-real-phone-app').value
          : 'fb_lite_phone_id',
        mumuDeviceCount,
        filterOnlyMode,
        alwaysRandomUa,
        customUserAgent: $('fc-ua-preview')?.value || '',
        folder,
        autoFill,
        warmupFirst,
        accounts: accounts.length ? accounts : [{ phone: '', otp: '' }],
        parallel,
        screenBounds: {
          x: Math.round(window.screen?.availLeft || 0),
          y: Math.round(window.screen?.availTop || 0),
          width: Math.round(window.screen?.availWidth || window.screen?.width || 1366),
          height: Math.round(window.screen?.availHeight || window.screen?.height || 728)
        },
        password,
        randomPassword: $('fc-random-password')?.checked === true,
        auto2fa,
        autoExport: true,
        sheetUrl,
        autoProfilePic,
        profilePicFolder,
        aiPicFallback,
        autoCreatePage: $('fc-auto-create-page')?.checked === true,
        customNames: parseCustomNamesList($('fc-custom-names')?.value || ''),
        repeatCustomNames: $('fc-repeat-names')?.checked !== false,
        genderMode: getSelectedGenderMode()
      };
      lastReportSettledCount = 0;
      consumedItemIndices.clear();
      sessionUsedCount = 0;
      const res = await apiPost('/fb-creator/start', payload);

      if (!res.ok || !res.jobId) {
        throw new Error(res.error || 'Failed to launch FB Creator');
      }

      activeJobId = res.jobId;
      window.fsApp?.floatingControl?.('show').catch?.(() => {});
      startPolling(activeJobId);
    } catch (err) {
      if (startBtn) {
        startBtn.disabled = false;
        startBtn.textContent = $('fc-filter-only-mode')?.checked === true
          ? '🔍 Launch Live Number Filter'
          : ($('fc-login-confirm-mode')?.checked === true
              ? '🔐 Start Login & Confirm (Export / Checkpoint Sheet)'
              : '🚀 Launch Chrome & Create FB Account');
      }
      pauseBtn?.classList.add('hidden');
      cancelBtn?.classList.add('hidden');
      isJobPaused = false;
      setStatusBadge('Failed', 'failed');
      appendLog('❌ ' + err.message);
      if (window.toast) window.toast(err.message, true);
    }
  }

  function removeConsumedNumbersFromList(job) {
    const ta = $('fc-phone-otp-list');
    if (!ta || !job || !Array.isArray(job.items)) return;

    const newlyUsed = [];
    for (const it of job.items) {
      if (!it || !it.phone) continue;
      if (!['running', 'completed', 'failed'].includes(it.state)) continue;
      if (consumedItemIndices.has(it.index)) continue;
      consumedItemIndices.add(it.index);
      newlyUsed.push(it);
    }
    if (!newlyUsed.length) return;

    const autoPlus = $('fc-auto-plus')?.checked !== false;
    const normalizeDigits = (v) => String(v || '').replace(/[^\d]/g, '');
    const lines = String(ta.value || '').split(/\r?\n/);
    let changed = false;

    for (const it of newlyUsed) {
      const targetDigits = normalizeDigits(it.phone);
      const targetOtp = String(it.otp || '').trim();
      if (!targetDigits) continue;

      let matchIdx = -1;
      for (let i = 0; i < lines.length; i++) {
        const parsed = parseSingleLine(lines[i], autoPlus);
        if (!parsed) continue;
        const lineDigits = normalizeDigits(parsed.phone);
        if (lineDigits === targetDigits && (!targetOtp || parsed.otp === targetOtp)) {
          matchIdx = i;
          break;
        }
      }
      if (matchIdx === -1) {
        matchIdx = lines.findIndex(ln => {
          const parsed = parseSingleLine(ln, autoPlus);
          return parsed && normalizeDigits(parsed.phone) === targetDigits;
        });
      }
      if (matchIdx !== -1) {
        lines.splice(matchIdx, 1);
        sessionUsedCount++;
        changed = true;
      }
    }

    if (changed) {
      const prevScroll = ta.scrollTop;
      const nextVal = lines.join('\n').replace(/^\n+/, '');
      ta.value = nextVal;
      ta.scrollTop = prevScroll;
      try { localStorage.setItem(STORAGE_KEYS.phoneOtpList, nextVal); } catch {}
      updateCredPreview();
    }
  }

  function startPolling(jobId) {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      try {
        const res = window.api
          ? await window.api.get(`/fb-creator/status?id=${encodeURIComponent(jobId)}`)
          : await fetch(`/api/fb-creator/status?id=${encodeURIComponent(jobId)}`).then(r => r.json());
        if (!res.ok || !res.job) return;
        const job = res.job;

        removeConsumedNumbersFromList(job);

        if (Array.isArray(job.logs)) {
          lastPolledLogCount = job.logs.length;
          if ($('fc-live-logs')) {
            $('fc-live-logs').innerHTML = '';
            job.logs.slice(clearedLogOffset).forEach(appendLog);
          }
        }
        renderSessionInfo(job);

        if (job.userAgent && $('fc-ua-preview')) {
          $('fc-ua-preview').value = job.userAgent;
        }
        const liveMode = job.payload?.browserProfileMode;
        if (liveMode === 'fresh' || liveMode === 'guest') {
          const targetRadio = $(liveMode === 'fresh' ? 'fc-browser-mode-fresh' : 'fc-browser-mode-guest');
          if (targetRadio && !targetRadio.checked) {
            targetRadio.checked = true;
            try { localStorage.setItem(STORAGE_KEYS.browserProfileMode, liveMode); } catch {}
          }
        }

        const settledCount = Number(job.completed || 0) + Number(job.failed || 0);
        if (settledCount !== lastReportSettledCount) {
          lastReportSettledCount = settledCount;
          loadFcReports().catch(() => {});
        }

        if (job.state === 'stopping' || job.stopRequested) {
          hideIpAutoPauseBanner();
          setStatusBadge('Stopping...', 'running');
          const pauseBtn = $('btn-pause-fb-creator');
          const cancelBtn = $('btn-cancel-fb-creator');
          if (pauseBtn) pauseBtn.disabled = true;
          if (cancelBtn) {
            cancelBtn.disabled = true;
            cancelBtn.textContent = '⏳ Finishing Active...';
          }
        } else if (job.state === 'paused' || job.paused) {
          isJobPaused = true;
          const isAutoIpPaused = !!job.autoPausedReason;
          const autoPausedType = job.autoPausedType || '';
          const isRoundPause = autoPausedType === 'round_complete';
          const isOtpPause = autoPausedType === 'otp_ready';
          setStatusBadge(isOtpPause ? 'OTP Ready · Paused' : (isRoundPause ? 'Round Paused' : (isAutoIpPaused ? 'Auto-Paused' : 'Paused')), 'paused');
          if (isAutoIpPaused && !wasAutoPausedToastShown) {
            wasAutoPausedToastShown = true;
            const shortMsg = String(job.autoPausedReason || '').slice(0, 95);
            if (isRoundPause || isOtpPause) {
              if (window.toast) window.toast(`⏸️ ${shortMsg}`, false);
              showIpAutoPauseBanner(job.autoPausedReason, activeJobId, autoPausedType);
            } else {
              if (window.toast) window.toast(`🚨 IP Blocked — Auto-Paused! (${shortMsg})`, true);
              showIpAutoPauseBanner(job.autoPausedReason, activeJobId, autoPausedType);
              window.fsApp?.floatingControl?.('ip-alert')?.catch?.(() => {});
            }
          }
          const pauseBtn = $('btn-pause-fb-creator');
          if (pauseBtn) {
            pauseBtn.disabled = false;
            pauseBtn.textContent = '▶️ Resume';
            pauseBtn.style.color = '#4ade80';
            pauseBtn.style.borderColor = 'rgba(74,222,128,0.45)';
          }
        } else if (job.state === 'running') {
          isJobPaused = false;
          wasAutoPausedToastShown = false;
          hideIpAutoPauseBanner();
          setStatusBadge('Running', 'running');
          const pauseBtn = $('btn-pause-fb-creator');
          if (pauseBtn) {
            pauseBtn.disabled = false;
            pauseBtn.textContent = '⏸️ Pause';
            pauseBtn.style.color = '#fbbf24';
            pauseBtn.style.borderColor = 'rgba(251,191,36,0.45)';
          }
        }

        if (['completed', 'failed', 'cancelled'].includes(job.state)) {
          hideIpAutoPauseBanner();
          clearInterval(pollTimer);
          pollTimer = null;
          activeJobId = null;
          isJobPaused = false;
          wasAutoPausedToastShown = false;

          const startBtn = $('btn-start-fb-creator');
          const pauseBtn = $('btn-pause-fb-creator');
          const cancelBtn = $('btn-cancel-fb-creator');
          if (startBtn) {
            startBtn.disabled = false;
            startBtn.textContent = $('fc-filter-only-mode')?.checked === true
              ? '🔍 Launch Live Number Filter'
              : ($('fc-login-confirm-mode')?.checked === true
                  ? '🔐 Start Login & Confirm (Export / Checkpoint Sheet)'
                  : ($('fc-mumu-mode')?.checked === true
                      ? '📱 Launch MuMu Player & Create FB Account'
                      : '🚀 Launch Chrome & Create FB Account'));
          }
          if (pauseBtn) {
            pauseBtn.disabled = false;
            pauseBtn.textContent = '⏸️ Pause';
            pauseBtn.classList.add('hidden');
          }
          if (cancelBtn) {
            cancelBtn.disabled = false;
            cancelBtn.textContent = 'Cancel';
            cancelBtn.classList.add('hidden');
          }

          if (job.state === 'completed') {
            setStatusBadge('Completed', 'completed');
            if (window.toast) window.toast(`FB Creator finished: ${job.completed}/${job.total} completed!`);
          } else if (job.state === 'cancelled') {
            setStatusBadge('Cancelled', 'failed');
            if (window.toast) window.toast(`Queue stopped cleanly (${job.completed} completed).`);
          } else {
            setStatusBadge('Failed', 'failed');
            if (window.toast) window.toast(job.error || 'Launch failed', true);
          }

          loadFcReports().catch(() => {});
          if (window.refreshProfiles) window.refreshProfiles().catch(() => {});
          setTimeout(() => { window.fsApp?.floatingControl?.('hide').catch?.(() => {}); }, 2500);
        }
      } catch {}
    }, 1000);
  }

  async function togglePauseFbCreator() {
    if (!activeJobId) return;
    const pauseBtn = $('btn-pause-fb-creator');
    if (pauseBtn) pauseBtn.disabled = true;
    const targetAction = isJobPaused ? 'resume' : 'pause';
    try {
      const reqPayload = targetAction === 'resume'
        ? { id: activeJobId, ...buildLiveJobUpdates() }
        : { id: activeJobId };
      const res = await apiPost(`/fb-creator/${targetAction}`, reqPayload);
      if (res?.ok) {
        isJobPaused = targetAction === 'pause';
        if (isJobPaused) {
          setStatusBadge('Paused', 'paused');
          if (pauseBtn) {
            pauseBtn.textContent = '▶️ Resume';
            pauseBtn.style.color = '#4ade80';
            pauseBtn.style.borderColor = 'rgba(74,222,128,0.45)';
          }
        } else {
          setStatusBadge('Running', 'running');
          if (pauseBtn) {
            pauseBtn.textContent = '⏸️ Pause';
            pauseBtn.style.color = '#fbbf24';
            pauseBtn.style.borderColor = 'rgba(251,191,36,0.45)';
          }
        }
      }
    } catch {}
    if (pauseBtn) pauseBtn.disabled = false;
  }

  async function cancelFbCreator() {
    if (!activeJobId) return;
    const cancelBtn = $('btn-cancel-fb-creator');
    if (cancelBtn) {
      cancelBtn.disabled = true;
      cancelBtn.textContent = '⏳ Finishing Active...';
    }
    try {
      if (window.api) await window.api.post('/fb-creator/cancel', { id: activeJobId });
      else {
        await fetch('/api/fb-creator/cancel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: activeJobId })
        });
      }
      setStatusBadge('Stopping...', 'running');
      appendLog('[System] Cancel requested — stopping queue; active browser(s) will finish cleanly.');
    } catch {
      if (cancelBtn) {
        cancelBtn.disabled = false;
        cancelBtn.textContent = 'Cancel';
      }
    }
  }

  function setSheetStatus(msg, isError = false, isSuccess = false) {
    const el = $('fc-sheet-status');
    if (!el) return;
    el.textContent = msg;
    el.style.color = isError ? '#f87171' : (isSuccess ? '#4ade80' : 'var(--muted)');
  }

  async function showAppsScriptModal() {
    const modal = $('apps-script-modal');
    const codeBox = $('apps-script-code-box');
    if (!modal || !codeBox) return;
    try {
      const res = await apiGet('/fb-creator/apps-script');
      if (!res?.ok || !res.code) throw new Error(res?.error || 'Could not load Apps Script code');
      codeBox.value = res.code;
      modal.classList.remove('hidden');
      if (res.csvPath) {
        setSheetStatus(`Local CSV backup: ${res.csvPath}`);
      }
    } catch (err) {
      setSheetStatus(`❌ ${err.message}`, true);
      if (window.toast) window.toast(err.message, true);
    }
  }

  async function testSheetConnection() {
    const sheetUrl = $('fc-sheet-url')?.value.trim() || '';
    if (!sheetUrl) {
      setSheetStatus('⚠️ আগে Google Apps Script Web App URL দিন।', true);
      $('fc-sheet-url')?.focus();
      return;
    }
    const btn = $('btn-test-sheet');
    if (btn) btn.disabled = true;
    setSheetStatus('⏳ Google Sheet সংযোগ টেস্ট করা হচ্ছে...');
    try {
      const res = await apiPost('/fb-creator/test-sheet', { sheetUrl });
      if (!res?.ok) throw new Error(res?.error || 'Test failed');
      setSheetStatus(`✅ ${res.status || 'Google Sheet সংযোগ সফল! Apps Script চালু আছে।'}`, false, true);
      if (window.toast) window.toast('Google Sheet connected!');
    } catch (err) {
      setSheetStatus(`❌ ${err.message}`, true);
      if (window.toast) window.toast(err.message, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function syncSavedAccountsToSheet() {
    const sheetUrl = $('fc-sheet-url')?.value.trim() || '';
    if (!sheetUrl) {
      setSheetStatus('⚠️ আগে Google Apps Script Web App URL দিন।', true);
      $('fc-sheet-url')?.focus();
      return;
    }
    const btn = $('btn-sync-sheet');
    if (btn) btn.disabled = true;
    setSheetStatus('⏳ অ্যাকাউন্ট ও Checkpoint / Number Problem রিপোর্ট Google Sheet-এ পাঠানো হচ্ছে...');
    try {
      const res = await apiPost('/fb-creator/sync-sheet', { sheetUrl });
      if (res?.error) throw new Error(res.error);
      const totalFailSync = (res?.failed || 0) + (res?.reportFailed || 0);
      const repSummary = `Checkpoint Id: ${res?.checkpointSynced || 0}, Failed Number: ${res?.numberProblemSynced || 0}`;
      if (totalFailSync > 0) {
        setSheetStatus(`⚠️ Accounts: ${res.synced || 0}, Reports: ${res.reportSynced || 0} (${repSummary}), Failed: ${totalFailSync} → ${res.lastError || 'Check Apps Script New Version'}`, true);
        if (window.toast) window.toast(res.lastError || 'Sync partial failed', true);
      } else {
        setSheetStatus(`✅ Synced → Accounts: ${res.synced || 0} | Reports: ${res.reportSynced || 0} (${repSummary})`, false, true);
        if (window.toast) window.toast(`Synced ${res.synced || 0} account(s) & ${res.reportSynced || 0} report(s)!`);
      }
    } catch (err) {
      setSheetStatus(`❌ ${err.message}`, true);
      if (window.toast) window.toast(err.message, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function refreshPicFolderPreview() {
    const preview = $('fc-pic-folder-preview');
    if (!preview) return;
    const folderPath = $('fc-pic-folder')?.value.trim() || '';
    const autoPic = $('fc-auto-pic')?.checked !== false;
    const aiFallback = $('fc-ai-pic-fallback')?.checked !== false;

    if (!autoPic || (!folderPath && !aiFallback)) {
      preview.style.color = 'var(--muted)';
      preview.textContent = '⏭️ Profile Pic স্কিপ করা হবে — অ্যাকাউন্ট তৈরি শেষেই ব্রাউজার অটো ক্লোজ হবে।';
      return;
    }
    if (!folderPath) {
      preview.style.color = '#93c5fd';
      preview.textContent = '🤖 ফোল্ডার সিলেক্ট নেই — ব্যাকআপ AI পোর্ট্রেট আপলোড করবে।';
      return;
    }

    try {
      const res = await apiPost('/fb-creator/pic-folder-info', { folderPath });
      if (!res?.exists) {
        preview.style.color = '#f87171';
        preview.textContent = `❌ Folder not found: ${res?.folderPath || folderPath}`;
        return;
      }
      if (res.count > 0) {
        preview.style.color = '#4ade80';
        preview.textContent = `✅ ${res.count}টি ছবি রেডি আছে (ব্যবহৃত: ${res.usedCount || 0}টি → used/ ফোল্ডারে)`;
      } else {
        preview.style.color = aiFallback ? '#fbbf24' : '#f87171';
        preview.textContent = aiFallback
          ? `⚠️ ফোল্ডারে নতুন ছবি নেই (ব্যবহৃত: ${res.usedCount || 0}) — AI ব্যাকআপ ব্যবহার করবে।`
          : `⚠️ ফোল্ডারে কোনো ছবি নেই! নতুন ছবি রাখুন অথবা AI ব্যাকআপ অন করুন।`;
      }
    } catch {
      preview.style.color = 'var(--muted)';
      preview.textContent = `Selected folder: ${folderPath}`;
    }
  }

  async function browsePicFolder() {
    if (!window.fsApp?.pickFolder) {
      if (window.toast) window.toast('Desktop Electron app needed for Browse dialog — type or paste folder path.', true);
      $('fc-pic-folder')?.focus();
      return;
    }
    const picked = await window.fsApp.pickFolder();
    if (picked && $('fc-pic-folder')) {
      $('fc-pic-folder').value = picked;
      try { localStorage.setItem(STORAGE_KEYS.picFolder, picked); } catch {}
      if ($('fc-auto-pic') && !$('fc-auto-pic').checked) {
        $('fc-auto-pic').checked = true;
        try { localStorage.setItem(STORAGE_KEYS.autoPic, 'true'); } catch {}
      }
      refreshPicFolderPreview();
    }
  }

  function getSelectedAuto2fa() {
    if ($('fc-creator-mode')) return $('fc-creator-mode').value !== 'no_2fa';
    return $('fc-auto-2fa')?.checked !== false;
  }

  function updateCreatorModeHint() {
    const hint = $('fc-mode-hint');
    if (!hint) return;
    const isWith2fa = getSelectedAuto2fa();
    const withPage = $('fc-auto-create-page')?.checked === true;
    const pageStep = withPage ? ' → 📄 Random Page' : '';
    hint.style.color = isWith2fa ? '#93c5fd' : '#fbbf24';
    hint.textContent = isWith2fa
      ? `Flow: Signup → OTP → 2FA (Accounts Center) → Profile Pic${pageStep} → Sheet (with Page Status) → Auto Close`
      : `Flow: Signup → OTP → সরাসরি Profile Pic (2FA স্কিপ)${pageStep} → Sheet (with Page Status) → Auto Close`;
  }

  async function runManual2faForItem(btn) {
    const profileName = btn.getAttribute('data-run-2fa-profile');
    if (!profileName) return;
    const phone = btn.getAttribute('data-phone') || '';
    const sheetUrl = $('fc-sheet-url')?.value.trim() || '';
    const password = $('fc-password')?.value || '';
    const auto2fa = getSelectedAuto2fa();
    const autoProfilePic = $('fc-auto-pic')?.checked !== false;
    const profilePicFolder = $('fc-pic-folder')?.value.trim() || '';
    const aiPicFallback = $('fc-ai-pic-fallback')?.checked !== false;

    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = auto2fa ? '⏳ Running 2FA...' : '⏳ Pic & Sheet...';
    appendLog(`[${profileName}] ${auto2fa ? '🔐 Manual 2FA & Live Sheet sync started...' : '⚡ Manual Profile Pic & Sheet sync (No 2FA) started...'}`);
    try {
      const res = await apiPost('/fb-creator/run-2fa', {
        profileName,
        sheetUrl,
        password,
        phone,
        auto2fa,
        autoProfilePic,
        profilePicFolder,
        aiPicFallback,
        autoCreatePage: $('fc-auto-create-page')?.checked === true
      });
      if (Array.isArray(res?.logs)) {
        res.logs.forEach(appendLog);
      }
      if (!res?.ok) throw new Error(res?.error || '2FA setup failed');
      appendLog(`[${profileName}] ✅ UID: ${res.uid || 'N/A'} | 2FA: ${res.twoFactor || 'N/A'} | Sheet: ${res.sheetResult?.ok ? 'Synced' : 'Local CSV'}`);
      if (window.toast) window.toast(`2FA & Export done for ${profileName}!`);
      if (window.refreshProfiles) window.refreshProfiles().catch(() => {});
    } catch (err) {
      appendLog(`[${profileName}] ❌ 2FA Error: ${err.message}`);
      if (window.toast) window.toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  }

  async function loadFcFolders() {
    const sel = $('fc-folder');
    if (!sel) return;
    try {
      const res = await apiGet('/folders');
      const items = Array.isArray(res?.folders) ? res.folders : [];
      const names = items.map(it => (typeof it === 'string' ? it : it.name)).filter(Boolean);
      if (!names.includes('General')) names.unshift('General');

      let savedFolder = '';
      try { savedFolder = localStorage.getItem(STORAGE_KEYS.folder) || ''; } catch {}
      const wanted = sel.value || savedFolder || 'General';

      sel.innerHTML = names.map(f => `<option value="${escapeHtml(f)}">📁 ${escapeHtml(f)}</option>`).join('');
      sel.value = names.includes(wanted) ? wanted : 'General';
    } catch {}
  }

  function isValidNumberReport(r) {
    return Boolean(r && (r.status === 'valid' || r.category === 'valid_number'));
  }

  function isCheckpointReport(r) {
    if (!r || r.status === 'success' || isValidNumberReport(r)) return false;
    if (r.category) return r.category === 'checkpoint';
    const text = `${r.stage || ''} ${r.reason || ''}`.toLowerCase();
    return text.includes('checkpoint') ||
      text.includes("confirm you're human") ||
      text.includes('captcha') ||
      text.includes('suspended') ||
      text.includes('disabled') ||
      text.includes('locked');
  }

  function isNumberProblemReport(r) {
    if (!r || r.status === 'success' || isValidNumberReport(r)) return false;
    if (isCheckpointReport(r)) return false;
    const stage = String(r.stage || '').toLowerCase();
    const reason = String(r.reason || '').toLowerCase();
    const text = `${stage} ${reason}`;
    const isReusableOverride =
      text.includes('rate limit') ||
      text.includes('we limit how often') ||
      text.includes('timed out') ||
      text.includes('could not find submit') ||
      text.includes('not found on signup form') ||
      text.includes('agree to facebook') ||
      text.includes('stuck on confirmemail') ||
      text.includes('did not complete confirmation');
    if (isReusableOverride) return false;
    if (r.category === 'number_problem') {
      return true;
    } else if (r.category) {
      return false;
    }
    return stage.includes('number rejected') ||
      stage.includes('otp invalid') ||
      stage.includes('account confirmation') ||
      text.includes('number rejected') ||
      text.includes('recently used') ||
      text.includes('different account') ||
      text.includes('already in use') ||
      text.includes('already registered') ||
      text.includes('already an account') ||
      text.includes('associated with') ||
      text.includes('silent rejection') ||
      text.includes('no_cookie') ||
      text.includes('rejected by facebook') ||
      text.includes('valid mobile') ||
      text.includes('valid phone') ||
      text.includes('invalid mobile') ||
      text.includes('invalid phone') ||
      text.includes('invalid number') ||
      text.includes('invalid code') ||
      text.includes('invalid confirmation') ||
      text.includes('incorrect code') ||
      text.includes('incorrect confirmation') ||
      text.includes("doesn't match") ||
      text.includes('expired');
  }

  function isCreatedSuccessReport(r) {
    if (!r) return false;
    if (r.status === 'success') return true;
    return r.status === 'partial' && /^\d{6,22}$/.test(String(r.uid || '').trim());
  }

  function isReusableReport(r, settledDigits = null) {
    if (!r) return false;
    if (isCreatedSuccessReport(r) || isCheckpointReport(r) || isNumberProblemReport(r)) return false;
    const d = normalizePhoneDigits(r.number);
    if (!d || d.length < 8) return false;
    const bad = settledDigits || getKnownSettledPhoneDigits();
    if (bad.has(d)) return false;
    return true;
  }

  function getFilteredReports() {
    const filter = $('fc-report-filter')?.value || 'all';
    if (filter === 'reusable') {
      const settled = getKnownSettledPhoneDigits();
      const seen = new Set();
      return cachedReports.filter((r) => {
        if (!isReusableReport(r, settled)) return false;
        const d = normalizePhoneDigits(r.number);
        if (seen.has(d)) return false;
        seen.add(d);
        return true;
      });
    }
    if (filter === 'valid_number') {
      return cachedReports.filter(isValidNumberReport);
    }
    if (filter === 'checkpoint') {
      return cachedReports.filter(isCheckpointReport);
    }
    if (filter === 'number_problem') {
      return cachedReports.filter(isNumberProblemReport);
    }
    if (filter === 'failed') {
      return cachedReports.filter(r => !isCreatedSuccessReport(r) && !isValidNumberReport(r));
    }
    if (filter === 'success') {
      return cachedReports.filter(isCreatedSuccessReport);
    }
    return cachedReports;
  }

  function renderFcReports() {
    const listEl = $('fc-report-list');
    const summaryEl = $('fc-report-summary');
    if (!listEl) return;

    const total = cachedReports.length;
    const okCount = cachedReports.filter(isCreatedSuccessReport).length;
    const validCount = cachedReports.filter(isValidNumberReport).length;
    const cpCount = cachedReports.filter(isCheckpointReport).length;
    const numProbCount = cachedReports.filter(isNumberProblemReport).length;
    const settled = getKnownSettledPhoneDigits();
    const reusableSeen = new Set();
    let reusableCount = 0;
    for (const r of cachedReports) {
      if (!isReusableReport(r, settled)) continue;
      const d = normalizePhoneDigits(r.number);
      if (!reusableSeen.has(d)) {
        reusableSeen.add(d);
        reusableCount++;
      }
    }
    const failCount = cachedReports.filter(r => r.status === 'failed' || r.status === 'cancelled').length;
    const activeFilter = $('fc-report-filter')?.value || 'all';

    if (summaryEl) {
      const pill = (key, label, color) => {
        const isActive = activeFilter === key;
        const border = isActive ? `border:1px solid ${color};background:rgba(255,255,255,0.08);` : 'border:1px solid transparent;';
        return `<span data-report-filter="${key}" style="cursor:pointer;color:${color};padding:1px 6px;border-radius:5px;${border}" title="Click to filter: ${label}">${label}</span>`;
      };
      summaryEl.innerHTML = [
        pill('all', `Total: <b>${total}</b>`, '#e2e8f0'),
        pill('success', `✅ Success: ${okCount}`, '#4ade80'),
        pill('reusable', `♻️ Reusable: ${reusableCount}`, '#22d3ee'),
        pill('valid_number', `🟢 Valid: ${validCount}`, '#38bdf8'),
        pill('checkpoint', `⛔ Checkpoint: ${cpCount}`, '#fb923c'),
        pill('number_problem', `📵 Number Prob: ${numProbCount}`, '#fbbf24'),
        pill('failed', `❌ Failed: ${failCount}`, '#f87171')
      ].join(' · ');
    }

    const visible = getFilteredReports();
    if (!visible.length) {
      listEl.innerHTML = `<div style="color:#64748b;padding:10px;">${total ? 'No entries match selected filter.' : 'কোনো রিপোর্ট নেই। নাম্বার ফেইল হলে বা অ্যাকাউন্ট তৈরি হলে তার কারণসহ এখানে সেভ থাকবে।'}</div>`;
      return;
    }

    listEl.innerHTML = visible.map(r => {
      const isValidRep = isValidNumberReport(r);
      const badgeColor = r.status === 'success'
        ? '#4ade80'
        : (isValidRep ? '#38bdf8' : (r.status === 'partial' ? '#fbbf24' : '#f87171'));
      const badgeBg = r.status === 'success'
        ? 'rgba(16,185,129,0.14)'
        : (isValidRep ? 'rgba(56,189,248,0.14)' : (r.status === 'partial' ? 'rgba(245,158,11,0.14)' : 'rgba(244,63,94,0.14)'));
      const badgeLabel = r.status === 'success'
        ? '✅ Success'
        : (isValidRep ? '🟢 Valid' : (r.status === 'partial' ? '⚠️ Partial' : (r.status === 'cancelled' ? '⏹️ Cancelled' : '❌ Failed')));

      return `<div style="padding:7px 8px;border-bottom:1px solid rgba(255,255,255,0.06);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:3px;flex-wrap:wrap;">
          <div>
            <b style="color:#e2e8f0;">${escapeHtml(r.number || 'No Number')}</b>
            ${r.otp ? ` <span style="color:#fbbf24;">(OTP: ${escapeHtml(r.otp)})</span>` : ''}
            ${r.femaleName ? ` · <span style="color:#93c5fd;">${escapeHtml(r.femaleName)}</span>` : ''}
            ${r.uid ? ` · <span style="color:#34d399;">UID: ${escapeHtml(r.uid)}</span>` : ''}
            ${r.pass ? ` · <span style="color:#c084fc;">Pass: <code>${escapeHtml(r.pass)}</code></span>` : ''}
          </div>
          <span style="background:${badgeBg};color:${badgeColor};padding:1px 7px;border-radius:5px;font-weight:600;font-size:10.5px;">${badgeLabel}</span>
        </div>
        <div style="color:${(r.status === 'success' || isValidRep) ? '#94a3b8' : '#fca5a5'};font-size:11px;">
          ${r.stage ? `<b>[${escapeHtml(r.stage)}]</b> ` : ''}${escapeHtml(r.reason || '—')}
        </div>
        <div style="color:#64748b;font-size:10px;margin-top:2px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span>${escapeHtml(r.timestamp || '')}${r.profileName ? ` · Profile: ${escapeHtml(r.profileName)}` : ''}</span>
          ${r.cookies ? `<button type="button" data-copy-report-cookie="${escapeHtml(r.cookies)}" class="btn-ghost" style="border:1px solid rgba(251,191,36,0.35);color:#fcd34d;font-size:10px;padding:1px 6px;border-radius:4px;cursor:pointer;" title="Copy Checkpoint / Account Cookies">🍪 Copy Cookie</button>` : ''}
          ${r.goodProxyString ? `<button type="button" data-copy-good-proxy="${escapeHtml(r.goodProxyString)}" class="btn-ghost" style="border:1px solid rgba(52,211,153,0.35);color:#6ee7b7;font-size:10px;padding:1px 6px;border-radius:4px;cursor:pointer;" title="Copy this Sticky Proxy (${escapeHtml(r.goodProxyString)})">🌐 ${r.proxyIp ? `IP: ${escapeHtml(r.proxyIp)} · ` : ''}📋 Copy Proxy</button>` : ''}
        </div>
      </div>`;
    }).join('');
  }

  async function loadFcReports({ syncSheet = false } = {}) {
    try {
      const res = await apiGet(`/fb-creator/reports${syncSheet ? '?syncSheet=1' : ''}`);
      if (res?.ok && Array.isArray(res.reports)) {
        cachedReports = res.reports;
        if (Array.isArray(res.settledNumbers)) {
          cachedSettledNumbers = res.settledNumbers;
        }
        renderFcReports();
        if ($('fc-auto-filter')?.checked !== false && $('fc-phone-otp-list')?.value.trim() && !activeJobId) {
          applySmartNumberFilter({ reason: 'load', quietIfClean: true });
        }
      }
    } catch {}
  }

  async function writeClipboardText(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      if (window.toast) window.toast(successMsg);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      if (window.toast) window.toast(successMsg);
    }
  }

  async function copyFcReports() {
    const filter = $('fc-report-filter')?.value || 'all';
    const visible = getFilteredReports();
    if (!visible.length) {
      if (window.toast) window.toast('No report entries to copy!', true);
      return;
    }
    const seen = new Set();
    const rows = [];
    for (const r of visible) {
      const num = String(r.number || '').trim();
      const otp = String(r.otp || '').trim();
      if (!num && !otp) continue;
      const line = otp ? `${num}|${otp}` : num;
      const key = normalizePhoneDigits(num) || line;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(line);
    }
    if (!rows.length) {
      if (window.toast) window.toast('No numbers found in visible report!', true);
      return;
    }
    const msg = filter === 'reusable'
      ? `♻️ Copied ${rows.length} reusable Number|OTP row(s) (Checkpoint & Invalid excluded)!`
      : `Copied ${rows.length} Number|OTP row(s)!`;
    await writeClipboardText(rows.join('\n'), msg);
  }

  async function downloadFcReportsXlsx() {
    const btn = $('btn-download-fc-xlsx');
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('/api/fb-creator/reports/xlsx');
      if (!res.ok) throw new Error('Excel export failed');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `FB-Creator-Report-${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      if (window.toast) window.toast('Excel (.xlsx) with 4 separated tabs downloaded!');
    } catch (err) {
      if (window.toast) window.toast(err.message || 'Excel export failed', true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function downloadFcReportsCsv() {
    const visible = getFilteredReports();
    if (!visible.length) {
      if (window.toast) window.toast('No report entries to download!', true);
      return;
    }
    const esc = (v) => {
      const s = String(v ?? '');
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const header = ['Time', 'Number', 'OTP', 'Name', 'UID', 'Pass', '2FA', 'Cookies', 'Status', 'Stage', 'Reason', 'Profile'].join(',');
    const rows = visible.map(r => [
      esc(r.timestamp),
      esc(r.number),
      esc(r.otp),
      esc(r.femaleName),
      esc(r.uid),
      esc(r.pass),
      esc(r.twoFactor),
      esc(r.cookies),
      esc(r.status),
      esc(r.stage),
      esc(r.reason),
      esc(r.profileName)
    ].join(','));
    const blob = new Blob([header + '\r\n' + rows.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `FB-Creator-Report-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    if (window.toast) window.toast(`Downloaded ${visible.length} report row(s)!`);
  }

  async function clearFcReports() {
    if (!cachedReports.length) {
      if (window.toast) window.toast('Report is already empty.');
      return;
    }
    try {
      const res = await apiPost('/fb-creator/reports/clear', {});
      if (res?.ok) {
        cachedReports = [];
        if (Array.isArray(res.settledNumbers)) {
          cachedSettledNumbers = res.settledNumbers;
        }
        renderFcReports();
        if (window.toast) window.toast('Cleared all report history!');
      }
    } catch (err) {
      if (window.toast) window.toast(err.message, true);
    }
  }

  function initFbCreator() {
    if (!isInitialized) {
      isInitialized = true;
      restoreSavedInputs();
      loadFcFolders();
      loadFcReports();
      updateProxyPreview();
      updateCredPreview();
      refreshPicFolderPreview();
      refreshRandomUa();

      $('fc-proxy-string')?.addEventListener('input', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.proxyString, e.target.value); } catch {}
        updateProxyPreview();
      });

      $('fc-proxy-scheme')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.proxyScheme, e.target.value); } catch {}
        updateProxyPreview();
      });

      $('fc-sticky-session')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.stickySession, e.target.checked); } catch {}
      });

      $('fc-proxy-check')?.addEventListener('click', () => checkLiveProxyCountry(true));

      $('fc-proxy-load-txt')?.addEventListener('click', () => {
        $('fc-proxy-file')?.click();
      });
      $('fc-proxy-file')?.addEventListener('change', async (e) => {
        const file = e.target?.files?.[0];
        if (!file) return;
        try {
          const raw = await file.text();
          const cleanedLines = raw.replace(/^\uFEFF/, '').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
          const joined = cleanedLines.join('\n');
          if ($('fc-proxy-string')) {
            $('fc-proxy-string').value = joined;
            try { localStorage.setItem(STORAGE_KEYS.proxyString, joined); } catch {}
          }
          updateProxyPreview();
          scheduleLivePausedSync();
          if (window.toast) {
            window.toast(
              cleanedLines.length
                ? `📂 "${file.name}" থেকে ${cleanedLines.length}টি প্রক্সি লোড হয়েছে!`
                : `⚠️ "${file.name}" ফাইলে কোনো প্রক্সি পাওয়া যায়নি।`,
              cleanedLines.length === 0
            );
          }
        } catch (err) {
          if (window.toast) window.toast(`❌ ফাইল পড়তে সমস্যা হয়েছে: ${err.message}`, true);
        } finally {
          e.target.value = '';
        }
      });

      $('fc-proxy-clear')?.addEventListener('click', () => {
        if ($('fc-proxy-string')) {
          $('fc-proxy-string').value = '';
          try { localStorage.setItem(STORAGE_KEYS.proxyString, ''); } catch {}
          updateProxyPreview();
          scheduleLivePausedSync();
          $('fc-proxy-string').focus();
        }
      });

      $('fc-password')?.addEventListener('input', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.password, e.target.value); } catch {}
        updateCredPreview();
      });

      $('fc-random-password')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.randomPassword, e.target.checked); } catch {}
        syncRandomPassUi();
        updateCredPreview();
      });

      $('fc-toggle-pass')?.addEventListener('click', () => {
        const input = $('fc-password');
        if (!input) return;
        input.type = input.type === 'password' ? 'text' : 'password';
      });

      $('fc-phone-otp-list')?.addEventListener('input', (e) => {
        if (!activeJobId) sessionUsedCount = 0;
        lastFilterSummary = '';
        try { localStorage.setItem(STORAGE_KEYS.phoneOtpList, e.target.value); } catch {}
        updateCredPreview();
        if (activeJobId) {
          scheduleLiveQueueSync({ allowWhileRunning: true, showAddedToast: true });
        }
      });

      $('fc-phone-otp-list')?.addEventListener('paste', () => {
        setTimeout(async () => {
          if ($('fc-auto-filter')?.checked !== false) {
            applySmartNumberFilter({ reason: 'paste', quietIfClean: true });
          }
          if (activeJobId) {
            await syncLiveQueueNow({ showAddedToast: true });
          }
        }, 20);
      });

      $('fc-phone-load-txt')?.addEventListener('click', () => {
        $('fc-phone-file')?.click();
      });
      $('fc-phone-file')?.addEventListener('change', async (e) => {
        const file = e.target?.files?.[0];
        if (!file) return;
        try {
          const raw = await file.text();
          const newLines = raw
            .replace(/^\uFEFF/, '')
            .split(/\r?\n/)
            .map(s => s.trim())
            .filter(Boolean);
          const ta = $('fc-phone-otp-list');
          if (ta) {
            const existingRaw = String(ta.value || '').trim();
            const merged = (activeJobId && existingRaw)
              ? `${existingRaw}\n${newLines.join('\n')}`
              : newLines.join('\n');
            ta.value = merged;
            if (!activeJobId) sessionUsedCount = 0;
            lastFilterSummary = '';
            try { localStorage.setItem(STORAGE_KEYS.phoneOtpList, merged); } catch {}
          }
          if ($('fc-auto-filter')?.checked !== false) {
            applySmartNumberFilter({ reason: 'paste', quietIfClean: true });
          } else {
            updateCredPreview();
          }
          updateCustomNamesPreview();
          if (activeJobId) {
            const res = await syncLiveQueueNow({ showAddedToast: false });
            if (window.toast) {
              if (res?.ok && res.addedCount > 0) {
                window.toast(`📂 "${file.name}" থেকে ${res.addedCount}টি নতুন নাম্বার রানিং কিউতে যোগ হয়েছে! (মোট: ${res.total})`);
              } else if (newLines.length > 0) {
                window.toast(`ℹ️ "${file.name}" লোড হয়েছে — কোনো নতুন ডুপ্লিকেট-মুক্ত নাম্বার পাওয়া যায়নি।`);
              } else {
                window.toast(`⚠️ "${file.name}" ফাইলে কোনো নাম্বার পাওয়া যায়নি।`, true);
              }
            }
          } else if (window.toast) {
            window.toast(
              newLines.length
                ? `📂 "${file.name}" থেকে ${newLines.length}টি নাম্বার লাইন লোড হয়েছে!`
                : `⚠️ "${file.name}" ফাইলে কোনো নাম্বার পাওয়া যায়নি।`,
              newLines.length === 0
            );
          }
        } catch (err) {
          if (window.toast) window.toast(`❌ ফাইল পড়তে সমস্যা হয়েছে: ${err.message}`, true);
        } finally {
          e.target.value = '';
        }
      });

      $('fc-phone-filter')?.addEventListener('click', async () => {
        const btn = $('fc-phone-filter');
        if (btn) { btn.disabled = true; btn.textContent = '⏳ Filtering...'; }
        try {
          await loadFcReports({ syncSheet: true });
        } finally {
          if (btn) { btn.disabled = false; btn.textContent = '🧹 Filter Bad'; }
        }
        applySmartNumberFilter({ reason: 'manual', quietIfClean: false });
      });

      $('fc-phone-clear')?.addEventListener('click', () => {
        if (!activeJobId) sessionUsedCount = 0;
        lastFilterSummary = '';
        if ($('fc-phone-otp-list')) {
          $('fc-phone-otp-list').value = '';
          try { localStorage.setItem(STORAGE_KEYS.phoneOtpList, ''); } catch {}
        }
        updateCredPreview();
        $('fc-phone-otp-list')?.focus();
      });

      $('fc-auto-plus')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.autoPlus, e.target.checked); } catch {}
        updateCredPreview();
      });

      $('fc-auto-filter')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.autoFilter, e.target.checked); } catch {}
      });

      const syncFilterOnlyBtnLabel = () => {
        const startBtn = $('btn-start-fb-creator');
        if (startBtn && !activeJobId) {
          const isFilter = $('fc-filter-only-mode')?.checked === true;
          const isLoginConfirm = $('fc-login-confirm-mode')?.checked === true;
          const isPhone = $('fc-real-phone-mode')?.checked === true;
          const isMumu = $('fc-mumu-mode')?.checked === true;
          startBtn.textContent = isFilter
            ? '🔍 Launch Live Number Filter'
            : (isLoginConfirm
                ? '🔐 Start Login & Confirm (Export / Checkpoint Sheet)'
                : ((isMumu && isPhone)
                    ? '📱📲 Launch MuMu + Real Phone & Create Accounts'
                    : (isPhone
                        ? '📲 Launch Real Phone (ADB) & Create FB Account'
                        : (isMumu
                            ? '📱 Launch MuMu Player & Create FB Account'
                            : '🚀 Launch Chrome & Create FB Account'))));
        }
        updateCredPreview();
      };
      let detectedMuMuMax = 20;
      let lastMuMuStatus = null;
      function renderMuMuStatus(st, quiet = false) {
        const el = $('fc-mumu-status');
        if (!el || !st) return;
        const mumuDevs = Array.isArray(st.mumuDevices)
          ? st.mumuDevices
          : (Array.isArray(st.devices) ? st.devices.filter(d => !d.isRealDevice) : []);
        if (mumuDevs.length) {
          const targetCount = Math.min(mumuDevs.length, Math.max(1, Number($('fc-mumu-count')?.value) || mumuDevs.length));
          const listStr = mumuDevs.map(d => `${d.name} (${d.serial})`).join(', ');
          el.style.color = '#4ade80';
          el.innerHTML = `🟢 Connected (${mumuDevs.length}/${st.totalInstances || mumuDevs.length} · Will run: <b>${targetCount}</b>): <b>${escapeHtml(listStr)}</b> — Ready!`;
        } else if (!quiet) {
          el.style.color = '#fbbf24';
          el.textContent = `⚠️ ${st.error || 'No running MuMu Player detected.'}`;
        }
      }
      function renderRealPhoneStatus(st, quiet = false) {
        const el = $('fc-real-phone-status');
        if (!el || !st) return;
        const realDevs = Array.isArray(st.realDevices)
          ? st.realDevices
          : (Array.isArray(st.devices) ? st.devices.filter(d => d.isRealDevice) : []);
        if (realDevs.length) {
          const listStr = realDevs.map(d => `${d.name} (${d.serial}${d.androidVersion ? ` · Android ${d.androidVersion}` : ''})`).join(', ');
          el.style.color = '#4ade80';
          el.innerHTML = `🟢 Connected (${realDevs.length}): <b>${escapeHtml(listStr)}</b> — Ready!`;
        } else if (!quiet) {
          el.style.color = '#fbbf24';
          el.textContent = '⚠️ কোনো Real Android Phone (USB / scrcpy ADB) পাওয়া যায়নি।';
        }
      }
      function updateMuMuCount(val, { save = true } = {}) {
        const input = $('fc-mumu-count');
        const maxVal = Math.max(1, detectedMuMuMax || 20);
        const clamped = Math.min(maxVal, Math.max(1, Math.round(Number(val) || 1)));
        if (input) {
          input.max = String(maxVal);
          input.value = String(clamped);
        }
        const launchBtn = $('btn-launch-mumu');
        if (launchBtn) {
          launchBtn.textContent = (maxVal > 1 && clamped >= maxVal)
            ? `🚀 Open All (${clamped})`
            : `🚀 Open ${clamped} MuMu`;
        }
        if (save) {
          try { localStorage.setItem(STORAGE_KEYS.mumuDeviceCount, String(clamped)); } catch {}
        }
        if (lastMuMuStatus) renderMuMuStatus(lastMuMuStatus, true);
        return clamped;
      }
      updateMuMuCount($('fc-mumu-count')?.value || 5, { save: false });
      $('fc-mumu-count-less')?.addEventListener('click', () => updateMuMuCount((Number($('fc-mumu-count')?.value) || 1) - 1));
      $('fc-mumu-count-more')?.addEventListener('click', () => updateMuMuCount((Number($('fc-mumu-count')?.value) || 1) + 1));
      $('fc-mumu-count')?.addEventListener('change', (e) => updateMuMuCount(e.target.value));

      async function refreshMuMuStatus(quiet = false, { target = 'both' } = {}) {
        const mumuEl = $('fc-mumu-status');
        const phoneEl = $('fc-real-phone-status');
        try {
          const st = await apiGet('/fb-creator/mumu-status');
          lastMuMuStatus = st || null;
          const mumuTotal = Number(st?.totalInstances) || 0;
          if (mumuTotal > 0) {
            detectedMuMuMax = mumuTotal;
            const hasSaved = !!localStorage.getItem(STORAGE_KEYS.mumuDeviceCount);
            const currentVal = hasSaved
              ? Number($('fc-mumu-count')?.value || detectedMuMuMax)
              : (Number(st.runningCount) > 0 ? Number(st.runningCount) : detectedMuMuMax);
            updateMuMuCount(currentVal, { save: false });
          }
          if (target === 'mumu' || target === 'both') renderMuMuStatus(st, quiet);
          if (target === 'phone' || (target === 'both' && $('fc-real-phone-mode')?.checked)) renderRealPhoneStatus(st, quiet);
        } catch (err) {
          if (!quiet) {
            if ((target === 'mumu' || target === 'both') && mumuEl) {
              mumuEl.style.color = '#f87171';
              mumuEl.textContent = `❌ Detect error: ${err.message}`;
            }
            if ((target === 'phone' || target === 'both') && phoneEl) {
              phoneEl.style.color = '#f87171';
              phoneEl.textContent = `❌ Detect error: ${err.message}`;
            }
          }
        }
      }
      $('fc-mumu-mode')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.mumuMode, e.target.checked); } catch {}
        if (e.target.checked && $('fc-login-confirm-mode')) {
          $('fc-login-confirm-mode').checked = false;
          try { localStorage.setItem(STORAGE_KEYS.loginConfirmMode, 'false'); } catch {}
        }
        syncFilterOnlyBtnLabel();
        if (e.target.checked) refreshMuMuStatus(false, { target: 'mumu' });
      });
      $('fc-mumu-app')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.mumuApp, e.target.value === 'fb_lite' ? 'fb_lite' : 'fbx'); } catch {}
      });
      $('fc-mumu-pause-round')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.mumuPauseRound, e.target.checked); } catch {}
      });
      $('fc-real-phone-mode')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.realPhoneMode, e.target.checked); } catch {}
        if (e.target.checked && $('fc-login-confirm-mode')) {
          $('fc-login-confirm-mode').checked = false;
          try { localStorage.setItem(STORAGE_KEYS.loginConfirmMode, 'false'); } catch {}
        }
        syncFilterOnlyBtnLabel();
        if (e.target.checked) refreshMuMuStatus(false, { target: 'phone' });
      });
      $('fc-real-phone-app')?.addEventListener('change', (e) => {
        const v = ['fbx', 'fb_lite', 'fb_lite_phone_id'].includes(e.target.value) ? e.target.value : 'fb_lite_phone_id';
        try { localStorage.setItem(STORAGE_KEYS.realPhoneApp, v); } catch {}
      });
      $('btn-detect-mumu')?.addEventListener('click', () => refreshMuMuStatus(false, { target: 'mumu' }));
      $('btn-detect-real-phone')?.addEventListener('click', () => refreshMuMuStatus(false, { target: 'phone' }));
      $('btn-launch-scrcpy')?.addEventListener('click', async () => {
        const el = $('fc-real-phone-status');
        if (el) {
          el.style.color = '#93c5fd';
          el.textContent = '📲 Opening scrcpy mobile view on laptop screen...';
        }
        try {
          const r = await apiPost('/fb-creator/scrcpy-launch', {
            screenBounds: {
              x: Math.round(window.screen?.availLeft || 0),
              y: Math.round(window.screen?.availTop || 0),
              width: Math.round(window.screen?.availWidth || window.screen?.width || 1536),
              height: Math.round(window.screen?.availHeight || window.screen?.height || 816)
            }
          });
          if (r && r.ok) {
            if (el) {
              el.style.color = '#4ade80';
              el.textContent = r.launchedCount > 0
                ? `📲 Mobile View (scrcpy) opened for ${r.launchedCount} phone(s)!`
                : '📲 Mobile View (scrcpy) is already open on your screen!';
            }
            setTimeout(() => refreshMuMuStatus(false, { target: 'phone' }), 1500);
          } else if (el) {
            el.style.color = '#fbbf24';
            el.textContent = `⚠️ ${(r && r.error) || 'Could not open scrcpy mobile view.'}`;
          }
        } catch (err) {
          if (el) {
            el.style.color = '#f87171';
            el.textContent = `❌ scrcpy error: ${err.message}`;
          }
        }
      });
      $('btn-launch-mumu')?.addEventListener('click', async () => {
        const el = $('fc-mumu-status');
        const count = updateMuMuCount($('fc-mumu-count')?.value || 1);
        if (el) {
          el.style.color = '#93c5fd';
          el.textContent = `🚀 Launching ${count} MuMu Player device(s)...`;
        }
        try {
          await apiPost('/fb-creator/mumu-launch', {
            count,
            screenBounds: {
              x: Math.round(window.screen?.availLeft || 0),
              y: Math.round(window.screen?.availTop || 0),
              width: Math.round(window.screen?.availWidth || window.screen?.width || 1536),
              height: Math.round(window.screen?.availHeight || window.screen?.height || 816)
            }
          });
          setTimeout(() => refreshMuMuStatus(false, { target: 'mumu' }), 3500);
        } catch (err) {
          if (el) {
            el.style.color = '#f87171';
            el.textContent = `❌ Launch failed: ${err.message}`;
          }
        }
      });
      $('btn-stop-mumu')?.addEventListener('click', async () => {
        const el = $('fc-mumu-status');
        if (el) {
          el.style.color = '#fca5a5';
          el.textContent = '⏹️ Closing all MuMu Player devices...';
        }
        try {
          await apiPost('/fb-creator/mumu-shutdown', { index: 'all' });
          setTimeout(() => refreshMuMuStatus(false, { target: 'mumu' }), 2500);
        } catch (err) {
          if (el) {
            el.style.color = '#f87171';
            el.textContent = `❌ Stop failed: ${err.message}`;
          }
        }
      });
      if ($('fc-mumu-mode')?.checked || $('fc-real-phone-mode')?.checked) refreshMuMuStatus(true);
      $('fc-filter-only-mode')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.filterOnlyMode, e.target.checked); } catch {}
        if (e.target.checked && $('fc-login-confirm-mode')) {
          $('fc-login-confirm-mode').checked = false;
          try { localStorage.setItem(STORAGE_KEYS.loginConfirmMode, 'false'); } catch {}
        }
        syncFilterOnlyBtnLabel();
      });
      syncFilterOnlyBtnLabel();

      $('fc-parallel-less')?.addEventListener('click', () => updateParallel(Number($('fc-parallel')?.value || 1) - 1));
      $('fc-parallel-more')?.addEventListener('click', () => updateParallel(Number($('fc-parallel')?.value || 1) + 1));
      $('fc-parallel')?.addEventListener('change', (e) => updateParallel(e.target.value));

      $('fc-platform')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.platform, e.target.value); } catch {}
        refreshRandomUa();
      });

      document.querySelectorAll('input[name="fc-browser-mode"]').forEach((r) => {
        r.addEventListener('change', () => {
          try { localStorage.setItem(STORAGE_KEYS.browserProfileMode, getSelectedBrowserProfileMode()); } catch {}
        });
      });
      $('fc-pause-after-otp')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.pauseAfterOtp, e.target.checked); } catch {}
      });

      $('fc-login-confirm-mode')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.loginConfirmMode, e.target.checked); } catch {}
        if (e.target.checked) {
          if ($('fc-limited-mode')) { $('fc-limited-mode').checked = false; try { localStorage.setItem(STORAGE_KEYS.limitedMode, 'false'); } catch {} }
          if ($('fc-mumu-mode')) { $('fc-mumu-mode').checked = false; try { localStorage.setItem(STORAGE_KEYS.mumuMode, 'false'); } catch {} }
          if ($('fc-real-phone-mode')) { $('fc-real-phone-mode').checked = false; try { localStorage.setItem(STORAGE_KEYS.realPhoneMode, 'false'); } catch {} }
          if ($('fc-filter-only-mode')) { $('fc-filter-only-mode').checked = false; try { localStorage.setItem(STORAGE_KEYS.filterOnlyMode, 'false'); } catch {} }
        }
        syncFilterOnlyBtnLabel();
        refreshRandomUa();
      });
      $('fc-login-password')?.addEventListener('input', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.loginPassword, e.target.value); } catch {}
        updateCredPreview();
      });

      $('fc-limited-mode')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.limitedMode, e.target.checked); } catch {}
        if (e.target.checked && $('fc-login-confirm-mode')) {
          $('fc-login-confirm-mode').checked = false;
          try { localStorage.setItem(STORAGE_KEYS.loginConfirmMode, 'false'); } catch {}
          syncFilterOnlyBtnLabel();
        }
        refreshRandomUa();
      });
      $('fc-limited-resend-otp')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.limitedResendOtp, e.target.checked); } catch {}
      });

      $('fc-folder')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.folder, e.target.value); } catch {}
      });

      $('fc-new-folder-btn')?.addEventListener('click', () => {
        if (window.createNewProfileFolder) window.createNewProfileFolder();
      });

      $('fc-always-random-ua')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.alwaysRandomUa, e.target.checked); } catch {}
        if (e.target.checked) refreshRandomUa();
      });

      $('fc-auto-fill')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.autoFill, e.target.checked); } catch {}
      });

      $('fc-warmup-first')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.warmupFirst, e.target.checked); } catch {}
      });

      $('fc-auto-pic')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.autoPic, e.target.checked); } catch {}
        refreshPicFolderPreview();
      });

      $('fc-pic-folder')?.addEventListener('input', (e) => {
        const val = e.target.value;
        try { localStorage.setItem(STORAGE_KEYS.picFolder, val); } catch {}
        if (val.trim() && $('fc-auto-pic') && !$('fc-auto-pic').checked) {
          $('fc-auto-pic').checked = true;
          try { localStorage.setItem(STORAGE_KEYS.autoPic, 'true'); } catch {}
        }
        refreshPicFolderPreview();
      });

      $('fc-ai-pic-fallback')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.aiPicFallback, e.target.checked); } catch {}
        refreshPicFolderPreview();
      });

      $('btn-browse-pic-folder')?.addEventListener('click', browsePicFolder);
      $('fc-pic-folder-clear')?.addEventListener('click', () => {
        if ($('fc-pic-folder')) {
          $('fc-pic-folder').value = '';
          try { localStorage.setItem(STORAGE_KEYS.picFolder, ''); } catch {}
        }
        if ($('fc-ai-pic-fallback')) {
          $('fc-ai-pic-fallback').checked = false;
          try { localStorage.setItem(STORAGE_KEYS.aiPicFallback, 'false'); } catch {}
        }
        if ($('fc-auto-pic')) {
          $('fc-auto-pic').checked = false;
          try { localStorage.setItem(STORAGE_KEYS.autoPic, 'false'); } catch {}
        }
        refreshPicFolderPreview();
      });

      $('fc-creator-mode')?.addEventListener('change', (e) => {
        try {
          localStorage.setItem(STORAGE_KEYS.creatorMode, e.target.value);
          localStorage.setItem(STORAGE_KEYS.auto2fa, String(e.target.value !== 'no_2fa'));
        } catch {}
        updateCreatorModeHint();
      });

      let sheetSaveTimer = null;
      $('fc-sheet-url')?.addEventListener('input', (e) => {
        const val = e.target.value;
        try { localStorage.setItem(STORAGE_KEYS.sheetUrl, val); } catch {}
        clearTimeout(sheetSaveTimer);
        sheetSaveTimer = setTimeout(() => {
          if (val && /^https?:\/\//i.test(val.trim())) {
            apiPost('/fb-creator/save-sheet-config', { sheetUrl: val.trim() }).catch(() => {});
          }
        }, 500);
      });

      $('fc-auto-create-page')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.autoCreatePage, e.target.checked); } catch {}
        updateCreatorModeHint();
      });

      $('fc-custom-names')?.addEventListener('input', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.customNames, e.target.value); } catch {}
        updateCustomNamesPreview();
      });
      $('fc-custom-names')?.addEventListener('paste', () => {
        setTimeout(() => {
          const ta = $('fc-custom-names');
          if (!ta) return;
          const rawVal = String(ta.value || '');
          const cleaned = parseCustomNamesList(rawVal).join('\n');
          if (cleaned !== rawVal.trim()) {
            ta.value = cleaned;
            try { localStorage.setItem(STORAGE_KEYS.customNames, cleaned); } catch {}
          }
          updateCustomNamesPreview();
          scheduleLivePausedSync();
        }, 0);
      });
      $('fc-names-load-txt')?.addEventListener('click', () => {
        $('fc-names-file')?.click();
      });
      $('fc-names-file')?.addEventListener('change', async (e) => {
        const file = e.target?.files?.[0];
        if (!file) return;
        try {
          const raw = await file.text();
          const cleaned = parseCustomNamesList(raw.replace(/^\uFEFF/, '')).join('\n');
          if ($('fc-custom-names')) {
            $('fc-custom-names').value = cleaned;
            try { localStorage.setItem(STORAGE_KEYS.customNames, cleaned); } catch {}
          }
          updateCustomNamesPreview();
          scheduleLivePausedSync();
          const loadedCount = cleaned ? cleaned.split('\n').length : 0;
          if (window.toast) {
            window.toast(
              loadedCount
                ? `📂 "${file.name}" থেকে ${loadedCount}টি নাম লোড হয়েছে!`
                : `⚠️ "${file.name}" ফাইলে কোনো নাম পাওয়া যায়নি।`,
              loadedCount === 0
            );
          }
        } catch (err) {
          if (window.toast) window.toast(`❌ ফাইল পড়তে সমস্যা হয়েছে: ${err.message}`, true);
        } finally {
          e.target.value = '';
        }
      });
      $('fc-repeat-names')?.addEventListener('change', (e) => {
        try { localStorage.setItem(STORAGE_KEYS.repeatCustomNames, e.target.checked); } catch {}
        updateCustomNamesPreview();
      });
      $('fc-names-clear')?.addEventListener('click', () => {
        if ($('fc-custom-names')) {
          $('fc-custom-names').value = '';
          try { localStorage.setItem(STORAGE_KEYS.customNames, ''); } catch {}
        }
        updateCustomNamesPreview();
      });
      document.querySelectorAll('input[name="fc-gender-mode"]').forEach((r) => {
        r.addEventListener('change', () => {
          try { localStorage.setItem(STORAGE_KEYS.genderMode, getSelectedGenderMode()); } catch {}
          updateCustomNamesPreview();
          scheduleLivePausedSync();
        });
      });
      $('fc-phone-otp-list')?.addEventListener('input', updateCustomNamesPreview);

      $('btn-test-sheet')?.addEventListener('click', testSheetConnection);
      $('btn-sync-sheet')?.addEventListener('click', syncSavedAccountsToSheet);
      $('btn-show-sheet-script')?.addEventListener('click', showAppsScriptModal);

      $('btn-copy-apps-script')?.addEventListener('click', async () => {
        const code = $('apps-script-code-box')?.value || '';
        if (!code) return;
        try {
          await navigator.clipboard.writeText(code);
          if (window.toast) window.toast('Apps Script code copied!');
        } catch {
          $('apps-script-code-box')?.select();
          document.execCommand('copy');
          if (window.toast) window.toast('Apps Script code copied!');
        }
      });

      $('apps-script-close')?.addEventListener('click', () => {
        $('apps-script-modal')?.classList.add('hidden');
      });

      $('apps-script-modal')?.addEventListener('click', (e) => {
        if (e.target === $('apps-script-modal')) {
          $('apps-script-modal')?.classList.add('hidden');
        }
      });

      $('fc-session-info')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-run-2fa-profile]');
        if (btn) runManual2faForItem(btn);
      });

      $('fc-refresh-ua')?.addEventListener('click', refreshRandomUa);
      $('fc-report-filter')?.addEventListener('change', renderFcReports);
      $('fc-report-summary')?.addEventListener('click', (e) => {
        const pill = e.target.closest('[data-report-filter]');
        const val = pill?.getAttribute('data-report-filter');
        if (val && $('fc-report-filter')) {
          $('fc-report-filter').value = val;
          renderFcReports();
        }
      });
      $('btn-copy-fc-logs')?.addEventListener('click', async () => {
        const box = $('fc-live-logs');
        if (!box) return;
        const text = Array.from(box.children).map(el => el.textContent || '').filter(Boolean).join('\n');
        if (!text) {
          if (window.toast) window.toast('No live logs to copy.', true);
          return;
        }
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          const ta = document.createElement('textarea');
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
        if (window.toast) window.toast('Live logs copied!');
      });

      $('btn-clear-fc-logs')?.addEventListener('click', () => {
        clearedLogOffset = lastPolledLogCount;
        const box = $('fc-live-logs');
        if (box) {
          box.innerHTML = '<div style="color:#64748b;">Logs cleared.</div>';
        }
        if (window.toast) window.toast('Live logs cleared!');
      });

      $('btn-copy-fc-report')?.addEventListener('click', copyFcReports);
      $('btn-download-fc-xlsx')?.addEventListener('click', downloadFcReportsXlsx);
      $('btn-download-fc-report')?.addEventListener('click', downloadFcReportsCsv);
      $('btn-clear-fc-report')?.addEventListener('click', clearFcReports);
      $('fc-report-list')?.addEventListener('click', (e) => {
        const ckBtn = e.target.closest?.('[data-copy-report-cookie]');
        if (ckBtn) {
          const ckStr = ckBtn.getAttribute('data-copy-report-cookie') || '';
          if (ckStr) writeClipboardText(ckStr, 'Copied Cookies!');
          return;
        }
        const btn = e.target.closest?.('[data-copy-good-proxy]');
        if (!btn) return;
        const pStr = btn.getAttribute('data-copy-good-proxy') || '';
        if (pStr) writeClipboardText(pStr, 'Copied Sticky Proxy!');
      });
      $('btn-start-fb-creator')?.addEventListener('click', startFbCreator);
      $('btn-pause-fb-creator')?.addEventListener('click', togglePauseFbCreator);
      $('btn-cancel-fb-creator')?.addEventListener('click', cancelFbCreator);
      $('btn-floating-pause-bar')?.addEventListener('click', () => {
        if (!window.fsApp?.floatingControl) {
          if (window.toast) window.toast('Sticky Bar works inside the Desktop App (npm run gui / .exe).', true);
          return;
        }
        window.fsApp.floatingControl('toggle').catch(() => {});
      });
      [
        'fc-proxy-string', 'fc-proxy-scheme', 'fc-sticky-session',
        'fc-platform', 'fc-pause-after-otp', 'fc-login-confirm-mode', 'fc-login-password', 'fc-limited-mode', 'fc-limited-resend-otp',
        'fc-warmup-first', 'fc-random-password', 'fc-password',
        'fc-phone-otp-list', 'fc-custom-names', 'fc-repeat-names'
      ].forEach((elId) => {
        const el = $(elId);
        if (!el) return;
        el.addEventListener('input', scheduleLivePausedSync);
        el.addEventListener('change', scheduleLivePausedSync);
      });
      document.querySelectorAll('input[name="fc-browser-mode"]').forEach((r) => {
        r.addEventListener('change', scheduleLivePausedSync);
      });
      window.addEventListener('storage', (e) => {
        if (e.key !== STORAGE_KEYS.browserProfileMode) return;
        const m = e.newValue === 'fresh' ? 'fresh' : 'guest';
        const targetRadio = $(m === 'fresh' ? 'fc-browser-mode-fresh' : 'fc-browser-mode-guest');
        if (targetRadio && !targetRadio.checked) targetRadio.checked = true;
      });
    } else {
      loadFcFolders();
      loadFcReports();
      if ($('fc-always-random-ua')?.checked !== false) refreshRandomUa();
    }
  }

  window.initFbCreator = initFbCreator;
  window.refreshFbCreatorView = async () => {
    await loadFcFolders();
    await loadFcReports();
    updateProxyPreview();
    updateCredPreview();
    await refreshPicFolderPreview();
  };
  window.stopFbCreatorPolling = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (activeJobId) {
      activeJobId = null;
      const startBtn = $('btn-start-fb-creator');
      const cancelBtn = $('btn-cancel-fb-creator');
      if (startBtn) {
        startBtn.disabled = false;
        startBtn.textContent = $('fc-filter-only-mode')?.checked === true
          ? '🔍 Launch Live Number Filter'
          : ($('fc-login-confirm-mode')?.checked === true
              ? '🔐 Start Login & Confirm (Export / Checkpoint Sheet)'
              : '🚀 Launch Chrome & Create FB Account');
      }
      if (cancelBtn) {
        cancelBtn.disabled = false;
        cancelBtn.textContent = 'Cancel';
        cancelBtn.classList.add('hidden');
      }
      setStatusBadge('Cancelled', 'failed');
      appendLog('[System] Stopped via sidebar "Stop all".');
    }
  };
})();
