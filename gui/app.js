const $ = (id) => document.getElementById(id);

const API_BASE = location.protocol === 'http:' ? location.origin : (window.fsApp?.apiBase || 'http://127.0.0.1:8899');

const state = {
  profiles: [],
  selected: null,
  current: null,
  deviceType: 'Windows',
  checked: new Set(),
  uploadChecked: new Set(),
  pending: new Set(),
  checkingUids: new Set(),
  checkingAll: false,
  checkingSessions: false,
  deletingDead: false
};
window.state = state;

const api = {
  async get(path) {
    const r = await fetch(API_BASE + '/api' + path, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error((await r.json()).error || r.statusText);
    return r.json();
  },
  async post(path, body, signal = AbortSignal.timeout(150000)) {
    const r = await fetch(API_BASE + '/api' + path, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || r.statusText);
    return data;
  },
  async del(path, body = null) {
    const opts = { method: 'DELETE', signal: AbortSignal.timeout(150000) };
    if (body) {
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(body);
    }
    const r = await fetch(API_BASE + '/api' + path, opts);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || r.statusText);
    return data;
  }
};
window.api = api;

function renderProfileList() {
  if (page === 'dashboard') renderDashboard();
  if (page === 'profiles') renderDirectory();
  if (page === 'upload') renderUploadPicker();
  renderBulkBar();
  renderUidControls();
}

function uidState(profile) {
  if (!profile) return 'unchecked';
  if (state.checkingUids.has(profile.name)) return 'checking';
  const result = profile.uidCheck?.state;
  return ['alive', 'dead', 'error', 'skipped'].includes(result) ? result : 'unchecked';
}

function uidLabel(profile) {
  if (state.checkingUids.has(profile.name)) return 'Checking UID…';
  return ({ alive: 'Alive', dead: 'Dead', error: 'Check failed', skipped: 'No UID' })[profile.uidCheck?.state] || (profile.uid ? 'Not checked' : 'No UID');
}

function deadProfiles() {
  return state.profiles.filter(p => p.uidCheck?.state === 'dead' && Date.now() - p.uidCheck.checkedAt < 15 * 60 * 1000 && !state.checkingUids.has(p.name));
}

function renderUidControls() {
  const dead = deadProfiles();
  $('btn-check-all').disabled = state.checkingAll || state.checkingUids.size > 0 || state.deletingDead || !state.profiles.length;
  $('btn-check-all').textContent = state.checkingAll ? 'Checking UIDs…' : 'Check all UIDs';
  $('directory-check').disabled = !state.checked.size || $('btn-check-all').disabled;
  $('btn-delete-dead').classList.toggle('hidden', !dead.length);
  $('btn-delete-dead').textContent = `Delete dead profiles (${dead.length})`;
  $('btn-delete-dead').disabled = state.checkingAll || state.checkingUids.size > 0 || state.deletingDead;
  if ($('btn-filter-delete-dead')) {
    $('btn-filter-delete-dead').classList.toggle('hidden', !dead.length);
    $('btn-filter-delete-dead').textContent = `🗑️ Delete Dead (${dead.length})`;
    $('btn-filter-delete-dead').disabled = $('btn-delete-dead').disabled;
  }
  const profile = state.profiles.find(p => p.name === state.selected);
  $('btn-check-uid').disabled = !profile || state.checkingAll || state.checkingUids.has(profile.name) || state.deletingDead;
  $('d-uid-status').textContent = profile ? `UID ${profile.uid || 'unavailable'} · ${uidLabel(profile)}` : 'UID not checked';
  $('d-uid-status').dataset.state = uidState(profile);
  $('d-uid-status').classList.add('uid-status');
  $('d-uid-status').title = profile?.uidCheck?.message || '';
}

async function checkOneUid(name) {
  if (state.checkingUids.has(name)) return;
  state.checkingUids.add(name);
  const profile = state.profiles.find(p => p.name === name);
  if (profile) profile.uidCheck = null;
  renderProfileList();
  try {
    const response = await api.post('/profiles/' + encodeURIComponent(name) + '/check-uid');
    const current = state.profiles.find(p => p.name === name);
    if (current) current.uidCheck = response.uidCheck;
    return response.uidCheck;
  } catch (error) {
    const result = { state: 'error', message: error.message, checkedAt: Date.now() };
    const current = state.profiles.find(p => p.name === name);
    if (current) current.uidCheck = result;
    return result;
  } finally {
    state.checkingUids.delete(name);
    renderProfileList();
  }
}

async function checkAllUids(names = state.profiles.map(p => p.name)) {
  if (state.checkingAll || state.checkingUids.size || state.deletingDead) return;
  if (!names.length) return;
  state.checkingAll = true;
  let done = 0;
  const counts = { alive: 0, dead: 0, error: 0, skipped: 0 };
  const progress = () => { $('uid-progress').textContent = `${done}/${names.length} checked · ${counts.alive} alive · ${counts.dead} dead · ${counts.error} failed · ${counts.skipped} no UID`; };
  progress();
  renderUidControls();
  try {
    const CHUNK = 10;
    for (let i = 0; i < names.length; i += CHUNK) {
      const slice = names.slice(i, i + CHUNK);
      slice.forEach(n => state.checkingUids.add(n));
      renderProfileList();
      try {
        const res = await api.post('/profiles/check-uids', { names: slice });
        const resultsMap = res?.results || {};
        for (const n of slice) {
          const result = resultsMap[n] || { state: 'error', message: 'No response from checker', checkedAt: Date.now() };
          const current = state.profiles.find(p => p.name === n);
          if (current) current.uidCheck = result;
          counts[result.state in counts ? result.state : 'error']++;
          done++;
        }
      } catch (err) {
        for (const n of slice) {
          const current = state.profiles.find(p => p.name === n);
          if (current) current.uidCheck = { state: 'error', message: err.message, checkedAt: Date.now() };
          counts.error++;
          done++;
        }
      } finally {
        slice.forEach(n => state.checkingUids.delete(n));
      }
      progress();
      renderProfileList();
    }
    toast(`UID check complete: ${counts.alive} alive, ${counts.dead} dead, ${counts.error} failed`);
  } finally { state.checkingAll = false; renderUidControls(); }
}

function updateSessionStats() {
  const profiles = state.profiles || [];
  let loggedIn = 0, loggedOut = 0, checkpoint = 0, unverified = 0;
  for (const p of profiles) {
    const s = p.composerLogin?.state;
    if (s === 'logged_in') loggedIn++;
    else if (s === 'logged_out') loggedOut++;
    else if (s === 'checkpoint') checkpoint++;
    else unverified++;
  }
  if ($('stat-logged-in')) $('stat-logged-in').textContent = loggedIn;
  if ($('stat-logged-out')) $('stat-logged-out').textContent = loggedOut;
  if ($('stat-checkpoint')) $('stat-checkpoint').textContent = checkpoint;
  if ($('stat-unverified')) $('stat-unverified').textContent = unverified;

  if ($('directory-check-session')) {
    $('directory-check-session').disabled = state.checkingSessions || !state.checked.size;
  }
  if ($('btn-check-all-sessions')) {
    $('btn-check-all-sessions').disabled = state.checkingSessions || !profiles.length;
  }
  if ($('btn-quick-check-sessions')) {
    $('btn-quick-check-sessions').disabled = state.checkingSessions || !profiles.length;
  }
}

async function checkSessions(names = null) {
  if (state.checkingSessions) return;
  const targets = (Array.isArray(names) && names.length) ? names : state.profiles.map(p => p.name);
  if (!targets.length) {
    toast('No profiles to check', true);
    return;
  }

  state.checkingSessions = true;
  if ($('btn-quick-check-sessions')) $('btn-quick-check-sessions').textContent = '⚡ Checking…';
  if ($('btn-check-all-sessions')) $('btn-check-all-sessions').textContent = '⚡ Checking…';
  if ($('directory-check-session')) $('directory-check-session').textContent = 'Checking…';
  updateSessionStats();

  toast(`Checking Facebook session for ${targets.length} profile(s)…`);

  try {
    const res = await api.post('/profiles/check-sessions', { names: targets });
    if (res && res.results) {
      for (const [name, session] of Object.entries(res.results)) {
        const p = state.profiles.find(x => x.name === name);
        if (p) p.composerLogin = session;
      }
      directoryMarkup = null;
      renderDirectory();
      updateSessionStats();
      const c = res.counts || {};
      toast(`Session check complete: ${c.logged_in || 0} Logged in, ${c.logged_out || 0} Expired, ${c.checkpoint || 0} Checkpoint`);
    }
  } catch (err) {
    showError(err);
  } finally {
    state.checkingSessions = false;
    if ($('btn-quick-check-sessions')) $('btn-quick-check-sessions').textContent = '⚡ Check All Sessions';
    if ($('btn-check-all-sessions')) $('btn-check-all-sessions').textContent = '⚡ Check all Sessions';
    if ($('directory-check-session')) $('directory-check-session').textContent = '⚡ Check Sessions';
    updateSessionStats();
  }
}

async function checkOneSession(name) {
  if (!name || state.checkingSessions) return;
  try {
    toast(`Checking session for ${name}…`);
    const res = await api.post(`/profiles/${encodeURIComponent(name)}/check-session`);
    if (res && res.session) {
      const p = state.profiles.find(x => x.name === name);
      if (p) p.composerLogin = res.session;
      directoryMarkup = null;
      renderDirectory();
      updateSessionStats();
      const label = { logged_in: 'Logged in', logged_out: 'Logged out / Expired', checkpoint: 'Checkpoint', unverified: 'Unverified' }[res.session.state] || res.session.state;
      toast(`Session [${name}]: ${label} (${res.session.message || ''})`, res.session.state !== 'logged_in');
    }
  } catch (err) {
    showError(err);
  }
}

async function deleteDeadProfiles() {
  if (state.checkingAll || state.checkingUids.size || state.deletingDead) return;
  const names = deadProfiles().map(p => p.name);
  if (!names.length) return;
  state.deletingDead = true;
  renderUidControls();
  try {
    const confirmed = await confirmDialog('Delete dead profiles?', `check.fb.tools reported these ${names.length} profiles as invalid or nonexistent:\n${names.join(', ')}\n\nDelete their profiles and browser data permanently? Failed checks and profiles without UIDs are excluded.`, 'Delete dead profiles');
    if (!confirmed) return;
    const result = await api.post('/profiles/delete-many', { names, onlyDead: true });
    for (const name of result.deleted) state.checked.delete(name);
    await refreshProfiles();
    toast(`Deleted ${result.deleted.length} dead profiles${result.skipped?.length ? `; ${result.skipped.length} skipped (check again)` : ''}`);
  } catch (error) { showError(error); }
  finally { state.deletingDead = false; renderUidControls(); }
}

function renderBulkBar() {
  const n = state.checked.size;
  if (page === 'profiles') {
    const visible = directoryProfiles();
    const checked = visible.filter(p => state.checked.has(p.name)).length;
    $('directory-all').disabled = !visible.length;
    $('directory-all').checked = !!visible.length && checked === visible.length;
    $('directory-all').indeterminate = checked > 0 && checked < visible.length;
    const hidden = n - checked;
    $('directory-count').textContent = n + ' selected' + (hidden ? ' (' + hidden + ' outside this search)' : '');
    for (const id of ['directory-clear', 'directory-delete']) $(id).disabled = !n;
    $('directory-check').disabled = !n || $('btn-check-all').disabled;
    if ($('directory-check-session')) $('directory-check-session').disabled = !n || state.checkingSessions;
    if ($('directory-move')) $('directory-move').disabled = !n;
    if ($('btn-profiles-export-selected')) $('btn-profiles-export-selected').disabled = !n;
    if ($('btn-profiles-copy-selected')) $('btn-profiles-copy-selected').disabled = !n;
    if ($('btn-profiles-sync-sheet')) {
      const pendingCount = state.profiles.filter(p => p.sheetSync?.status === 'pending' || p.sheetSync?.status === 'failed').length;
      $('btn-profiles-sync-sheet').textContent = n > 0
        ? `🔄 Sync Selected (${n})`
        : (pendingCount > 0 ? `🔄 Sync Pending (${pendingCount})` : '🔄 Sync Sheet');
    }
  }

}

function setChecked(names, checked) {
  for (const name of names) {
    if (checked) state.checked.add(name);
    else state.checked.delete(name);
  }
  for (const box of document.querySelectorAll('#directory-rows input')) {
    box.checked = state.checked.has(box.dataset.name);
  }
  renderBulkBar();
}

function renderDashboard() {
  const total = state.profiles.length;
  $('dashboard-welcome').classList.toggle('hidden', total > 0);
  $('dashboard-summary').classList.toggle('hidden', !total);
  $('total-profiles').textContent = total;
  $('running-profiles').textContent = state.profiles.filter(p => p.running).length;
  $('stopped-profiles').textContent = state.profiles.filter(p => p.state === 'stopped').length;

}

let cachedFoldersList = [];
async function updateFolderSelects() {
  try {
    const res = await api.get('/folders');
    if (res && Array.isArray(res.folders)) {
      cachedFoldersList = res.folders;
    }
  } catch {
    const foldersFromProfiles = Array.from(new Set(state.profiles.map(p => (p.folder || 'General').trim()).filter(Boolean))).sort();
    if (!foldersFromProfiles.includes('General')) foldersFromProfiles.unshift('General');
    cachedFoldersList = foldersFromProfiles.map(f => ({ name: f, count: state.profiles.filter(p => (p.folder || 'General') === f).length }));
  }

  const dirSelect = $('directory-folder');
  if (dirSelect) {
    const currentVal = dirSelect.value;
    dirSelect.innerHTML = '<option value="">All Folders</option>' + cachedFoldersList.map(item => {
      const f = typeof item === 'string' ? item : item.name;
      const count = typeof item === 'object' ? item.count : state.profiles.filter(p => (p.folder || 'General') === f).length;
      return `<option value="${escapeHtml(f)}" ${f === currentVal ? 'selected' : ''}>📁 ${escapeHtml(f)} (${count})</option>`;
    }).join('');
  }

  const datalist = $('folder-datalist');
  if (datalist) {
    datalist.innerHTML = cachedFoldersList.map(item => {
      const f = typeof item === 'string' ? item : item.name;
      return `<option value="${escapeHtml(f)}">`;
    }).join('');
  }

  const fcFolderSel = $('fc-folder');
  if (fcFolderSel && fcFolderSel.tagName === 'SELECT') {
    let savedFc = '';
    try { savedFc = localStorage.getItem('reels-fc-folder') || ''; } catch {}
    const targetVal = fcFolderSel.value || savedFc || 'General';
    const names = cachedFoldersList.map(item => (typeof item === 'string' ? item : item.name)).filter(Boolean);
    if (!names.includes('General')) names.unshift('General');
    fcFolderSel.innerHTML = names.map(f => `<option value="${escapeHtml(f)}">📁 ${escapeHtml(f)}</option>`).join('');
    if (names.includes(targetVal)) fcFolderSel.value = targetVal;
    else fcFolderSel.value = 'General';
  }
}

async function createFolder(stayOnCurrentPage = false) {
  const name = await promptDialog(
    '📁 Create New Folder',
    'Enter a name for your profile folder (e.g. Batch 1, USA Accounts, Reels Farm):',
    '',
    'Folder name...',
    'Create Folder'
  );
  if (!name || !name.trim()) return null;
  const folderName = name.trim();
  try {
    await api.post('/folders', { name: folderName });
    toast(`Folder "${folderName}" created!`);
    await updateFolderSelects();
    if ($('fc-folder')) {
      $('fc-folder').value = folderName;
      try { localStorage.setItem('reels-fc-folder', folderName); } catch {}
    }
    if (!stayOnCurrentPage && $('directory-folder')) {
      $('directory-folder').value = folderName;
      renderDirectory();
      renderBulkBar();
    }
    return folderName;
  } catch (err) {
    toast('Failed to create folder: ' + err.message, true);
    return null;
  }
}
window.createNewProfileFolder = () => createFolder(true);

async function openManageFolders() {
  await updateFolderSelects();
  renderManageFoldersList();
  $('manage-folders-modal').classList.remove('hidden');
}

function closeManageFolders() {
  $('manage-folders-modal').classList.add('hidden');
}

function renderManageFoldersList() {
  const container = $('folders-list-container');
  if (!container) return;
  if (!cachedFoldersList.length) {
    container.innerHTML = '<p class="muted" style="text-align:center;padding:12px;">No folders found.</p>';
    return;
  }
  container.innerHTML = cachedFoldersList.map(item => {
    const name = typeof item === 'string' ? item : item.name;
    const count = typeof item === 'object' ? item.count : state.profiles.filter(p => (p.folder || 'General') === name).length;
    const isGeneral = name === 'General';
    return `<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid rgba(255,255,255,0.06);">
      <div style="display:flex;align-items:center;gap:8px;">
        <span style="font-size:15px;">📁</span>
        <strong style="font-size:13px;">${escapeHtml(name)}</strong>
        <span class="pill" style="font-size:11px;background:rgba(59,130,246,0.15);color:#60a5fa;padding:1px 6px;">${count} profile(s)</span>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        ${!isGeneral ? `
          <button type="button" class="btn-ghost" data-folder-action="rename" data-folder="${escapeHtml(name)}" style="padding:3px 8px;font-size:11.5px;border:1px solid var(--line);border-radius:var(--radius);cursor:pointer;" title="Rename folder">✏️ Rename</button>
          <button type="button" class="btn-danger" data-folder-action="delete" data-folder="${escapeHtml(name)}" data-count="${count}" style="padding:3px 8px;font-size:11.5px;cursor:pointer;" title="Delete folder">🗑️ Delete</button>
        ` : '<span class="muted" style="font-size:11px;padding:2px 6px;">Default Folder</span>'}
      </div>
    </div>`;
  }).join('');
}

async function renameFolder(oldName) {
  if (!oldName || oldName === 'General') return;
  const newName = await promptDialog(
    '✏️ Rename Folder',
    `Enter a new name for folder "${oldName}":`,
    oldName,
    'New folder name...',
    'Rename'
  );
  if (!newName || !newName.trim() || newName.trim() === oldName) return;
  const target = newName.trim();
  try {
    const res = await api.post('/folders/rename', { oldName, newName: target });
    toast(`Renamed "${oldName}" to "${target}" (${res.updatedProfiles || 0} profile(s) updated)`);
    await refreshProfiles();
    await updateFolderSelects();
    renderManageFoldersList();
  } catch (err) {
    toast('Failed to rename folder: ' + err.message, true);
  }
}

async function deleteFolder(folderName, count = 0) {
  if (!folderName || folderName === 'General') {
    toast('Cannot delete default "General" folder', true);
    return;
  }
  const ok = await confirmDialog(
    `Delete folder "${folderName}"?`,
    `Are you sure you want to delete folder "${folderName}"?\nAll ${count} profile(s) in this folder will be safely moved to "General".`,
    'Delete Folder'
  );
  if (!ok) return;
  try {
    const res = await api.del('/folders', { name: folderName });
    toast(`Deleted folder "${folderName}" (${res.movedProfiles || count} profile(s) moved to General)`);
    await refreshProfiles();
    await updateFolderSelects();
    renderManageFoldersList();
  } catch (err) {
    toast('Failed to delete folder: ' + err.message, true);
  }
}

function matchesStatusFilter(profile, statusFilter) {
  if (!statusFilter || statusFilter === 'all') return true;
  if (statusFilter === 'dead') return profile.uidCheck?.state === 'dead';
  if (statusFilter === 'alive') return profile.uidCheck?.state === 'alive';
  if (statusFilter === 'error') return profile.uidCheck?.state === 'error';
  if (statusFilter === 'unchecked') return !profile.uidCheck?.state;
  if (statusFilter === 'logged_in') return profile.composerLogin?.state === 'logged_in';
  if (statusFilter === 'logged_out') return profile.composerLogin?.state === 'logged_out';
  if (statusFilter === 'checkpoint') return profile.composerLogin?.state === 'checkpoint';
  if (statusFilter === 'sheet_pending') return profile.sheetSync?.status === 'pending' || profile.sheetSync?.status === 'failed';
  if (statusFilter === 'sheet_synced') return profile.sheetSync?.status === 'synced';
  return true;
}

function filteredProfiles(prefix) {
  const query = $(prefix + '-search').value.trim().toLowerCase();
  const order = $(prefix + '-sort').value;
  const folder = $(prefix + '-folder')?.value || '';
  const statusFilter = $(prefix + '-status-filter')?.value || 'all';
  return state.profiles.filter(p => {
    if (folder && (p.folder || 'General') !== folder) return false;
    if (!matchesStatusFilter(p, statusFilter)) return false;
    return [p.name, p.uid, p.phone || '', p.createdPageName || '', 'Profile ' + (p.serialNumber ?? ''), p.browserPlatform, p.folder || 'General'].join(' ').toLowerCase().includes(query);
  }).sort((a, b) => {
    if (order === 'uid') {
      if (!!a.uid !== !!b.uid) return a.uid ? -1 : 1;
      const compared = String(a.uid || a.name).localeCompare(String(b.uid || b.name), undefined, { numeric: true });
      if (compared) return compared;
    }
    if (order === 'created') {
      const compared = (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0);
      if (compared) return compared;
    }
    return (a.serialNumber || 0) - (b.serialNumber || 0) || a.name.localeCompare(b.name);
  });
}

function profileDisplay(p, format) {
  if (format === 'number') return { title: 'Profile ' + (p.serialNumber ?? '—'), subtitle: p.uid || p.name };
  return { title: p.uid || p.name, subtitle: '#' + (p.serialNumber ?? '—') + ' · ' + (p.browserPlatform || '') };
}

function directoryProfiles() {
  return filteredProfiles('directory');
}

let pickerMarkup = null;
function renderUploadPicker() {
  const choosing = $('u-selected').checked;
  $('upload-picker').classList.toggle('hidden', !choosing);
  $('u-sel-count').textContent = state.uploadChecked.size + ' selected';
  $('u-total-count').textContent = state.profiles.length + ' available';
  const profiles = filteredProfiles('picker');
  const visibleSelected = profiles.filter(p => state.uploadChecked.has(p.name)).length;
  $('picker-all').disabled = !profiles.length;
  $('picker-all').checked = !!profiles.length && visibleSelected === profiles.length;
  $('picker-all').indeterminate = visibleSelected > 0 && visibleSelected < profiles.length;
  $('picker-select-label').textContent = $('picker-search').value.trim() ? 'Select matches' : 'Select all';
  const hidden = state.uploadChecked.size - visibleSelected;
  $('picker-count').textContent = state.uploadChecked.size + ' selected' + (hidden ? ' · ' + hidden + ' outside search' : '');
  $('picker-clear').disabled = !state.uploadChecked.size;
  const markup = profiles.map(p => {
    const display = profileDisplay(p, $('picker-format').value);
    return `<label class="picker-profile"><input class="modern-check" type="checkbox" data-name="${escapeHtml(p.name)}" aria-label="Select ${escapeHtml(display.title)}">
      <span><strong>${escapeHtml(display.title)}</strong><small>${escapeHtml(display.subtitle)}</small></span></label>`;
  }).join('') || '<p class="muted">No matching profiles.</p>';
  if (markup !== pickerMarkup) {
    const focusedName = $('picker-list').querySelector(':focus')?.dataset.name;
    $('picker-list').innerHTML = markup;
    pickerMarkup = markup;
    if (focusedName) [...$('picker-list').querySelectorAll('input')].find(el => el.dataset.name === focusedName)?.focus({ preventScroll: true });
  }
  for (const box of $('picker-list').querySelectorAll('input')) box.checked = state.uploadChecked.has(box.dataset.name);
}

function setUploadChecked(names, checked) {
  for (const name of names) {
    if (checked) state.uploadChecked.add(name);
    else state.uploadChecked.delete(name);
  }
  renderUploadPicker();
}

function updateParallel(value) {
  const count = Math.max(1, Math.min(10, Math.trunc(Number(value)) || 1));
  $('u-parallel').value = count;
  $('parallel-less').disabled = count === 1;
  $('parallel-more').disabled = count === 10;
  return count;
}

function formatTimeAgo(ts) {
  if (!ts || !Number.isFinite(ts)) return '';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

function lastUploadCell(p) {
  const up = p.lastUpload;
  if (!up || !up.timestamp) {
    return `<td><span class="upload-badge upload-badge-never" title="No uploads recorded for this profile yet">Never</span></td>`;
  }
  const timeStr = formatTimeAgo(up.timestamp);
  const fullDate = new Date(up.timestamp).toLocaleString();
  const summary = up.summary || up.error || up.state || '';
  const tip = `${fullDate}\n${summary}`;

  if (['done', 'accepted', 'published'].includes(up.state)) {
    const pageName = (up.publishedPages && up.publishedPages[0]) || 'Published';
    return `<td><span class="upload-badge upload-badge-success" title="${escapeHtml(tip)}">🟢 ${escapeHtml(pageName)} · ${escapeHtml(timeStr)}</span></td>`;
  }
  if (up.state === 'skipped') {
    const isNoPage = summary.toLowerCase().includes('no managed page');
    const label = isNoPage ? 'No Page' : 'Skipped';
    return `<td><span class="upload-badge upload-badge-skipped" title="${escapeHtml(tip)}">🟡 ${escapeHtml(label)} · ${escapeHtml(timeStr)}</span></td>`;
  }
  if (up.state === 'failed') {
    return `<td><span class="upload-badge upload-badge-failed" title="${escapeHtml(tip)}">🔴 Failed · ${escapeHtml(timeStr)}</span></td>`;
  }
  return `<td><span class="upload-badge upload-badge-other" title="${escapeHtml(tip)}">${escapeHtml(up.state)} · ${escapeHtml(timeStr)}</span></td>`;
}

function formatProfileDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString([], {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

let directoryMarkup = null;
function renderDirectory() {
  const profiles = directoryProfiles();
  const statusFilter = $('directory-status-filter')?.value || 'all';
  const filtered = !!$('directory-search').value.trim() || statusFilter !== 'all' || !!$('directory-folder')?.value;
  $('select-label').textContent = filtered ? 'Select all matches (' + profiles.length + ')' : 'Select all profiles';
  $('directory-all').parentElement.title = $('select-label').textContent;
  $('directory-empty').classList.toggle('hidden', !!profiles.length);
  $('directory-empty').textContent = statusFilter === 'dead'
    ? 'No dead profiles found (run Check all UIDs first, or switch Filter back to All Status).'
    : (filtered ? 'No matching profiles.' : 'Create or import a profile to get started.');
  const markup = profiles.map(p => {
    const name = escapeHtml(p.name);
    const login = p.composerLogin?.state;
    const loginLabel = { logged_in: 'Logged in', logged_out: 'Logged out / cookie expired · Log in again or delete', checkpoint: 'Facebook verification needed', unverified: 'Login unverified · Check Facebook' }[login];
    const checkedAt = Number(p.composerLogin?.checkedAt);
    const loginTip = Number.isFinite(checkedAt) ? `Last composer login check: ${new Date(checkedAt).toLocaleString()}` : 'Last composer login check';
    const sessionHint = loginLabel ? `<small class="composer-login ${login === 'logged_in' ? 'valid' : login === 'logged_out' ? 'expired' : 'attention'}" title="${escapeHtml(loginTip)}">${escapeHtml(loginLabel)}</small>` : '';
    const createdFormatted = formatProfileDateTime(p.createdAt);
    const createdFullTip = p.createdAt ? new Date(p.createdAt).toLocaleString() : '';
    const createdHint = createdFormatted ? `<small class="composer-login" style="color:#94a3b8;margin-left:8px;" title="Created: ${escapeHtml(createdFullTip)}">🕒 ${escapeHtml(createdFormatted)}</small>` : '';
    const ss = p.sheetSync?.status;
    let sheetHint = '';
    if (ss === 'synced') {
      const tabNote = p.sheetSync?.tab ? ` (${p.sheetSync.tab})` : '';
      sheetHint = `<small class="composer-login valid" style="margin-left:8px;" title="Synced to Live Google Sheet${escapeHtml(tabNote)}">📄 Sheet Synced</small>`;
    } else if (ss === 'pending') {
      sheetHint = `<small class="composer-login attention" style="margin-left:8px;" title="${escapeHtml(p.sheetSync?.error || 'Waiting for internet to auto-sync to Google Sheet')}">⏳ Sheet Pending</small>`;
    } else if (ss === 'failed') {
      sheetHint = `<small class="composer-login risk" style="margin-left:8px;" title="${escapeHtml(p.sheetSync?.error || 'Google Sheet sync failed — copy or retry manually')}">❌ Sheet Failed</small>`;
    }
    const acc = p.accountStatus;
    let accHint = '';
    if (acc) {
      if (acc.risk) {
        accHint = `<small class="composer-login risk" title="${escapeHtml(acc.error || 'Account Status scan failed — log in again or fix this profile')}">Risk</small>`;
      } else if (acc.failed) {
        accHint = `<small class="composer-login attention" title="${escapeHtml(acc.error || 'Account Status scan failed')}">Account check failed</small>`;
      } else {
        const scanned = Number(acc.scannedAt);
        const scannedTip = Number.isFinite(scanned) ? `Last Account Status scan: ${new Date(scanned).toLocaleString()}` : 'Last Account Status scan';
        accHint = `<small class="composer-login ${acc.warningCount ? 'attention' : 'valid'}" title="${escapeHtml(`${scannedTip} · ${acc.totalCount} managed Pages · ${acc.warningCount} warning · ${acc.unknownCount} unverified`)}">${acc.warningCount} Pages Warning</small>`;
      }
    }
    const display = profileDisplay(p, $('directory-format').value);
    const busy = state.pending.has(p.name) || ['starting', 'stopping'].includes(p.state);
    const action = p.running ? 'Stop' : 'Start';
    const status = busy ? (p.state === 'stopping' ? 'Stopping…' : 'Starting…') : p.state;
    const metaRow = (sessionHint || createdHint || sheetHint) ? `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:2px;margin-top:2px;">${sessionHint}${createdHint}${sheetHint}</div>` : '';
    return `<tr><td><label class="check-control"><input class="modern-check" type="checkbox" data-name="${name}" aria-label="Select ${name}"></label></td>
      <td><span class="profile-name">${escapeHtml(display.title)}</span><small>${escapeHtml(display.subtitle)} <span class="pill" style="font-size:10px;background:rgba(59,130,246,0.15);color:#60a5fa;padding:1px 5px;border-radius:3px;">📁 ${escapeHtml(p.folder || 'General')}</span></small>${metaRow}${accHint}</td>
      <td><span class="pill ${p.running ? 'running' : ''}">${escapeHtml(status)}</span></td>
      <td><span class="uid-status" data-state="${uidState(p)}" title="${escapeHtml(p.uidCheck?.message || '')}">${escapeHtml(uidLabel(p))}</span></td>
      ${lastUploadCell(p)}
      <td><div class="row-actions">
        <button class="profile-toggle ${p.running ? 'is-running' : ''}" data-action="toggle" data-name="${name}"
          aria-label="${action} ${name}" title="${action} browser" ${busy ? 'disabled aria-busy="true"' : ''}>
          <svg class="icon" aria-hidden="true"><use href="#icon-${p.running ? 'stop' : 'play'}"/></svg>
        </button>
        <button data-action="info" data-name="${name}" aria-label="Details for ${name}" title="Device and proxy settings">
          <svg class="icon" aria-hidden="true"><use href="#icon-info"/></svg>
        </button>
      </div></td></tr>`;

  }).join('');
  if (markup !== directoryMarkup) {
    const previous = $('directory-rows').querySelector(':focus');
    $('directory-rows').innerHTML = markup;
    directoryMarkup = markup;
    if (previous) {
      const replacement = [...$('directory-rows').querySelectorAll(previous.tagName)].find(el => el.dataset.name === previous.dataset.name && el.dataset.action === previous.dataset.action);
      replacement?.focus({ preventScroll: true });
    }
  }
  for (const box of $('directory-rows').querySelectorAll('input')) box.checked = state.checked.has(box.dataset.name);
  updateSessionStats();
  renderBulkBar();
}

function confirmDialog(title, text, okLabel = 'Delete') {
  return new Promise((resolve) => {
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    $('confirm-yes').textContent = okLabel;
    $('confirm-modal').classList.remove('hidden');
    const done = (val) => {
      $('confirm-modal').classList.add('hidden');
      $('confirm-yes').onclick = null;
      $('confirm-no').onclick = null;
      $('confirm-modal').onclick = null;
      resolve(val);
    };
    $('confirm-yes').onclick = () => done(true);
    $('confirm-no').onclick = () => done(false);
    $('confirm-modal').onclick = (e) => { if (e.target === $('confirm-modal')) done(false); };
  });
}

function promptDialog(title, text, defaultValue = '', placeholder = '', okLabel = 'OK') {
  return new Promise((resolve) => {
    $('prompt-title').textContent = title;
    $('prompt-text').textContent = text;
    const input = $('prompt-input');
    input.value = defaultValue;
    input.placeholder = placeholder;
    $('prompt-yes').textContent = okLabel;
    $('prompt-modal').classList.remove('hidden');
    input.focus();
    input.select();

    const done = (val) => {
      $('prompt-modal').classList.add('hidden');
      $('prompt-yes').onclick = null;
      $('prompt-no').onclick = null;
      $('prompt-modal').onclick = null;
      input.onkeydown = null;
      resolve(val);
    };

    $('prompt-yes').onclick = () => done(input.value.trim() || null);
    $('prompt-no').onclick = () => done(null);
    $('prompt-modal').onclick = (e) => { if (e.target === $('prompt-modal')) done(null); };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        done(input.value.trim() || null);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        done(null);
      }
    };
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function showError(error) { toast(error.message || 'Request failed. Please retry.', true); }

function kv(rows) {
  return rows
    .filter((r) => r[1] !== undefined && r[1] !== null && r[1] !== '')
    .map(([k, v]) => `<div class="kvrow"><span>${escapeHtml(k)}</span><b>${escapeHtml(v)}</b></div>`)
    .join('');
}

const views = { dashboard: 'dashboard', profiles: 'profiles-page', detail: 'detail', create: 'create-modal', import: 'import-modal', upload: 'upload-modal', downloads: 'downloads-page', history: 'history-page', campaigns: 'campaigns-page', campaignModal: 'campaign-modal', slicer: 'slicer-page', voiceover: 'voiceover-page', backup: 'backup-page', booster: 'booster-page', pageCreator: 'page-creator-page', fbCreator: 'fb-creator-page' };
const titles = { dashboard: 'Dashboard', profiles: 'Profiles', detail: 'Profile details', create: 'Create Profile', import: 'Import Cookies', upload: 'Reels Upload', downloads: 'Download Videos', history: 'Upload History', campaigns: 'Auto-Pilot', campaignModal: 'Campaign Settings', slicer: 'Video Slicer', voiceover: 'AI Voiceover', backup: 'Backup & Restore', booster: 'Growth Booster', pageCreator: 'Auto Page Creator', fbCreator: 'FB Account Creator' };
let page = 'dashboard';
let workflowOrigin = 'dashboard';

function showPage(next) {
  if (['dashboard', 'profiles', 'detail', 'history', 'campaigns', 'slicer', 'voiceover', 'backup', 'booster', 'pageCreator', 'fbCreator'].includes(page)) workflowOrigin = page;
  page = next;
  scheduleDashboardMonitor();
  for (const [key, id] of Object.entries(views)) $(id).classList.toggle('hidden', key !== next);
  for (const key of ['dashboard', 'profiles', 'create', 'import', 'upload', 'downloads', 'history', 'campaigns', 'slicer', 'voiceover', 'backup', 'booster', 'pageCreator', 'fbCreator']) {
    if (key === next) $('btn-' + key)?.setAttribute('aria-current', 'page');
    else $('btn-' + key)?.removeAttribute('aria-current');
  }
  $('page-label').textContent = titles[next] || 'Luminous Tech';
  $('main').scrollTop = 0;
  if (next === 'history' && window.loadHistory) window.loadHistory();
  if (next === 'campaigns' && window.loadCampaigns) window.loadCampaigns();
  if (next === 'backup') updateBackupStats();
  if (next === 'booster' && window.initBooster) window.initBooster();
  if (next === 'pageCreator') {
    if (window.initPageCreator) window.initPageCreator();
    if (window.renderPageCreatorProfiles) window.renderPageCreatorProfiles();
  }
  if (next === 'fbCreator' && window.initFbCreator) {
    window.initFbCreator();
  }
  renderProfileList();
}

function leaveWorkflow(key) {
  if (page !== key) return;
  if (workflowOrigin === 'detail' && state.current?.name === state.selected && state.current) showPage('detail');
  else showPage(workflowOrigin === 'profiles' ? 'profiles' : 'dashboard');
  $('btn-' + key).focus();
}

function renderDetail(p) {
  showPage('detail');
  $('d-name').textContent = p.name;
  $('d-platform').textContent = p.browserPlatform || (p.isMobile ? 'Android' : 'Windows');

  const hw = p.hardware || {};
  const dev = p.device || {};
  $('kv-device').innerHTML = kv([
    ['Type', p.isMobile ? 'Mobile' : 'Desktop'],
    ['Platform', p.browserPlatform],
    ['Device name', dev.name],
    ['CPU cores', hw.cpu],
    ['RAM (GB)', hw.ram]
  ]);

  populateProxy(p.proxy);
  if ($('d-folder')) $('d-folder').value = p.folder || 'General';

  const up = p.lastUpload;
  const cardUpload = $('card-last-upload');
  if (cardUpload) {
    if (up && up.timestamp) {
      cardUpload.classList.remove('hidden');
      $('kv-upload').innerHTML = kv([
        ['Result', up.state],
        ['Time', new Date(up.timestamp).toLocaleString()],
        ['Published Page(s)', (up.publishedPages || []).join(', ') || 'None'],
        ['Summary', up.summary || '—'],
        ['Error', up.error || 'None']
      ]);
    } else {
      cardUpload.classList.remove('hidden');
      $('kv-upload').innerHTML = '<p class="muted" style="padding:10px 0;">No Reels upload recorded for this profile yet.</p>';
    }
  }

  setStatus();
}

function populateProxy(px = {}) {
  $('f-proxy-scheme').value = px?.scheme || 'http';
  $('f-proxy-host').value = px?.host || '';
  $('f-proxy-port').value = px?.port || '';
  $('f-proxy-user').value = px?.username || '';
  $('f-proxy-pass').value = px?.password || '';
}

function setStatus() {
  renderUidControls();
  const p = state.profiles.find((x) => x.name === state.selected);
  const pill = $('d-status');
  const btn = $('btn-start');
  btn.disabled = !p || state.pending.has(state.selected) || ['starting', 'stopping'].includes(p.state);
  if (!p) {
    pill.className = 'pill stopped';
    pill.textContent = 'stopped';
    btn.textContent = 'Start';
    return;
  }
  if (p.running) {
    pill.className = 'pill running';
    pill.textContent = 'running';
    btn.textContent = 'Stop';
  } else if (['starting', 'stopping'].includes(p.state)) {
    pill.className = 'pill starting';
    pill.textContent = p.state;
    btn.textContent = p.state === 'starting' ? 'Starting…' : 'Stopping…';
  } else {
    pill.className = 'pill stopped';
    pill.textContent = 'stopped';
    btn.textContent = 'Start';
  }
}

let refreshVersion = 0;
async function refreshProfiles() {
  const version = ++refreshVersion;
  const data = await api.get('/profiles');
  if (version !== refreshVersion) return;
  state.profiles = data.list;
  if ($('chk-auto-delete-24h') && typeof data.autoDelete24h === 'boolean') {
    $('chk-auto-delete-24h').checked = data.autoDelete24h;
  }
  $('connection-status').textContent = 'Connected';
  $('connection-status').classList.remove('offline');
  for (const selection of [state.checked, state.uploadChecked]) {
    for (const name of selection) {
      if (!state.profiles.some(p => p.name === name)) selection.delete(name);
    }
  }
  if (!state.profiles.some((p) => p.name === state.selected)) {
    state.selected = null;
    state.current = null;
    if (page === 'detail') showPage('dashboard');
  }
  renderProfileList();
  updateFolderSelects();
  setStatus();
  if (page === 'pageCreator' && window.renderPageCreatorProfiles) {
    window.renderPageCreatorProfiles();
  }
}
window.refreshProfiles = refreshProfiles;

let selectionVersion = 0;
async function selectProfile(name) {
  const version = ++selectionVersion;
  state.selected = name;
  state.current = null;
  if (page === 'detail') showPage('profiles');
  const p = await api.get('/profiles/' + encodeURIComponent(name));
  if (version !== selectionVersion || state.selected !== name) return;
  state.current = p;
  renderDetail(p);
  $('d-name').focus();
}

async function toggleStart(name = state.selected) {
  const profile = state.profiles.find((p) => p.name === name);
  if (!profile || state.pending.has(name) || ['starting', 'stopping'].includes(profile.state)) return;
  const action = profile.running ? 'stop' : 'start';
  state.pending.add(name);
  profile.state = action === 'start' ? 'starting' : 'stopping';
  renderProfileList();
  updateFolderSelects();
  setStatus();
  try {
    await api.post('/profiles/' + encodeURIComponent(name) + '/' + action);
    toast(action === 'start' ? 'Profile started' : 'Profile stopped');
  } catch (error) { showError(error); }
  finally {
    state.pending.delete(name);
    await refreshProfiles().catch(showError);
    setStatus();
  }
}

async function deleteProfile() {
  const name = state.selected;
  if (!name) return;
  const ok = await confirmDialog(
    'Delete profile?',
    'Delete "' + name + '" and all of its browser data? This cannot be undone.',
    'Delete'
  );
  if (!ok) return;
  try {
    await api.del('/profiles/' + encodeURIComponent(name));
    state.checked.delete(name);
    state.selected = null;
    await refreshProfiles();
    if (page === 'detail') showPage('dashboard');
    toast('Profile deleted');
  } catch (e) {
    toast('Delete failed: ' + e.message, true);
  }
}

async function bulkDelete() {
  const names = [...state.checked];
  if (!names.length) return;
  const ok = await confirmDialog(
    'Delete ' + names.length + ' profiles?',
    'This will remove these profiles and all of their browser data:\n' + names.join(', ') + '\n\nThis cannot be undone.',
    'Delete all'
  );
  if (!ok) return;
  try {
    const res = await api.post('/profiles/delete-many', { names });
    for (const n of res.deleted) state.checked.delete(n);
    if (state.selected && res.deleted.includes(state.selected)) {
      state.selected = null;
      if (page === 'detail') showPage('dashboard');
    }
    await refreshProfiles();
    toast('Deleted ' + res.deleted.length + ' profile(s)');
  } catch (e) {
    toast('Delete failed: ' + e.message, true);
  }
}

async function stopAll() {
  const btn = $('btn-stop-all');
  if (btn) btn.textContent = 'Stopping…';
  try {
    const res = await api.post('/stop-all');
    state.pending.clear();
    if (window.stopFbCreatorPolling) window.stopFbCreatorPolling();
    await refreshProfiles(state.selected);
    const extra = [];
    if (res?.fbCancelled) extra.push(`${res.fbCancelled} FB Creator`);
    if (res?.pageCancelled) extra.push(`${res.pageCancelled} Page Creator`);
    if (res?.uploadCancelled) extra.push(`${res.uploadCancelled} Upload`);
    toast(`🛑 Stopped all running browsers${extra.length ? ' & ' + extra.join(', ') + ' job(s)' : ''}!`);
  } finally {
    if (btn) btn.textContent = 'Stop all';
  }
}

async function manualRefresh() {
  const btn = $('btn-retry');
  if (btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.style.opacity = '0.5';
  }
  const statusEl = $('connection-status');
  if (statusEl) {
    statusEl.textContent = 'Reloading…';
    statusEl.classList.remove('offline');
  }
  state.pending.clear();
  try {
    if (window.fsApp?.restartApp) {
      window.fsApp.restartApp().catch(() => {});
      return;
    }
    await api.post('/app/reset').catch(() => {});
    window.location.reload();
  } catch (error) {
    try {
      await refreshProfiles();
      toast(`🔄 Refreshed (${state.profiles.length} profile${state.profiles.length === 1 ? '' : 's'})`);
    } catch {
      if (statusEl) {
        statusEl.textContent = 'Offline · retrying';
        statusEl.classList.add('offline');
      }
      showError(error);
    }
    if (btn) {
      btn.disabled = false;
      btn.style.opacity = '';
    }
  }
}

function selectDevice(type) {
  state.deviceType = type;
  $('dev-windows').classList.toggle('selected', type === 'Windows');
  $('dev-android').classList.toggle('selected', type === 'Android');
  $('idev-windows').classList.toggle('selected', type === 'Windows');
  $('idev-android').classList.toggle('selected', type === 'Android');
  for (const card of document.querySelectorAll('.devcard')) card.setAttribute('aria-pressed', String(card.classList.contains('selected')));
}

async function openCreate() {
  if (page === 'create') return;
  selectionVersion++;
  selectDevice('Windows');
  $('c-name').value = '';
  showPage('create');
  $('create-title').focus();
}

function closeCreate() {
  leaveWorkflow('create');
}

async function doCreate() {
  const btn = $('c-create');
  btn.disabled = true;
  btn.textContent = 'Creating…';
  const origin = selectionVersion;
  try {
    const folder = $('c-folder')?.value.trim() || 'General';
    const res = await api.post('/profiles', {
      browserPlatform: state.deviceType,
      name: $('c-name').value.trim() || undefined,
      folder
    });
    toast('Profile "' + res.profile.name + '" created in ' + folder);
    await refreshProfiles();
    if (page === 'create' && origin === selectionVersion) await selectProfile(res.profile.name);
  } catch (e) {
    toast('Create failed: ' + e.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Create';
  }
}

async function saveFolder() {
  const name = state.selected;
  if (!name) return;
  const folder = $('d-folder').value.trim() || 'General';
  try {
    await api.post('/profiles/' + encodeURIComponent(name) + '/folder', { folder });
    toast('Folder updated to "' + folder + '"');
    await refreshProfiles();
  } catch (e) {
    toast('Failed to update folder: ' + e.message, true);
  }
}

async function moveSelectedToFolder() {
  const names = Array.from(state.checked);
  if (!names.length) {
    toast('Please select at least one profile to move.', true);
    return;
  }
  const folder = await promptDialog(
    '📁 Move Profiles to Folder',
    `Move ${names.length} selected profile(s) to folder:`,
    'General',
    'Enter or select folder name...',
    'Move Profiles'
  );
  if (folder === null) return;
  const targetFolder = folder.trim() || 'General';
  try {
    const res = await api.post('/profiles/set-folder', { names, folder: targetFolder });
    toast(`Moved ${res.updated || names.length} profile(s) to "${targetFolder}"`);
    await refreshProfiles();
  } catch (err) {
    toast('Move failed: ' + err.message, true);
  }
}

async function saveProxy() {
  const name = state.selected;
  if (!name) return;
  const host = $('f-proxy-host').value.trim();
  const proxy = host
    ? {
        scheme: $('f-proxy-scheme').value,
        host,
        port: Number($('f-proxy-port').value || 80),
        username: $('f-proxy-user').value.trim() || undefined,
        password: $('f-proxy-pass').value || undefined
      }
    : null;
  try {
    await api.post('/profiles/' + encodeURIComponent(name) + '/proxy', { proxy });
    toast('Proxy saved');
    await refreshProfiles();
    if (state.selected === name) {
      const updated = await api.get('/profiles/' + encodeURIComponent(name));
      if (state.selected === name) {
        state.current = updated;
        if (page === 'detail') renderDetail(updated);
        else populateProxy(updated.proxy);
      }
    }
  } catch (e) {
    toast('Save failed: ' + e.message, true);
  }
}

let toastTimer = null;
function toast(msg, isError) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.borderColor = isError ? 'var(--red)' : 'var(--green)';
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
}
window.toast = toast;

let importController = null;

async function openImport() {
  if (page === 'import') return;
  selectionVersion++;
  selectDevice('Windows');
  $('i-cookies').value = '';
  showPage('import');
  $('import-title').focus();
}

function closeImport() {
  importController?.abort();
  $('i-cookies').value = '';
  leaveWorkflow('import');
}

async function doImport() {
  if (importController) return;
  const controller = new AbortController();
  importController = controller;
  const btn = $('i-import');
  btn.disabled = true;
  btn.textContent = 'Importing…';
  const origin = selectionVersion;
  try {
    const folder = $('i-folder')?.value.trim() || 'General';
    const res = await api.post('/profiles/import-cookies', {
      browserPlatform: state.deviceType,
      text: $('i-cookies').value,
      folder
    }, controller.signal);
    importController = null;
    const saved = res.created.filter(profile => profile.passwordSaved).length;
    $('i-cookies').value = '';
    toast(`Imported ${res.created.length} profile(s) into "${folder}"${saved ? ` · ${saved} Facebook password(s) saved` : ''}`);
    if (origin === selectionVersion) closeImport();
    await refreshProfiles();
  } catch (e) {
    if (!controller.signal.aborted) toast('Import failed: ' + e.message, true);
  } finally {
    importController = null;
    btn.disabled = false;
    btn.textContent = 'Import';
  }
}

let uploadJob = null;
let uploadPollTimer = null;

function openUpload() {
  if (page === 'upload') return;
  selectionVersion++;
  showPage('upload');
  $('upload-title').focus();
  if (uploadJob && !uploadPollTimer && !$('u-stop').classList.contains('hidden')) pollUpload();
}

function closeUpload() {
  leaveWorkflow('upload');
}

async function startUpload() {
  const videoLines = $('u-video').value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!videoLines.length) { toast('Choose at least one video file', true); return; }
  const useAll = $('u-all').checked;
  const profiles = useAll ? 'all' : [...state.uploadChecked];
  if (!useAll && !profiles.length) { toast('No profiles selected', true); return; }
  const parallel = updateParallel($('u-parallel').value);
  $('u-start').disabled = true;
  try {
    const antiCopyright = $('u-anti-copyright') ? $('u-anti-copyright').checked : true;
    const humanize = $('u-humanize') ? $('u-humanize').checked : true;
    const res = await api.post('/upload/start', {
      videoPaths: videoLines,
      title: $('u-title').value.trim(),
      description: $('u-desc').value.trim(),
      firstComment: $('u-comment')?.value?.trim() || '',
      antiCopyright,
      humanize,
      profiles,
      parallel
    });
    uploadJob = res.jobId;
    toast(`Upload started: ${res.profileCount} profiles × ${res.videoCount} videos, ${res.parallel} parallel`);
    $('u-status').classList.remove('hidden');
    $('u-stop').classList.remove('hidden');
    $('u-status').textContent = 'Loading upload status…';
    clearTimeout(uploadPollTimer);
    uploadPollTimer = null;
    selectionVersion++;
    showPage('dashboard');
  } catch (e) {
    toast('Upload failed to start: ' + e.message, true);
  } finally {
    $('u-start').disabled = false;
  }
}

window.retryUploadBatch = function({ videoPaths, title, description, firstComment, profileNames, parallel }) {
  if (Array.isArray(videoPaths) && videoPaths.length) {
    $('u-video').value = videoPaths.join('\n');
    try { localStorage.setItem('reels-u-video', $('u-video').value); } catch {}
    window.updateVideoCount?.();
  }
  if (title !== undefined) {
    $('u-title').value = title || '';
    try { localStorage.setItem('reels-u-title', title || ''); } catch {}
  }
  if (description !== undefined) {
    $('u-desc').value = description || '';
    try { localStorage.setItem('reels-u-desc', description || ''); } catch {}
  }
  if (firstComment !== undefined && $('u-comment')) {
    $('u-comment').value = firstComment || '';
    try { localStorage.setItem('reels-u-comment', firstComment || ''); } catch {}
  }
  if (parallel) updateParallel(parallel);

  if (Array.isArray(profileNames) && profileNames.length) {
    $('u-selected').checked = true;
    $('u-all').checked = false;
    state.uploadChecked.clear();
    for (const name of profileNames) state.uploadChecked.add(name);
  } else {
    $('u-all').checked = true;
    $('u-selected').checked = false;
  }
  renderUploadPicker();
  selectionVersion++;
  showPage('upload');
  toast('Loaded upload session. Click "Start Upload" when ready to retry.');
};

async function pollUpload() {
  if (!uploadJob || $('upload-modal').classList.contains('hidden')) { uploadPollTimer = null; return; }
  const id = uploadJob;
  try {
    const job = await api.get('/upload/status/' + encodeURIComponent(id));
    if (id !== uploadJob) return;
    renderUploadStatus(job);
    if (['done','needs_review','cancelled'].includes(job.state)) {
      toast(job.state === 'done' ? 'Upload job finished' : job.state === 'needs_review' ? 'Upload batch needs review' : 'Upload job cancelled');
      $('u-stop').classList.add('hidden');
      uploadPollTimer = null;
      return;
    }
  } catch (e) {}
  uploadPollTimer = setTimeout(pollUpload, 2000);
}

const UPLOAD_LABELS = {
  queued: 'queued', launching: 'launching', scanning: 'scanning Account Status', navigating: 'navigating',
  uploading: 'uploading', ready: 'check composer', waiting_publish: 'waiting for Publish', publishing: 'Publish clicked', accepted: 'accepted by Facebook', submitted: 'publishing unconfirmed', done: 'published', all_skipped: 'all profiles skipped (no uploads ran)', skipped: 'no eligible Pages', failed: 'failed', cancelled: 'cancelled'
};

const PAGE_LABELS = {
  queued: 'queued', skipped: 'skipped', uploading: 'uploading', published: 'published', accepted: 'accepted by Facebook', submitted: 'publishing unconfirmed', ready: 'needs review', failed: 'failed'
};

const jobCache = new Map();

function copyUploadReport(jobId) {
  const job = jobCache.get(jobId);
  if (!job) { toast('Report data not found', true); return; }
  const when = new Date(job.createdAt).toLocaleString();
  const published = [];
  const skipped = [];
  const failed = [];
  for (const t of job.tasks) {
    const profile = state.profiles.find(p => p.name === t.name);
    const title = profile ? profileDisplay(profile, 'number').title + ` (${profile.name})` : t.name;
    const okPages = (t.pages || []).filter(p => p.state === 'published' || p.state === 'accepted').map(p => p.name).join(', ');
    if (['done', 'accepted'].includes(t.state) || okPages) {
      published.push(`${title} -> Page: ${okPages || 'OK'}`);
    } else if (t.state === 'skipped') {
      skipped.push(`${title}: ${t.error || 'No managed Page found'}`);
    } else if (t.state === 'failed' || t.state === 'ready') {
      failed.push(`${title}: ${t.error || 'Failed'}`);
    } else {
      skipped.push(`${title}: ${t.state}`);
    }
  }
  const reportText = [
    `=== Reels Upload Report ===`,
    `Date: ${when}`,
    `Total Profiles: ${job.tasks.length}`,
    `Published: ${published.length}`,
    `Skipped: ${skipped.length}`,
    `Failed: ${failed.length}`,
    ``,
    published.length ? `[ Published Profiles (${published.length}) ]\n` + published.map(s => '  • ' + s).join('\n') : '',
    skipped.length ? `\n[ Skipped Profiles (${skipped.length}) ]\n` + skipped.map(s => '  • ' + s).join('\n') : '',
    failed.length ? `\n[ Failed Profiles (${failed.length}) ]\n` + failed.map(s => '  • ' + s).join('\n') : ''
  ].filter(Boolean).join('\n');
  navigator.clipboard.writeText(reportText).then(() => {
    toast('Report copied to clipboard!');
  }).catch(() => {
    toast('Could not copy report', true);
  });
}

function uploadStatusMarkup(job) {
  jobCache.set(job.id, job);
  const finished = job.tasks.filter(t => t.settled ?? ['done', 'accepted', 'submitted', 'skipped', 'failed', 'ready', 'cancelled'].includes(t.state)).length;
  const publishedCount = job.tasks.filter(t => ['done', 'accepted'].includes(t.state) || (t.pages && t.pages.some(p => p.state === 'published' || p.state === 'accepted'))).length;
  const skippedCount = job.tasks.filter(t => t.state === 'skipped').length;
  const failedCount = job.tasks.filter(t => t.state === 'failed' || t.state === 'ready').length;

  const summaryBar = `
    <div class="upload-summary-bar">
      <span class="summary-badge badge-published">✅ ${publishedCount} Published</span>
      <span class="summary-badge badge-skipped">⚠️ ${skippedCount} Skipped</span>
      <span class="summary-badge badge-failed">❌ ${failedCount} Failed</span>
      <button class="btn-ghost btn-copy-report" data-jobid="${escapeHtml(job.id)}" type="button" title="Copy detailed batch report to clipboard">📋 Copy Report</button>
    </div>
  `;

  return `<div class="upload-head">${escapeHtml(job.state === 'needs_review' ? 'finished with issues' : job.state === 'all_skipped' ? 'all profiles skipped (no uploads ran)' : job.state)} · ${finished}/${job.tasks.length} profiles finished</div>
    <progress aria-label="Profiles finished" value="${finished}" max="${job.tasks.length || 1}"></progress>` +
    summaryBar +
    job.tasks.map(t => {
      const message = t.error || t.log?.at(-1) || '';
      const profile = state.profiles.find(p => p.name === t.name);
      const title = profile ? profileDisplay(profile, $('picker-format').value).title : t.name;
      const pageLine = (t.pages || []).map(p => {
        const label = p.state === 'skipped' && p.status === 'warning' ? 'skipped · warning' : PAGE_LABELS[p.state] || p.state;
        const tip = p.error ? ` title="${escapeHtml(p.error)}"` : '';
        return `<span class="upload-page upload-page-${escapeHtml(p.state)}"${tip}>${escapeHtml(p.name)} · ${escapeHtml(label)}</span>`;
      }).join('');
      return `<div class="upload-row upload-${escapeHtml(t.state)}"><span class="upload-name" title="${escapeHtml(t.name)}">${escapeHtml(title)}</span>
        <span class="upload-state">${escapeHtml(UPLOAD_LABELS[t.state] || t.state)}</span>
        <span class="upload-log">${escapeHtml(message)}</span>${pageLine ? `<div class="upload-pages">${pageLine}</div>` : ''}</div>`;
    }).join('');
}

function renderUploadStatus(job) {
  $('u-status').innerHTML = uploadStatusMarkup(job);
}

let monitorVersion = 0;
let monitorTimer;
function scheduleDashboardMonitor() {
  clearTimeout(monitorTimer);
  const version = ++monitorVersion;
  if (page === 'dashboard') refreshDashboardUploads(version);
}

async function refreshDashboardUploads(version) {
  try {
    const { jobs } = await api.get('/upload/status');
    if (version !== monitorVersion) return;
    // Keep active jobs and the most recent result visible after navigation or a reload.
    const visible = jobs.filter((job, i) => job.state === 'running' || i === jobs.length - 1).reverse();
    const details = await Promise.all(visible.map(job => api.get('/upload/status/' + encodeURIComponent(job.id))));
    if (version !== monitorVersion) return;
    $('dashboard-feedback').textContent = details.length ? '' : 'No Reels uploads yet.';
    $('dashboard-jobs').innerHTML = details.map(job => {
      const when = new Date(job.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      return `<article><h4>Upload · ${escapeHtml(when)}</h4>${uploadStatusMarkup(job)}</article>`;
    }).join('');
  } catch {
    if (version === monitorVersion) $('dashboard-feedback').textContent = 'Upload status is unavailable. Retrying…';
  } finally {
    if (version === monitorVersion) monitorTimer = setTimeout(() => refreshDashboardUploads(version), 2000);
  }
}

async function stopUpload() {
  if (!uploadJob) return;
  try {
    await api.post('/upload/stop/' + encodeURIComponent(uploadJob));
    toast('Upload job stopped');
    const job = await api.get('/upload/status/' + encodeURIComponent(uploadJob));
    renderUploadStatus(job);
  } catch (e) {
    toast('Stop failed: ' + e.message, true);
  }
}

async function pollWarmupStatus(jobId) {
  const btn = $('directory-warmup');
  try {
    const res = await api.get('/profiles/warmup/status?id=' + encodeURIComponent(jobId));
    const status = res.status;
    if (!status) return;

    if (status.status === 'running') {
      const doneCount = Object.values(status.results || {}).filter(r => r.status === 'done').length;
      if (btn) btn.textContent = `Warming up (${doneCount}/${status.profiles.length})…`;
      setTimeout(() => pollWarmupStatus(jobId), 2500);
    } else {
      toast(`Warm-up finished for ${status.profiles.length} profile(s)!`);
      if (btn) {
        btn.disabled = false;
        btn.textContent = '🎭 Warm-up Selected';
      }
    }
  } catch {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '🎭 Warm-up Selected';
    }
  }
}

async function updateBackupStats() {
  if ($('backup-stat-profiles')) {
    $('backup-stat-profiles').textContent = (state.profiles?.length || 0) + ' profiles';
  }
  if ($('backup-stat-campaigns')) {
    try {
      const res = await api.get('/campaigns');
      const count = Array.isArray(res) ? res.length : (res.campaigns?.length || 0);
      $('backup-stat-campaigns').textContent = count + ' campaigns';
    } catch {
      $('backup-stat-campaigns').textContent = '0 campaigns';
    }
  }
}

async function init() {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.btn-copy-report');
    if (btn && btn.dataset.jobid) {
      copyUploadReport(btn.dataset.jobid);
    }
  });
  $('btn-check-all').onclick = () => checkAllUids().catch(showError);
  if ($('btn-check-all-sessions')) $('btn-check-all-sessions').onclick = () => checkSessions().catch(showError);
  if ($('btn-quick-check-sessions')) $('btn-quick-check-sessions').onclick = () => checkSessions().catch(showError);
  $('btn-delete-dead').onclick = () => deleteDeadProfiles().catch(showError);
  if ($('btn-filter-delete-dead')) $('btn-filter-delete-dead').onclick = () => deleteDeadProfiles().catch(showError);
  if ($('directory-status-filter')) $('directory-status-filter').onchange = () => renderProfileList();
  $('btn-check-uid').onclick = async () => {
    if (!state.selected || state.checkingAll || state.deletingDead) return;
    const result = await checkOneUid(state.selected);
    if (result) toast(result.message, result.state === 'error');
  };
  if ($('btn-check-session')) $('btn-check-session').onclick = () => {
    if (state.selected) checkOneSession(state.selected).catch(showError);
  };
  const themeButton = $('theme-toggle');
  const appShellEl = $('app');
  const sidebarAutoBtn = $('btn-sidebar-autohide');
  const applySidebarAutoHide = (enabled) => {
    if (!appShellEl) return;
    appShellEl.classList.toggle('sidebar-autohide', enabled);
    if (sidebarAutoBtn) {
      sidebarAutoBtn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
      sidebarAutoBtn.title = enabled
        ? 'Sidebar Auto-Hide: ON (Hover to expand · Click to pin open)'
        : 'Sidebar Pinned Open (Click to enable Auto-Hide on hover)';
    }
  };
  let sidebarAutoHide = true;
  try {
    const savedAutoHide = localStorage.getItem('reels-sidebar-autohide');
    if (savedAutoHide !== null) sidebarAutoHide = savedAutoHide !== 'false';
  } catch {}
  applySidebarAutoHide(sidebarAutoHide);
  if (sidebarAutoBtn) {
    sidebarAutoBtn.onclick = () => {
      sidebarAutoHide = !sidebarAutoHide;
      try { localStorage.setItem('reels-sidebar-autohide', sidebarAutoHide ? 'true' : 'false'); } catch {}
      applySidebarAutoHide(sidebarAutoHide);
    };
  }
  const devLink = $('author-github-link');
  if (devLink) {
    devLink.onclick = (e) => {
      e.preventDefault();
      const url = devLink.href || 'https://github.com/faiyazsumon786';
      if (window.fsApp?.openExternal) window.fsApp.openExternal(url);
      else window.open(url, '_blank', 'noopener');
    };
  }
  const labelTheme = () => {
    const label = document.documentElement.dataset.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
    themeButton.setAttribute('aria-label', label);
    themeButton.title = label;
  };
  labelTheme();
  themeButton.onclick = () => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('reels-theme', theme); } catch {}
    labelTheme();
  };
  for (const key of ['dashboard', 'profiles', 'history', 'campaigns', 'slicer', 'voiceover', 'backup', 'booster', 'pageCreator', 'fbCreator']) {
    $('btn-' + key).onclick = () => {
      selectionVersion++;
      showPage(key);
    };
  }
  for (const prefix of ['directory', 'picker']) {
    for (const field of ['format', 'sort']) {
      const control = $(prefix + '-' + field);
      try {
        const saved = localStorage.getItem('reels-' + control.id);
        if ([...control.options].some(option => option.value === saved)) control.value = saved;
      } catch {}
      control.onchange = () => {
        try { localStorage.setItem('reels-' + control.id, control.value); } catch {}
        renderProfileList();
      };
    }
  }
  for (const id of ['u-title', 'u-desc', 'u-comment']) {
    const control = $(id);
    if (!control) continue;
    try {
      const saved = localStorage.getItem('reels-' + id);
      if (saved !== null) control.value = saved;
    } catch {}
    control.oninput = () => {
      try { localStorage.setItem('reels-' + id, control.value); } catch {}
    };
  }
  const antiCtrl = $('u-anti-copyright');
  if (antiCtrl) {
    try {
      const saved = localStorage.getItem('reels-anti-copyright');
      if (saved !== null) antiCtrl.checked = saved === 'true';
    } catch {}
    antiCtrl.onchange = () => {
      try { localStorage.setItem('reels-anti-copyright', antiCtrl.checked); } catch {}
    };
  }
  const humCtrl = $('u-humanize');
  if (humCtrl) {
    try {
      const saved = localStorage.getItem('reels-humanize');
      if (saved !== null) humCtrl.checked = saved === 'true';
    } catch {}
    humCtrl.onchange = () => {
      try { localStorage.setItem('reels-humanize', humCtrl.checked); } catch {}
    };
  }
  $('u-all').onchange = renderUploadPicker;
  $('u-selected').onchange = renderUploadPicker;
  $('picker-search').oninput = renderUploadPicker;
  $('picker-all').onchange = e => setUploadChecked(filteredProfiles('picker').map(p => p.name), e.target.checked);
  $('picker-clear').onclick = () => setUploadChecked([...state.uploadChecked], false);
  $('picker-list').onchange = e => setUploadChecked([e.target.dataset.name], e.target.checked);
  $('parallel-less').onclick = () => updateParallel(Number($('u-parallel').value) - 1);
  $('parallel-more').onclick = () => updateParallel(Number($('u-parallel').value) + 1);
  $('u-parallel').onchange = () => updateParallel($('u-parallel').value);
  updateParallel($('u-parallel').value);
  $('dashboard-upload').onclick = openUpload;
  $('directory-search').oninput = () => { renderDirectory(); renderBulkBar(); };
  if ($('directory-folder')) $('directory-folder').onchange = () => { renderDirectory(); renderBulkBar(); };
  if ($('btn-create-folder')) $('btn-create-folder').onclick = createFolder;
  if ($('btn-manage-folders')) $('btn-manage-folders').onclick = openManageFolders;
  if ($('manage-folders-close')) $('manage-folders-close').onclick = closeManageFolders;
  if ($('manage-folders-modal')) $('manage-folders-modal').onclick = (e) => {
    if (e.target === $('manage-folders-modal')) closeManageFolders();
  };
  if ($('btn-modal-new-folder')) $('btn-modal-new-folder').onclick = async () => {
    await createFolder();
    renderManageFoldersList();
  };
  if ($('folders-list-container')) {
    $('folders-list-container').onclick = async (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const action = btn.dataset.folderAction;
      const folder = btn.dataset.folder;
      if (action === 'rename') await renameFolder(folder);
      else if (action === 'delete') await deleteFolder(folder, Number(btn.dataset.count) || 0);
    };
  }
  if ($('directory-move')) $('directory-move').onclick = moveSelectedToFolder;
  const exportFolderAccounts = async (format) => {
    const folder = $('directory-folder')?.value || '';
    const params = new URLSearchParams({ format });
    if (folder) params.set('folder', folder);
    try {
      const res = await fetch(`${API_BASE}/api/profiles/export?${params.toString()}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Export failed');
      }
      const blob = await res.blob();
      const disp = res.headers.get('Content-Disposition') || '';
      const nameMatch = /filename="([^"]+)"/i.exec(disp);
      const ext = format === 'csv' ? 'csv' : 'xlsx';
      const safeName = (folder || 'All-Folders').replace(/[^A-Za-z0-9._-]+/g, '_');
      const fileName = nameMatch ? nameMatch[1] : `Accounts-${safeName}-${new Date().toISOString().slice(0, 10)}.${ext}`;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast(`Downloaded ${folder ? `folder "${folder}"` : 'all folders'} (${format.toUpperCase()})!`);
    } catch (err) {
      toast(err.message || 'Export failed', true);
    }
  };
  if ($('btn-export-folder-excel')) $('btn-export-folder-excel').onclick = () => exportFolderAccounts('excel');
  if ($('btn-export-folder-csv')) $('btn-export-folder-csv').onclick = () => exportFolderAccounts('csv');

  if ($('chk-auto-delete-24h')) {
    $('chk-auto-delete-24h').onchange = async (e) => {
      const enabled = !!e.target.checked;
      try {
        const res = await api.post('/profiles/auto-delete-config', { enabled, runNow: enabled });
        if (enabled) {
          const msg = res.deletedCount > 0 || res.orphansRemoved > 0
            ? `🧹 Auto-Delete (>24h) ON — cleaned ${res.deletedCount} expired profile(s) & ${res.orphansRemoved} orphan folder(s)!`
            : '🧹 Auto-Delete (>24h) enabled! Any fb-create profile older than 24h will be removed automatically.';
          toast(msg);
          if (res.deletedCount > 0) await refreshProfiles();
        } else {
          toast('Auto-Delete (>24h) paused.');
        }
      } catch (err) {
        toast('Failed to update Auto-Delete setting: ' + err.message, true);
      }
    };
  }

  if ($('btn-profiles-export-selected')) {
    $('btn-profiles-export-selected').onclick = async () => {
      const names = [...state.checked];
      if (!names.length) return toast('Please select at least one profile', true);
      try {
        const res = await fetch(`${API_BASE}/api/profiles/export-selected`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ names, format: 'excel' })
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || 'Selected export failed');
        }
        const blob = await res.blob();
        const disp = res.headers.get('Content-Disposition') || '';
        const nameMatch = /filename="([^"]+)"/i.exec(disp);
        const fileName = nameMatch ? nameMatch[1] : `Selected-Accounts-${new Date().toISOString().slice(0, 10)}.xlsx`;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = fileName;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        toast(`Downloaded Excel for ${names.length} selected account(s)!`);
      } catch (err) {
        toast(err.message || 'Export failed', true);
      }
    };
  }

  if ($('btn-profiles-copy-selected')) {
    $('btn-profiles-copy-selected').onclick = async () => {
      const names = [...state.checked];
      if (!names.length) return toast('Please select at least one profile', true);
      try {
        const res = await fetch(`${API_BASE}/api/profiles/export-selected`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ names, format: 'json' })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !Array.isArray(data.rows)) throw new Error(data.error || 'Copy failed');
        const include2fa = data.rows.some(r => r.twoFactor && r.twoFactor.toUpperCase() !== 'N/A');
        const tsv = data.rows.map(r => (
          include2fa
            ? [r.number || '', r.uid || '', r.pass || '', r.twoFactor || '', r.cookies || '']
            : [r.number || '', r.uid || '', r.pass || '', r.cookies || '']
        ).join('\t')).join('\n');
        await navigator.clipboard.writeText(tsv);
        toast(`Copied ${data.rows.length} selected row(s) (${include2fa ? 'Number | UID | Pass | 2FA | Cookies' : 'Number | UID | Pass | Cookies'})!`);
      } catch (err) {
        toast(err.message || 'Copy failed', true);
      }
    };
  }

  if ($('btn-profiles-sync-sheet')) {
    $('btn-profiles-sync-sheet').onclick = async () => {
      const btn = $('btn-profiles-sync-sheet');
      const names = [...state.checked];
      const sheetUrl = (localStorage.getItem('reels-fc-sheet-url') || '').trim();
      btn.disabled = true;
      btn.textContent = '⏳ Syncing...';
      try {
        const res = await fetch(`${API_BASE}/api/profiles/sync-sheet`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ names, sheetUrl })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Sync failed');
        await refreshProfiles();
        if (data.failed > 0) {
          toast(`Synced: ${data.synced || 0}, Failed: ${data.failed} (${data.lastError || 'Check connection'})`, true);
        } else if ((data.synced || 0) === 0) {
          toast('All pending/selected profiles are already synced to Google Sheet!');
        } else {
          toast(`Synced ${data.synced} account(s) to Live Google Sheet!`);
        }
      } catch (err) {
        toast(err.message || 'Sync failed', true);
      } finally {
        btn.disabled = false;
        renderBulkBar();
      }
    };
  }
  if ($('btn-save-folder')) $('btn-save-folder').onclick = saveFolder;
  $('directory-all').onchange = (e) => setChecked(directoryProfiles().map(p => p.name), e.target.checked);
  $('directory-rows').onchange = (e) => setChecked([e.target.dataset.name], e.target.checked);
  $('directory-rows').onclick = (e) => {
    const button = e.target.closest('button');
    if (!button || button.disabled) return;
    if (button.dataset.action === 'toggle') return toggleStart(button.dataset.name).catch(showError);
    else if (button.dataset.action === 'info') return selectProfile(button.dataset.name).catch(showError);
  };
  $('directory-clear').onclick = () => setChecked([...state.checked], false);
  $('directory-check').onclick = () => checkAllUids([...state.checked]).catch(showError);
  if ($('directory-check-session')) $('directory-check-session').onclick = () => checkSessions([...state.checked]).catch(showError);
  $('directory-delete').onclick = bulkDelete;
  if ($('directory-warmup')) {
    $('directory-warmup').onclick = async () => {
      const selected = [...state.checked];
      if (!selected.length) {
        toast('Please select at least one profile to warm-up', true);
        return;
      }
      $('directory-warmup').disabled = true;
      $('directory-warmup').textContent = 'Starting Warm-up…';
      try {
        const res = await api.post('/profiles/warmup', {
          profiles: selected,
          durationSeconds: 30,
          parallel: 2
        });
        toast(`Warm-up started for ${selected.length} profile(s). Simulating human browsing...`);
        pollWarmupStatus(res.jobId);
      } catch (e) {
        toast('Failed to start warm-up: ' + e.message, true);
        $('directory-warmup').disabled = false;
        $('directory-warmup').textContent = '🎭 Warm-up Selected';
      }
    };
  }
  $('welcome-create').onclick = openCreate;
  $('welcome-import').onclick = openImport;
  $('btn-create').onclick = openCreate;
  $('btn-import').onclick = openImport;
  $('btn-upload').onclick = openUpload;
  $('u-start').onclick = () => startUpload().catch(showError);
  $('u-close').onclick = closeUpload;
  $('u-stop').onclick = () => stopUpload().catch(showError);
  $('u-browse').onclick = async () => {
    if (window.fsApp?.pickVideo) {
      const files = await window.fsApp.pickVideo();
      if (files && files.length) {
        $('u-video').value = files.join('\n');
        try { localStorage.setItem('reels-u-video', $('u-video').value); } catch {}
        window.updateVideoCount?.();
      }
    } else {
      $('u-video').focus();
      toast('Enter video paths one per line (multi-select needs the desktop app)', true);
    }
  };
  window.updateVideoCount = () => {
    const lines = ($('u-video')?.value || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const countEl = $('u-video-count');
    if (countEl) {
      countEl.textContent = lines.length ? `🎬 ${lines.length} video${lines.length === 1 ? '' : 's'} selected` : 'No videos selected';
      countEl.className = lines.length ? 'h-badge h-badge-success' : 'h-badge h-badge-pill';
    }
  };
  $('u-video')?.addEventListener('input', () => {
    try { localStorage.setItem('reels-u-video', $('u-video').value); } catch {}
    window.updateVideoCount?.();
  });
  window.updateVideoCount();
  $('i-import').onclick = doImport;
  $('i-cancel').onclick = closeImport;
  $('c-create').onclick = doCreate;
  $('c-cancel').onclick = closeCreate;
  $('dev-windows').onclick = () => selectDevice('Windows');
  $('dev-android').onclick = () => selectDevice('Android');
  $('idev-windows').onclick = () => selectDevice('Windows');
  $('idev-android').onclick = () => selectDevice('Android');
  $('btn-start').onclick = () => toggleStart().catch(showError);
  $('btn-delete').onclick = deleteProfile;
  $('btn-stop-all').onclick = () => stopAll().catch(showError);
  $('btn-proxy-save').onclick = saveProxy;

  // Backup & Restore bindings
  let selectedBackupJson = null;
  if ($('btn-download-backup')) {
    $('btn-download-backup').onclick = async () => {
      try {
        const res = await fetch(API_BASE + '/api/backup/export');
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `LuminousTech-Backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        toast('Backup file downloaded successfully!');
      } catch (e) {
        toast('Failed to download backup: ' + e.message, true);
      }
    };
  }

  if ($('btn-select-backup-file')) {
    $('btn-select-backup-file').onclick = () => $('backup-file-input')?.click();
    $('backup-file-input')?.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          selectedBackupJson = JSON.parse(reader.result);
          const pCount = selectedBackupJson.profileCount || selectedBackupJson.profiles?.length || 0;
          const cCount = selectedBackupJson.campaignCount || selectedBackupJson.campaigns?.length || 0;
          $('backup-selected-file').innerHTML = `✅ Selected: <strong>${escapeHtml(file.name)}</strong> (${pCount} profiles, ${cCount} campaigns)`;
          $('btn-run-restore').disabled = false;
        } catch {
          toast('Invalid JSON backup file format', true);
          $('btn-run-restore').disabled = true;
        }
      };
      reader.readAsText(file);
    });
  }

  if ($('btn-run-restore')) {
    $('btn-run-restore').onclick = async () => {
      if (!selectedBackupJson) return;
      if (!confirm('Are you sure you want to restore? This will import all profiles and campaigns from the backup file.')) return;
      $('btn-run-restore').disabled = true;
      $('btn-run-restore').textContent = 'Restoring…';
      try {
        const res = await api.post('/backup/restore', selectedBackupJson);
        toast(`Restore complete! ${res.restoredProfiles} profile(s) and ${res.restoredCampaigns} campaign(s) restored.`);
        await refreshProfiles();
        showPage('profiles');
      } catch (e) {
        toast('Restore failed: ' + e.message, true);
      } finally {
        $('btn-run-restore').disabled = false;
        $('btn-run-restore').textContent = '📤 Restore System Now';
      }
    };
  }

  // Auto-Reply Modal bindings
  window.openCommentReply = (profileName, pageId, reelUrl) => {
    const modal = $('comment-reply-modal');
    if (!modal) return;
    const sel = $('cr-profile');
    if (sel) {
      sel.innerHTML = state.profiles.map(p => `<option value="${p.name}" ${p.name === profileName ? 'selected' : ''}>${p.name} (${p.uid || 'No UID'})</option>`).join('');
    }
    if (pageId && $('cr-url')) $('cr-url').value = pageId;
    if (reelUrl && $('cr-url')) $('cr-url').value = reelUrl;
    modal.classList.remove('hidden');
  };

  $('cr-cancel')?.addEventListener('click', () => $('comment-reply-modal')?.classList.add('hidden'));

  $('cr-start')?.addEventListener('click', async () => {
    const profileName = $('cr-profile')?.value;
    const targetUrl = $('cr-url')?.value.trim();
    const replyText = $('cr-reply')?.value.trim();
    const maxReplies = parseInt($('cr-max')?.value, 10) || 5;

    if (!profileName) { toast('Select a profile', true); return; }
    if (!targetUrl) { toast('Enter Page ID or Reel URL', true); return; }

    const logBox = $('cr-log-box');
    if (logBox) {
      logBox.classList.remove('hidden');
      logBox.textContent = 'Starting comment auto-reply session...';
    }
    const btnStart = $('cr-start');
    if (btnStart) {
      btnStart.disabled = true;
      btnStart.textContent = 'Engaging…';
    }

    try {
      const res = await api.post('/comments/reply', {
        profileName,
        pageId: targetUrl.startsWith('http') ? undefined : targetUrl,
        reelUrl: targetUrl.startsWith('http') ? targetUrl : undefined,
        spintaxReply: replyText || undefined,
        maxReplies
      });
      if (logBox) logBox.textContent += `\nSuccess: Sent ${res.repliesCount} replies on viewer comments!`;
      toast(`Auto-reply complete: ${res.repliesCount} comments engaged!`);
    } catch (e) {
      if (logBox) logBox.textContent += `\nError: ${e.message}`;
      toast('Auto-reply failed: ' + e.message, true);
    } finally {
      if (btnStart) {
        btnStart.disabled = false;
        btnStart.textContent = '🚀 Start Auto-Reply';
      }
    }
  });
  if ($('btn-retry')) $('btn-retry').onclick = () => manualRefresh();
  for (const id of ['btn-proxy-save', 'btn-stop-all', 'btn-delete', 'directory-delete']) {
    const button = $(id);
    if (!button || !button.onclick) continue;
    const action = button.onclick;
    button.onclick = async () => {
      if (button.disabled) return;
      button.disabled = true;
      try { await action(); } catch (error) { showError(error); }
      finally { button.disabled = id === 'directory-delete' && !state.checked.size; }
    };
  }
  const updateSplash = (msg, pct) => {
    const txt = $('splash-status-text');
    const bar = $('splash-progress-bar');
    if (txt) txt.textContent = msg;
    if (bar && pct !== undefined) bar.style.width = pct + '%';
  };

  // Failsafe: hide splash after 6 seconds even if network/polling hangs
  setTimeout(() => {
    const loader = $('app-loading-screen');
    if (loader && !loader.classList.contains('fade-out')) {
      loader.classList.add('fade-out');
      setTimeout(() => loader.remove(), 450);
    }
  }, 6000);

  try {
    updateSplash('Initializing workspace…', 35);
    scheduleDashboardMonitor();
    updateSplash('Loading profiles & sessions…', 70);
    await pollProfiles();
    updateSplash('Workspace ready!', 100);
  } finally {
    const loader = $('app-loading-screen');
    if (loader) {
      loader.classList.add('fade-out');
      setTimeout(() => loader.remove(), 450);
    }
  }
}

let pollTimer;
let polling = false;
async function pollProfiles() {
  if (polling) return;
  polling = true;
  clearTimeout(pollTimer);
  try { await refreshProfiles(); }
  catch (error) {
    $('connection-status').textContent = 'Offline · retrying';
    $('connection-status').classList.add('offline');
  } finally { polling = false; pollTimer = setTimeout(pollProfiles, 4000); }
}

// Keep keyboard focus inside the active dialog and restore it when closed.
let modalOpener;
const modalObserver = new MutationObserver((records) => {
  for (const { target } of records) {
    if (!target.classList.contains('hidden')) {
      modalOpener = document.activeElement;
      $('app').inert = true;
      target.querySelector('button, input, textarea')?.focus();
    } else if (!document.querySelector('.modal:not(.hidden)')) {
      $('app').inert = false;
      modalOpener?.focus();
    }
  }
});
for (const modal of document.querySelectorAll('.modal')) modalObserver.observe(modal, { attributes: true, attributeFilter: ['class'] });
document.addEventListener('keydown', (event) => {
  const modal = document.querySelector('.modal:not(.hidden)');
  if (!modal) {
    if (event.key === 'Escape' && ['create', 'import', 'upload'].includes(page)) leaveWorkflow(page);
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    if (modal.id === 'confirm-modal') $('confirm-no').click();
    else modal.classList.add('hidden');
  }
  if (event.key === 'Tab') {
    const controls = [...modal.querySelectorAll('button, input, select, textarea')].filter((el) => !el.disabled);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});

init().catch((e) => toast('Init failed: ' + e.message, true));
