(() => {
  let isInitialized = false;
  let activeJobId = null;
  let pollTimer = null;
  let cachedProfiles = [];
  let filterText = '';
  let selectedFolder = '';
  const selectedProfiles = new Set();
  let hasInitializedSelection = false;
  let lastFingerprint = '';
  let pcProxyGeoCache = { key: '', status: '', data: null };

  const PC_STORAGE_KEYS = {
    proxyString: 'reels-pc-proxy-string',
    proxyScheme: 'reels-pc-proxy-scheme',
    stickySession: 'reels-pc-sticky-session',
    sourceMode: 'reels-pc-source-mode',
    sheetUrl: 'reels-fc-sheet-url',
    parallel: 'reels-pc-parallel'
  };

  function updatePcParallel(val, { save = true } = {}) {
    const input = $('pc-parallel');
    if (!input) return 2;
    const n = Math.min(8, Math.max(1, Math.round(Number(val) || 1)));
    input.value = String(n);
    if ($('pc-parallel-less')) $('pc-parallel-less').disabled = n <= 1;
    if ($('pc-parallel-more')) $('pc-parallel-more').disabled = n >= 8;
    if (save) {
      try { localStorage.setItem(PC_STORAGE_KEYS.parallel, String(n)); } catch {}
    }
    return n;
  }

  function getSelectedPcSourceMode() {
    return $('pc-source-sheet')?.checked ? 'sheet_without_2fa' : 'profiles';
  }

  function syncPcSourceModeUi() {
    const isSheet = getSelectedPcSourceMode() === 'sheet_without_2fa';
    $('pc-sheet-panel')?.classList.toggle('hidden', !isSheet);
    $('pc-profiles-panel')?.classList.toggle('hidden', isSheet);
    $('pc-execution-mode-wrap')?.classList.toggle('hidden', isSheet);
    $('pc-auto-retry-wrap')?.classList.toggle('hidden', isSheet);
    const startBtn = $('btn-start-page-creator');
    if (startBtn && !activeJobId) {
      startBtn.textContent = isSheet ? '📊 Create Pages from Without 2FA Sheet' : '⚡ Start Creating Pages';
    }
    updateSelectedCount();
  }

  async function loadWithout2faPendingPreview(quiet = false) {
    const previewEl = $('pc-sheet-pending-preview');
    const url = $('pc-sheet-url')?.value.trim() || '';
    if (!previewEl) return;
    if (!url) {
      if (!quiet && window.toast) window.toast('Please enter Google Sheet Web App URL first.', true);
      return;
    }
    previewEl.innerHTML = '<span style="color:#93c5fd;">⏳ Checking "Without 2FA" sheet for "No Create" rows...</span>';
    const btn = $('pc-sheet-load-btn');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Loading...'; }
    try {
      const res = window.api
        ? await window.api.post('/pages/without2fa-pending', { sheetUrl: url })
        : await fetch('/api/pages/without2fa-pending', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sheetUrl: url })
          }).then(r => r.json());
      if (!res?.ok) throw new Error(res?.error || 'Could not load sheet');
      const rows = Array.isArray(res.rows) ? res.rows : [];
      if (!rows.length) {
        previewEl.innerHTML = `<span style="color:#4ade80;">✅ "${escapeHtmlPc(res.tab || 'Without 2FA')}" ট্যাবে কোনো <code>No Create</code> বাকি নেই!</span>`;
      } else {
        const listHtml = rows.slice(0, 12).map(r =>
          `<div style="padding:2px 0;border-bottom:1px solid rgba(255,255,255,0.05);">Row #<b>${r.rowIndex}</b> · UID: <span style="color:#34d399;">${escapeHtmlPc(r.uid || 'N/A')}</span> · ${escapeHtmlPc(r.number || '')}</div>`
        ).join('');
        const more = rows.length > 12 ? `<div style="color:#64748b;padding-top:3px;">... এবং আরও ${rows.length - 12}টি আইডি</div>` : '';
        previewEl.innerHTML = `<div style="color:#5eead4;font-weight:600;margin-bottom:4px;">📋 মোট ${rows.length}টি "No Create" আইডি পাওয়া গেছে (${escapeHtmlPc(res.tab || 'Without 2FA')}):</div>${listHtml}${more}`;
      }
      if (!quiet && window.toast) window.toast(`Found ${rows.length} "No Create" account(s)!`);
    } catch (err) {
      previewEl.innerHTML = `<span style="color:#f87171;">⚠️ ${escapeHtmlPc(err.message)}</span>`;
      if (!quiet && window.toast) window.toast(err.message, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '🔄 Check No Create'; }
    }
  }

  function $(id) {
    return document.getElementById(id);
  }

  function cleanPageNameLine(line) {
    return String(line || '')
      .trim()
      .replace(/^[•*-]\s+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/\\+$/g, '')
      .trim();
  }

  function formatPageNamesTextareaValue(raw) {
    return String(raw || '')
      .split(/\r?\n/)
      .map(cleanPageNameLine)
      .filter(Boolean)
      .join('\n');
  }

  function escapeHtmlPc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function parsePcProxyPreview(rawInput, defaultScheme) {
    const raw = String(rawInput || '').trim();
    if (!raw) return { empty: true };
    const allowed = ['http', 'https', 'socks5'];
    let scheme = allowed.includes(defaultScheme) ? defaultScheme : 'http';
    let body = raw;
    const sm = /^([a-zA-Z0-9]+):\/\/(.+)$/.exec(raw);
    if (sm) {
      const fs = sm[1].toLowerCase();
      if (!allowed.includes(fs)) return { error: `Unsupported scheme "${fs}" (use http, https, or socks5)` };
      scheme = fs;
      body = sm[2].trim();
    }
    if (body.includes('@')) {
      const atIdx = body.lastIndexOf('@');
      const auth = body.slice(0, atIdx);
      const hp = body.slice(atIdx + 1);
      const cIdx = hp.lastIndexOf(':');
      if (cIdx === -1) return { error: 'Missing :port after host' };
      const host = hp.slice(0, cIdx).trim();
      const port = Number(hp.slice(cIdx + 1).trim());
      if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return { error: 'Invalid host or port (1-65535)' };
      const ac = auth.indexOf(':');
      return { scheme, host, port, username: ac === -1 ? auth : auth.slice(0, ac), password: ac === -1 ? '' : auth.slice(ac + 1) };
    }
    const parts = body.split(':');
    if (parts.length < 2) return { error: 'Use host:port or host:port:username:password' };
    const host = parts[0].trim();
    const port = Number(parts[1].trim());
    if (!host || /[\s/@\\?#]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
      return { error: 'Invalid proxy host or port (1-65535)' };
    }
    return {
      scheme,
      host,
      port,
      username: parts.length >= 3 ? parts[2].trim() : '',
      password: parts.length >= 4 ? parts.slice(3).join(':').trim() : ''
    };
  }

  function updatePcProxyPreview() {
    const previewEl = $('pc-proxy-preview');
    if (!previewEl) return;
    const raw = $('pc-proxy-string')?.value || '';
    const scheme = $('pc-proxy-scheme')?.value || 'http';
    const res = parsePcProxyPreview(raw, scheme);
    if (res.empty) {
      pcProxyGeoCache = { key: '', status: '', data: null };
      previewEl.style.color = 'var(--muted)';
      previewEl.style.borderColor = 'var(--line)';
      previewEl.innerHTML = 'No proxy set — will use each profile\'s saved proxy or direct network.';
      return;
    }
    if (res.error) {
      pcProxyGeoCache = { key: '', status: '', data: null };
      previewEl.style.color = '#f87171';
      previewEl.style.borderColor = 'rgba(244,63,94,0.4)';
      previewEl.innerHTML = `⚠️ ${escapeHtmlPc(res.error)}`;
      return;
    }
    previewEl.style.color = '#34d399';
    previewEl.style.borderColor = 'rgba(16,185,129,0.35)';
    const authLabel = res.username ? `User: <b>${escapeHtmlPc(res.username)}</b> · Pass: <b>••••</b>` : 'No Auth';
    const cacheKey = `${scheme}://${raw.trim()}`;
    const liveData = pcProxyGeoCache.key === cacheKey ? pcProxyGeoCache.data : null;
    let liveLine = '';
    if (pcProxyGeoCache.key === cacheKey && pcProxyGeoCache.status === 'loading') {
      liveLine = `<div style="margin-top:4px;color:#93c5fd;font-size:11.5px;">⏳ Detecting proxy country &amp; IP...</div>`;
    } else if (liveData && liveData.ok) {
      const locParts = [liveData.countryCode, liveData.city].filter(Boolean).join(' · ');
      const ipPart = liveData.ip ? ` · IP: <code style="color:#93c5fd;">${escapeHtmlPc(liveData.ip)}</code>` : '';
      liveLine = `<div style="margin-top:4px;color:#60a5fa;font-size:11.5px;">🌍 Proxy Live: <b>${escapeHtmlPc(locParts || 'OK')}</b>${ipPart}</div>`;
    } else if (liveData && !liveData.ok) {
      liveLine = `<div style="margin-top:4px;color:#fbbf24;font-size:11.5px;">⚠️ Check IP: ${escapeHtmlPc(liveData.error || 'Failed')}</div>`;
    }
    previewEl.innerHTML = `✅ Valid ${escapeHtmlPc(res.scheme.toUpperCase())} Proxy → Host: <b>${escapeHtmlPc(res.host)}</b> · Port: <b>${escapeHtmlPc(res.port)}</b> · ${authLabel}${liveLine}`;
  }

  async function checkPcProxyIp() {
    const raw = $('pc-proxy-string')?.value.trim() || '';
    const scheme = $('pc-proxy-scheme')?.value || 'http';
    const parsed = parsePcProxyPreview(raw, scheme);
    if (parsed.empty || parsed.error) {
      if (window.toast) window.toast(parsed.error || 'Enter a proxy first.', true);
      return;
    }
    const cacheKey = `${scheme}://${raw}`;
    pcProxyGeoCache = { key: cacheKey, status: 'loading', data: null };
    updatePcProxyPreview();
    const btn = $('pc-proxy-check');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Checking...'; }
    try {
      const res = window.api
        ? await window.api.post('/fb-creator/check-proxy', { proxyString: raw, proxyScheme: scheme })
        : await fetch('/api/fb-creator/check-proxy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ proxyString: raw, proxyScheme: scheme })
          }).then(r => r.json());
      if ($('pc-proxy-string')?.value.trim() === raw) {
        pcProxyGeoCache = { key: cacheKey, status: 'done', data: res };
        updatePcProxyPreview();
      }
    } catch (err) {
      if ($('pc-proxy-string')?.value.trim() === raw) {
        pcProxyGeoCache = { key: cacheKey, status: 'done', data: { ok: false, error: err.message } };
        updatePcProxyPreview();
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '🌍 Check IP'; }
    }
  }

  function initPageCreator() {
    renderProfilesList();
    if (isInitialized) return;
    isInitialized = true;

    try {
      const savedProxy = localStorage.getItem(PC_STORAGE_KEYS.proxyString);
      const savedScheme = localStorage.getItem(PC_STORAGE_KEYS.proxyScheme);
      const savedSticky = localStorage.getItem(PC_STORAGE_KEYS.stickySession);
      const savedSourceMode = localStorage.getItem(PC_STORAGE_KEYS.sourceMode);
      const savedSheetUrl = localStorage.getItem(PC_STORAGE_KEYS.sheetUrl);
      if ($('pc-proxy-string') && savedProxy !== null) $('pc-proxy-string').value = savedProxy;
      if ($('pc-proxy-scheme') && savedScheme) $('pc-proxy-scheme').value = savedScheme;
      if ($('pc-sticky-session') && savedSticky !== null) $('pc-sticky-session').checked = savedSticky !== 'false';
      if ($('pc-sheet-url') && savedSheetUrl !== null) $('pc-sheet-url').value = savedSheetUrl;
      if (savedSourceMode === 'sheet_without_2fa' && $('pc-source-sheet')) {
        $('pc-source-sheet').checked = true;
      } else if ($('pc-source-profiles')) {
        $('pc-source-profiles').checked = true;
      }
      const savedParallel = localStorage.getItem(PC_STORAGE_KEYS.parallel);
      if ($('pc-parallel')) {
        updatePcParallel(savedParallel !== null ? savedParallel : 2, { save: false });
      }
    } catch {}
    updatePcProxyPreview();
    syncPcSourceModeUi();

    $('pc-parallel-less')?.addEventListener('click', () => updatePcParallel((Number($('pc-parallel')?.value) || 2) - 1));
    $('pc-parallel-more')?.addEventListener('click', () => updatePcParallel((Number($('pc-parallel')?.value) || 2) + 1));
    $('pc-parallel')?.addEventListener('change', (e) => updatePcParallel(e.target.value));

    document.querySelectorAll('input[name="pc-source-mode"]').forEach((r) => {
      r.addEventListener('change', () => {
        const m = getSelectedPcSourceMode();
        try { localStorage.setItem(PC_STORAGE_KEYS.sourceMode, m); } catch {}
        syncPcSourceModeUi();
        if (m === 'sheet_without_2fa' && !$('pc-sheet-url')?.value.trim()) {
          try {
            const fcUrl = localStorage.getItem(PC_STORAGE_KEYS.sheetUrl);
            if (fcUrl && $('pc-sheet-url')) $('pc-sheet-url').value = fcUrl;
          } catch {}
        }
      });
    });
    $('pc-sheet-url')?.addEventListener('input', (e) => {
      try { localStorage.setItem(PC_STORAGE_KEYS.sheetUrl, e.target.value.trim()); } catch {}
    });
    $('pc-sheet-load-btn')?.addEventListener('click', () => loadWithout2faPendingPreview(false));
    $('pc-show-sheet-script')?.addEventListener('click', async () => {
      const modal = $('apps-script-modal');
      const codeBox = $('apps-script-code-box');
      if (!modal || !codeBox) return;
      try {
        const res = window.api
          ? await window.api.get('/fb-creator/apps-script')
          : await fetch('/api/fb-creator/apps-script').then(r => r.json());
        if (!res?.ok || !res.code) throw new Error(res?.error || 'Could not load Apps Script code');
        codeBox.value = res.code;
        modal.classList.remove('hidden');
        const copyBtn = $('btn-copy-apps-script');
        if (copyBtn && !copyBtn.dataset.pcBound && !copyBtn.onclick) {
          copyBtn.dataset.pcBound = '1';
          copyBtn.addEventListener('click', async () => {
            const code = codeBox.value || '';
            if (!code) return;
            try { await navigator.clipboard.writeText(code); } catch { codeBox.select(); document.execCommand('copy'); }
            if (window.toast) window.toast('Apps Script code copied!');
          });
        }
        const closeBtn = $('apps-script-close');
        if (closeBtn && !closeBtn.dataset.pcBound) {
          closeBtn.dataset.pcBound = '1';
          closeBtn.addEventListener('click', () => modal.classList.add('hidden'));
        }
      } catch (err) {
        if (window.toast) window.toast(err.message, true);
      }
    });

    $('pc-proxy-string')?.addEventListener('input', (e) => {
      try { localStorage.setItem(PC_STORAGE_KEYS.proxyString, e.target.value); } catch {}
      updatePcProxyPreview();
    });
    $('pc-proxy-scheme')?.addEventListener('change', (e) => {
      try { localStorage.setItem(PC_STORAGE_KEYS.proxyScheme, e.target.value); } catch {}
      updatePcProxyPreview();
    });
    $('pc-sticky-session')?.addEventListener('change', (e) => {
      try { localStorage.setItem(PC_STORAGE_KEYS.stickySession, e.target.checked); } catch {}
    });
    $('pc-proxy-check')?.addEventListener('click', checkPcProxyIp);
    $('pc-proxy-clear')?.addEventListener('click', () => {
      if ($('pc-proxy-string')) {
        $('pc-proxy-string').value = '';
        try { localStorage.setItem(PC_STORAGE_KEYS.proxyString, ''); } catch {}
        updatePcProxyPreview();
        $('pc-proxy-string').focus();
      }
    });

    $('pc-page-names')?.addEventListener('paste', () => {
      const ta = $('pc-page-names');
      if (!ta) return;
      setTimeout(() => {
        const before = ta.value || '';
        const cleaned = formatPageNamesTextareaValue(before);
        if (cleaned !== before.trim()) {
          ta.value = cleaned;
          const count = cleaned ? cleaned.split('\n').length : 0;
          if (window.toast && count) window.toast(`🧹 Auto-cleaned ${count} page name(s)`);
        }
      }, 0);
    });

    // Category selection change
    $('pc-category-select')?.addEventListener('change', (e) => {
      const isCustom = e.target.value === 'custom';
      const customInput = $('pc-category-custom');
      if (customInput) {
        customInput.classList.toggle('hidden', !isCustom);
        if (isCustom) customInput.focus();
      }
    });

    // Profile Search & Folder Filter
    $('pc-profile-search')?.addEventListener('input', (e) => {
      filterText = (e.target.value || '').trim().toLowerCase();
      renderFilteredProfiles();
    });

    $('pc-folder-filter')?.addEventListener('change', (e) => {
      selectedFolder = e.target.value || '';
      renderFilteredProfiles();
    });

    // Profile Select All
    $('pc-select-all')?.addEventListener('click', () => {
      cachedProfiles.forEach(p => selectedProfiles.add(p.name));
      document.querySelectorAll('.pc-profile-cb').forEach(cb => cb.checked = true);
      updateSelectedCount();
    });

    // Profile Clear All
    $('pc-clear-all')?.addEventListener('click', () => {
      selectedProfiles.clear();
      document.querySelectorAll('.pc-profile-cb').forEach(cb => cb.checked = false);
      updateSelectedCount();
    });

    // Profile Logged-in only
    $('pc-select-alive')?.addEventListener('click', () => {
      selectedProfiles.clear();
      cachedProfiles.forEach(p => {
        const isLogged = p.composerLogin?.state === 'logged_in' || p.uidCheck?.state === 'alive' || p.running;
        if (isLogged) selectedProfiles.add(p.name);
      });
      document.querySelectorAll('.pc-profile-cb').forEach(cb => {
        cb.checked = selectedProfiles.has(cb.value);
      });
      updateSelectedCount();
    });

    // Mode change description helper
    $('pc-execution-mode')?.addEventListener('change', (e) => {
      const descEl = $('pc-mode-desc');
      if (!descEl) return;
      const mode = e.target.value;
      if (mode === 'failover') {
        descEl.textContent = 'প্রথমে ১ম প্রোফাইলে ট্রাই করবে। ফেসবুক লিমিট বা ব্লক দিলে স্বয়ংক্রিয়ভাবে পরবর্তী প্রোফাইলে ট্রাই করবে।';
      } else if (mode === 'round_robin') {
        descEl.textContent = 'সিলেক্ট করা প্রোফাইলগুলোর মধ্যে ঘুরিয়ে ফিরিয়ে প্রতি প্রোফাইলে ১টি করে পেজ তৈরি করবে।';
      } else if (mode === 'single_first') {
        descEl.textContent = 'শুধুমাত্র প্রথম সিলেক্টেড প্রোফাইলে সবগুলো পেজ বানানোর চেষ্টা করবে।';
      }
    });

    // Start Batch Creation
    $('btn-start-page-creator')?.addEventListener('click', startPageCreation);

    // Cancel Batch Creation
    $('btn-cancel-page-creator')?.addEventListener('click', cancelPageCreation);
  }

  // Checkbox toggle handler
  window.onPageCreatorProfileToggle = function(cb) {
    if (!cb) return;
    if (cb.checked) {
      selectedProfiles.add(cb.value);
    } else {
      selectedProfiles.delete(cb.value);
    }
    updateSelectedCount();
  };

  async function renderProfilesList() {
    const listEl = $('pc-profile-list');
    if (!listEl) return;

    let profiles = window.state?.profiles;
    if (!profiles || !profiles.length) {
      try {
        const res = await (window.api ? window.api.get('/profiles') : fetch('/api/profiles').then(r => r.json()));
        if (res && Array.isArray(res.list)) {
          profiles = res.list;
          if (window.state) window.state.profiles = profiles;
        }
      } catch (err) {
        console.warn('Could not fetch profiles for Page Creator:', err);
      }
    }

    cachedProfiles = Array.isArray(profiles) ? profiles : [];

    // Populate Folder Filter dropdown in Page Creator
    const folderFilterEl = $('pc-folder-filter');
    if (folderFilterEl) {
      const folders = Array.from(new Set(cachedProfiles.map(p => (p.folder || 'General').trim()).filter(Boolean))).sort();
      if (!folders.includes('General')) folders.unshift('General');
      const currentVal = folderFilterEl.value;
      folderFilterEl.innerHTML = '<option value="">All Folders</option>' + folders.map(f => {
        return `<option value="${f}" ${f === currentVal ? 'selected' : ''}>📁 ${f}</option>`;
      }).join('');
    }

    // Initialize default selection ONLY once upon initial load
    if (!hasInitializedSelection && cachedProfiles.length > 0) {
      hasInitializedSelection = true;
      cachedProfiles.forEach(p => {
        const isGood = p.composerLogin?.state === 'logged_in' || p.uidCheck?.state === 'alive' || p.running;
        if (isGood) selectedProfiles.add(p.name);
      });
    }

    // Fingerprint check to avoid unnecessary innerHTML rewrites on periodic polls
    const currentFingerprint = cachedProfiles.map(p => `${p.name}:${p.composerLogin?.state}:${p.running}`).join('|');
    if (currentFingerprint === lastFingerprint && listEl.children.length > 0) {
      // Just synchronize checkbox checked states without destroying DOM
      document.querySelectorAll('.pc-profile-cb').forEach(cb => {
        cb.checked = selectedProfiles.has(cb.value);
      });
      updateSelectedCount();
      return;
    }

    lastFingerprint = currentFingerprint;
    renderFilteredProfiles();
  }

  function renderFilteredProfiles() {
    const listEl = $('pc-profile-list');
    if (!listEl) return;

    const filtered = cachedProfiles.filter(p => {
      if (selectedFolder && (p.folder || 'General') !== selectedFolder) return false;
      if (!filterText) return true;
      const n = (p.name || '').toLowerCase();
      const u = String(p.uid || '').toLowerCase();
      const f = String(p.folder || '').toLowerCase();
      return n.includes(filterText) || u.includes(filterText) || f.includes(filterText);
    });

    if (!filtered.length) {
      listEl.innerHTML = `<p class="muted" style="padding:10px;text-align:center;font-size:12px;">${cachedProfiles.length === 0 ? 'No profiles found. Create or import profiles first.' : 'No profiles matching search or folder.'}</p>`;
      updateSelectedCount();
      return;
    }

    listEl.innerHTML = filtered.map(p => {
      const isAlive = p.uidCheck?.state === 'alive';
      const isRunning = p.running;
      const isLogged = p.composerLogin?.state === 'logged_in';
      const isChecked = selectedProfiles.has(p.name);
      const folderBadge = `<span class="pill" style="font-size:9px;background:rgba(59,130,246,0.15);color:#60a5fa;padding:1px 4px;border-radius:3px;margin-left:4px;">📁 ${p.folder || 'General'}</span>`;

      let badge = '<span class="pill" style="font-size:10px;background:rgba(100,116,139,0.2);color:#94a3b8;">ready</span>';
      if (isRunning) {
        badge = '<span class="pill running" style="font-size:10px;">running</span>';
      } else if (isLogged) {
        badge = '<span class="pill" style="font-size:10px;background:rgba(34,197,94,0.15);color:#4ade80;">logged in</span>';
      } else if (isAlive) {
        badge = '<span class="pill" style="font-size:10px;background:rgba(34,197,94,0.15);color:#4ade80;">alive</span>';
      } else if (p.composerLogin?.state === 'logged_out') {
        badge = '<span class="pill" style="font-size:10px;background:rgba(239,68,68,0.15);color:#f87171;">logged out</span>';
      }

      return `
        <label class="pc-profile-item" style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid var(--line);cursor:pointer;">
          <div style="display:flex;align-items:center;gap:10px;overflow:hidden;">
            <input type="checkbox" class="modern-check pc-profile-cb" value="${p.name}" ${isChecked ? 'checked' : ''} onchange="window.onPageCreatorProfileToggle(this)">
            <div style="display:flex;flex-direction:column;line-height:1.2;">
              <span style="font-weight:600;font-size:13px;color:var(--fg);">${p.name}</span>
              <span class="muted" style="font-size:11px;">UID: ${p.uid || 'N/A'} ${folderBadge}</span>
            </div>
          </div>
          <div>
            ${badge}
          </div>
        </label>
      `;
    }).join('');

    updateSelectedCount();
  }

  function updateSelectedCount() {
    const counter = $('pc-selected-count');
    if (!counter) return;
    if (getSelectedPcSourceMode() === 'sheet_without_2fa') {
      counter.textContent = 'Sheet: Without 2FA (No Create)';
      return;
    }
    const checked = selectedProfiles.size;
    const total = cachedProfiles.length;
    counter.textContent = `${checked} of ${total} selected`;
  }
  window.updatePageCreatorCount = updateSelectedCount;

  function appendLog(msg) {
    const logBox = $('pc-live-logs');
    if (!logBox) return;
    const entry = document.createElement('div');
    entry.textContent = msg;
    entry.style.marginBottom = '3px';
    if (msg.includes('Successfully created') || msg.includes('confirmed') || msg.includes('Batch completed')) {
      entry.style.color = '#4ade80';
    } else if (msg.includes('Failed') || msg.includes('Fatal') || msg.includes('error') || msg.includes('Rate-Limit')) {
      entry.style.color = '#f87171';
    } else if (msg.includes('Waiting') || msg.includes('Switching') || msg.includes('Retrying') || msg.includes('failover')) {
      entry.style.color = '#fbbf24';
    }
    logBox.appendChild(entry);
    logBox.scrollTop = logBox.scrollHeight;
  }

  async function startPageCreation() {
    const rawNames = $('pc-page-names')?.value || '';
    const cleanedNamesText = formatPageNamesTextareaValue(rawNames);
    if ($('pc-page-names') && cleanedNamesText !== rawNames.trim()) {
      $('pc-page-names').value = cleanedNamesText;
    }
    const pageNames = cleanedNamesText ? cleanedNamesText.split('\n').filter(Boolean) : [];

    if (!pageNames.length) {
      if (window.toast) window.toast('Please enter at least one Page Name.', true);
      $('pc-page-names')?.focus();
      return;
    }

    const sourceMode = getSelectedPcSourceMode();
    const sheetUrl = $('pc-sheet-url')?.value.trim() || '';
    const selectedList = Array.from(selectedProfiles);
    if (sourceMode === 'profiles' && !selectedList.length) {
      if (window.toast) window.toast('Please select at least one Facebook profile.', true);
      return;
    }
    if (sourceMode === 'sheet_without_2fa' && (!sheetUrl || !/^https?:\/\//i.test(sheetUrl))) {
      if (window.toast) window.toast('Please enter your Live Google Sheet Web App URL first.', true);
      $('pc-sheet-url')?.focus();
      return;
    }

    const catSelect = $('pc-category-select')?.value || 'Digital creator';
    const category = catSelect === 'custom' ? ($('pc-category-custom')?.value.trim() || 'Digital creator') : catSelect;
    const bio = $('pc-bio')?.value.trim() || '';
    const delaySec = Number($('pc-delay')?.value) || 20;

    const mode = $('pc-execution-mode')?.value || 'failover';
    const maxPerProfile = Number($('pc-max-per-profile')?.value) || 1;
    const autoRetryNext = $('pc-auto-retry-next')?.checked !== false;
    const parallel = updatePcParallel($('pc-parallel')?.value || 2);
    const screenBounds = {
      x: Math.round(window.screen?.availLeft || 0),
      y: Math.round(window.screen?.availTop || 0),
      width: Math.round(window.screen?.availWidth || window.screen?.width || 1536),
      height: Math.round(window.screen?.availHeight || window.screen?.height || 816)
    };
    const proxyString = $('pc-proxy-string')?.value.trim() || '';
    const proxyScheme = $('pc-proxy-scheme')?.value || 'http';
    const autoStickySession = $('pc-sticky-session')?.checked !== false;

    if (proxyString) {
      const pCheck = parsePcProxyPreview(proxyString, proxyScheme);
      if (pCheck.error) {
        if (window.toast) window.toast('Invalid proxy: ' + pCheck.error, true);
        $('pc-proxy-string')?.focus();
        return;
      }
    }

    // UI state loading
    $('btn-start-page-creator').disabled = true;
    $('btn-start-page-creator').textContent = 'Creating Pages...';
    $('btn-cancel-page-creator')?.classList.remove('hidden');
    $('pc-live-logs').innerHTML = '';
    appendLog(sourceMode === 'sheet_without_2fa'
      ? `[System] Starting Without 2FA Sheet Page Creator (${pageNames.length} page name(s) queued)...`
      : `[System] Initializing page creation for ${pageNames.length} pages across ${selectedList.length} profiles...`);
    appendLog(`[Strategy] Source: ${sourceMode === 'sheet_without_2fa' ? `Google Sheet (Without 2FA · Parallel: ${parallel})` : mode} · Max/ID: ${maxPerProfile}${proxyString ? ` · Proxy: ${proxyScheme.toUpperCase()}${autoStickySession ? ' (Sticky per ID)' : ''}` : ' · Network: Profile/Direct'}`);

    try {
      const payload = {
        sourceMode,
        sheetUrl,
        profiles: selectedList,
        pageNames,
        category,
        bio,
        delaySec,
        mode,
        maxPerProfile,
        autoRetryNext,
        parallel,
        screenBounds,
        proxyString,
        proxyScheme,
        autoStickySession
      };

      const res = window.api ? await window.api.post('/pages/create', payload) : await fetch('/api/pages/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }).then(r => r.json());

      if (!res.ok || !res.jobId) {
        throw new Error(res.error || 'Failed to start page creation job.');
      }

      activeJobId = res.jobId;
      if (window.toast) window.toast('Page creation job started!');
      startPolling(activeJobId);
    } catch (err) {
      $('btn-start-page-creator').disabled = false;
      $('btn-start-page-creator').textContent = getSelectedPcSourceMode() === 'sheet_without_2fa'
        ? '📊 Create Pages from Without 2FA Sheet'
        : '⚡ Start Creating Pages';
      $('btn-cancel-page-creator')?.classList.add('hidden');
      if (window.toast) window.toast(err.message, true);
      appendLog(`[Error] ${err.message}`);
    }
  }

  function startPolling(jobId) {
    if (pollTimer) clearInterval(pollTimer);

    pollTimer = setInterval(async () => {
      try {
        const res = window.api ? await window.api.get(`/pages/create/status?id=${encodeURIComponent(jobId)}`) : await fetch(`/api/pages/create/status?id=${encodeURIComponent(jobId)}`).then(r => r.json());
        if (!res.ok || !res.job) return;

        const job = res.job;
        const progressEl = $('pc-progress-fill');
        const progressText = $('pc-progress-text');

        if (progressEl && job.total > 0) {
          const pct = Math.min(100, Math.round((job.current / job.total) * 100));
          progressEl.style.width = `${pct}%`;
        }
        if (progressText) {
          progressText.textContent = `${job.current} / ${job.total} processed (${job.createdPages.length} created, ${job.failedPages.length} failed)`;
        }

        // Render logs
        const logBox = $('pc-live-logs');
        if (logBox && Array.isArray(job.logs)) {
          logBox.innerHTML = '';
          job.logs.forEach(msg => appendLog(msg));
        }

        // Render success table
        renderCreatedPagesTable(job.createdPages);

        if (['completed', 'cancelled', 'failed'].includes(job.state)) {
          clearInterval(pollTimer);
          pollTimer = null;
          activeJobId = null;
          $('btn-start-page-creator').disabled = false;
          $('btn-start-page-creator').textContent = getSelectedPcSourceMode() === 'sheet_without_2fa'
            ? '📊 Create Pages from Without 2FA Sheet'
            : '⚡ Start Creating Pages';
          $('btn-cancel-page-creator')?.classList.add('hidden');
          if (window.toast) window.toast(`Job finished: ${job.createdPages.length} pages created!`);
          if (getSelectedPcSourceMode() === 'sheet_without_2fa') loadWithout2faPendingPreview(true);

          // Refresh profile data in app
          if (window.refreshProfiles) window.refreshProfiles();
        }
      } catch (err) {
        console.error('Polling error:', err);
      }
    }, 2500);
  }

  function renderCreatedPagesTable(pages) {
    const container = $('pc-results-list');
    if (!container) return;

    if (!pages || !pages.length) {
      container.innerHTML = '<p class="muted" style="text-align:center;padding:16px;">No pages created yet.</p>';
      return;
    }

    container.innerHTML = `
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead>
          <tr style="border-bottom:1px solid var(--line);text-align:left;color:var(--muted);">
            <th style="padding:8px;">Page Name</th>
            <th style="padding:8px;">Category</th>
            <th style="padding:8px;">Profile</th>
            <th style="padding:8px;">Page ID</th>
            <th style="padding:8px;">Status</th>
          </tr>
        </thead>
        <tbody>
          ${pages.map(p => `
            <tr style="border-bottom:1px solid var(--line);">
              <td style="padding:8px;font-weight:600;color:var(--fg);">${p.pageName}</td>
              <td style="padding:8px;color:var(--muted);">${p.category}</td>
              <td style="padding:8px;">${p.profileName}</td>
              <td style="padding:8px;font-family:monospace;color:var(--accent);">${p.pageId}</td>
              <td style="padding:8px;"><span class="pill" style="background:rgba(34,197,94,0.15);color:#4ade80;">Success</span></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  async function cancelPageCreation() {
    if (!activeJobId) return;
    try {
      if (window.api) {
        await window.api.post('/pages/create/cancel', { id: activeJobId });
      } else {
        await fetch('/api/pages/create/cancel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: activeJobId })
        });
      }
      if (window.toast) window.toast('Cancel request sent.');
      appendLog('[System] Cancelling job...');
    } catch (err) {
      if (window.toast) window.toast('Could not cancel: ' + err.message, true);
    }
  }

  window.initPageCreator = initPageCreator;
  window.renderPageCreatorProfiles = renderProfilesList;
})();
