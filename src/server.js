const fs = require('fs');
const path = require('path');
const http = require('http');
const { loadProfile, listProfiles } = require('./index');
const { startProfile, stopProfile, stopAll, listSessions } = require('./manager');
const { LIB, listDevices } = require('./presets');
const { generateRandomProfile, generateRandomUserAgent } = require('./random');
const { startUpload, cancelUpload, jobStatus, allJobs } = require('./uploader');
const {
  startScheduler,
  listCampaigns,
  saveCampaign,
  toggleCampaign,
  deleteCampaign,
  triggerCampaignRun,
  scanFolderVideos
} = require('./campaigns');
startScheduler();
const { profileUid, checkProfileUid, checkBatchProfileUids, getUidCheck, isDeletableDead, forgetUidCheck } = require('./uid-checker');
const { warmupBatch, getWarmupStatus } = require('./warmup');
const { splitVideo, getVideoDuration } = require('./splitter');
const { createFullBackup, restoreFullBackup } = require('./backup');
const { autoReplyComments } = require('./comment-reply');
const { generateSpeech, mergeVoiceover, VOICEOVER_DIR } = require('./voiceover');
const {
  getSmmConfig,
  saveSmmConfig,
  fetchSmmBalance,
  fetchSmmServices,
  placeSmmOrder,
  getSmmOrders,
  runFarmBoost,
  getFarmJob
} = require('./booster');
const {
  startPageCreationJob,
  getPageCreationJob,
  cancelPageCreationJob,
  cancelAllPageCreationJobs
} = require('./page-creator');
const {
  startFbCreatorJob,
  getFbCreatorJob,
  getActiveFbCreatorJobSummary,
  pauseFbCreatorJob,
  resumeFbCreatorJob,
  updateLiveFbCreatorJob,
  cancelFbCreatorJob,
  cancelAllFbCreatorJobs,
  setFbCreatorOtp,
  run2faAndExportForProfile,
  parseProxyInput,
  cleanupUncreatedCreatorProfiles,
  cleanupExpiredCreatorProfiles,
  startAutoDelete24hLoop,
  enqueueBackgroundDataDelete
} = require('./fb-creator');
const {
  GOOGLE_APPS_SCRIPT_CODE,
  LOCAL_CSV,
  LOCAL_JSON,
  csvEscape,
  formatLocalDateTime,
  loadSheetUrl,
  saveSheetUrl,
  loadAutoDelete24h,
  saveAutoDelete24h,
  testSheetWebhook,
  pushToLiveSheet,
  syncLocalAccountsToSheet,
  runPendingAutoSheetSyncOnce,
  startAutoSheetSyncLoop,
  loadLocalAccounts,
  loadCreatorReports,
  loadSettledPhoneDigits,
  fetchSheetSettledPhoneDigits,
  clearCreatorReports,
  fetchWithout2faPendingPages
} = require('./sheet-sync');
const { inspectPicFolder } = require('./profile-pic');
const { buildAccountsXlsxBuffer, buildCreatorReportsXlsxBuffer } = require('./xlsx-export');
const { inspectProxyLocation } = require('./geo');

const { ensureProfileNumbers, numberNewProfile } = require('./profile-numbers');
const { listMuMuDevices, launchMuMuInstances, shutdownMuMuInstances, launchScrcpyMirrors } = require('./mumu-creator');
const { checkProfileSession, checkBatchSessions } = require('./session-checker');
const { storageRoot } = require('./storage');
const PROFILES_DIR = path.join(storageRoot, 'profiles');
const FOLDERS_FILE = path.join(storageRoot, 'data', 'profile-folders.json');

function listFolders() {
  let saved = [];
  try {
    if (fs.existsSync(FOLDERS_FILE)) {
      saved = JSON.parse(fs.readFileSync(FOLDERS_FILE, 'utf8'));
    }
  } catch {}
  if (!Array.isArray(saved)) saved = [];
  const profileFolders = new Set(saved);
  profileFolders.add('General');
  try {
    if (fs.existsSync(PROFILES_DIR)) {
      const files = fs.readdirSync(PROFILES_DIR).filter(f => f.endsWith('.json'));
      for (const file of files) {
        try {
          const p = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, file), 'utf8'));
          if (p.folder && typeof p.folder === 'string' && p.folder.trim()) {
            profileFolders.add(p.folder.trim());
          }
        } catch {}
      }
    }
  } catch {}
  return Array.from(profileFolders).sort();
}

function saveFolders(foldersList) {
  try {
    fs.mkdirSync(path.join(storageRoot, 'data'), { recursive: true });
    fs.writeFileSync(FOLDERS_FILE, JSON.stringify(Array.from(new Set(foldersList)).sort(), null, 2));
  } catch {}
}
const GUI_DIR = path.resolve(__dirname, '..', 'gui');
const PORT = Number(process.env.PORT || 8899);

function readCreatedAccountsFallback() {
  const byProfile = new Map();
  const byUid = new Map();
  try {
    if (fs.existsSync(LOCAL_JSON)) {
      const list = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
      if (Array.isArray(list)) {
        for (const row of list) {
          if (row?.profileName) byProfile.set(String(row.profileName), row);
          if (row?.uid) byUid.set(String(row.uid), row);
        }
      }
    }
  } catch {}
  return { byProfile, byUid };
}

function buildFolderAccountsRows(folderFilter = '', namesFilter = null) {
  const { byProfile, byUid } = readCreatedAccountsFallback();
  const rows = [];
  const names = listProfiles();
  const profiles = [];

  for (const name of names) {
    if (namesFilter && !namesFilter.has(name)) continue;
    try {
      const p = loadProfile(name);
      const pFolder = (p.folder && typeof p.folder === 'string' && p.folder.trim()) ? p.folder.trim() : 'General';
      if (!namesFilter && folderFilter && pFolder !== folderFilter) continue;
      profiles.push({ name, p, folder: pFolder });
    } catch {}
  }

  profiles.sort((a, b) => (a.p.serialNumber || 0) - (b.p.serialNumber || 0) || a.name.localeCompare(b.name));

  for (const { name, p } of profiles) {
    const rawCookie = Array.isArray(p.importCookie) ? p.importCookie.join('; ') : String(p.importCookie || '');
    let uid = profileUid(p, name) || '';
    if (!uid && rawCookie) {
      const m = /(?:^|;\s*)c_user=(\d+)/.exec(rawCookie);
      if (m) uid = m[1];
    }
    const fallback = byProfile.get(name) || (uid ? byUid.get(String(uid)) : null);
    const createdStr = p.createdAt
      ? formatLocalDateTime(new Date(p.createdAt))
      : (fallback?.createdAt || '');
    const pageStr = p.createdPage?.pageName
      ? `Created (${p.createdPage.pageName})`
      : (fallback?.page || 'No Create');
    rows.push({
      number: String(p.phone || fallback?.number || '').replace(/^\+/, '').replace(/[\r\n]+/g, '').trim(),
      uid: String(uid || fallback?.uid || '').replace(/[\r\n]+/g, '').trim(),
      pass: String(p.password || fallback?.pass || '').replace(/[\r\n]+/g, ''),
      twoFactor: String(p.twoFactorSecret || fallback?.twoFactor || '').replace(/[\r\n]+/g, '').trim(),
      cookies: String(rawCookie || fallback?.cookies || '').replace(/[\r\n]+/g, ' ').trim(),
      page: pageStr,
      profileName: name,
      createdAt: createdStr
    });
  }
  return rows;
}

function buildProfilesCsvText(rows) {
  const include2fa = rows.some(r => {
    const val = String(r?.twoFactor || '').trim();
    return val && val.toUpperCase() !== 'N/A';
  });
  const csvLines = [include2fa ? 'Number,UID,Pass,2FA,Cookies,Page,Profile,Created At' : 'Number,UID,Pass,Cookies,Page,Profile,Created At'];
  for (const r of rows) {
    const cols = include2fa
      ? [csvEscape(r.number), csvEscape(r.uid), csvEscape(r.pass), csvEscape(r.twoFactor), csvEscape(r.cookies), csvEscape(r.page), csvEscape(r.profileName), csvEscape(r.createdAt)]
      : [csvEscape(r.number), csvEscape(r.uid), csvEscape(r.pass), csvEscape(r.cookies), csvEscape(r.page), csvEscape(r.profileName), csvEscape(r.createdAt)];
    csvLines.push(cols.join(','));
  }
  return '\uFEFF' + csvLines.join('\r\n') + '\r\n';
}

function send(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) {
        chunks.length = 0;
        reject(Object.assign(new Error('Request body exceeds 2 MB'), { status: 413 }));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const body = Buffer.concat(chunks).toString('utf8');
        const data = body ? JSON.parse(body) : {};
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected a JSON object');
        resolve(data);
      } catch { reject(Object.assign(new Error('Expected a valid JSON object'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function validName(name) {
  return typeof name === 'string' && name.length <= 120 && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name) && !name.endsWith('.') && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean);
  try {
    if (req.method === 'OPTIONS') return send(res, 200, {});

    if (url.pathname === '/api/presets') {
      const platforms = {
        Windows: { webgl: 'windows', mobile: false },
        macOS: { webgl: 'macos', mobile: false },
        Linux: { webgl: 'windows', mobile: false },
        Android: { webgl: 'mobile', mobile: true },
        iPhone: { webgl: 'mobile', mobile: true }
      };
      return send(res, 200, {
        platforms,
        devices: listDevices(),
        webglPresets: {
          mobile: LIB.webglPresets.mobile,
          windows: LIB.webglPresets.windows,
          macos: LIB.webglPresets.macos
        },
        uaDefaults: {
          Android: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.52 Mobile Safari/537.36',
          iPhone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
          Windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.52 Safari/537.36',
          macOS: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.52 Safari/537.36',
          Linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.52 Safari/537.36'
        },
        resolutions: {
          mobile: ['1080_2408', '1080_2340', '1080_1920', '720_1600', '720_1280', '1440_3120'],
          desktop: ['1920_1080', '1366_768', '2560_1440', '1536_864', '1280_720', '3840_2160']
        },
        locales: ['en-US', 'en-GB', 'es-419', 'pt-BR', 'de-DE', 'fr-FR', 'ja-JP', 'zh-CN', 'ar-SA', 'tr-TR', 'bn-BD', 'hi-IN', 'id-ID', 'vi-VN', 'th-TH', 'ru-RU']
      });
    }

    if (url.pathname === '/api/profiles/export' && req.method === 'GET') {
      const folder = (url.searchParams.get('folder') || '').trim();
      const format = (url.searchParams.get('format') || 'excel').trim().toLowerCase();
      const rows = buildFolderAccountsRows(folder);
      if (!rows.length) {
        return send(res, 404, { error: folder ? `No accounts found in folder "${folder}"` : 'No profiles found to export' });
      }
      const safeFolder = (folder || 'All-Folders').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'Accounts';
      const dateStr = new Date().toISOString().slice(0, 10);

      if (format === 'csv') {
        const csvText = buildProfilesCsvText(rows);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="Accounts-${safeFolder}-${dateStr}.csv"`,
          'Cache-Control': 'no-store'
        });
        return res.end(csvText);
      }

      const xlsxBuf = buildAccountsXlsxBuffer(rows, folder || 'All Folders');
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="Accounts-${safeFolder}-${dateStr}.xlsx"`,
        'Content-Length': xlsxBuf.length,
        'Cache-Control': 'no-store'
      });
      return res.end(xlsxBuf);
    }

    if (url.pathname === '/api/profiles/export-selected' && req.method === 'POST') {
      const body = await readBody(req);
      const names = Array.isArray(body.names) ? body.names.map(x => String(x || '').trim()).filter(Boolean) : [];
      if (!names.length) return send(res, 400, { error: 'No profiles selected' });
      const format = String(body.format || 'excel').trim().toLowerCase();
      const rows = buildFolderAccountsRows('', new Set(names));
      if (!rows.length) return send(res, 404, { error: 'No matching profiles found to export' });
      const dateStr = new Date().toISOString().slice(0, 10);

      if (format === 'json') {
        return send(res, 200, { ok: true, rows });
      }
      if (format === 'csv') {
        const csvText = buildProfilesCsvText(rows);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="Selected-Accounts-${dateStr}.csv"`,
          'Cache-Control': 'no-store'
        });
        return res.end(csvText);
      }
      const xlsxBuf = buildAccountsXlsxBuffer(rows, 'Selected Accounts');
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="Selected-Accounts-${dateStr}.xlsx"`,
        'Content-Length': xlsxBuf.length,
        'Cache-Control': 'no-store'
      });
      return res.end(xlsxBuf);
    }

    if (url.pathname === '/api/profiles/sync-sheet' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const sheetUrl = String(body.sheetUrl || loadSheetUrl() || '').trim();
        if (!sheetUrl || !/^https?:\/\//i.test(sheetUrl)) {
          return send(res, 400, { error: 'Live Google Sheet URL সেট করা নেই — আগে FB Account Creator ট্যাবে URL দিয়ে Save/Sync করুন।' });
        }
        saveSheetUrl(sheetUrl);
        const names = Array.isArray(body.names) ? body.names.map(x => String(x || '').trim()).filter(Boolean) : [];
        if (names.length) {
          const rows = buildFolderAccountsRows('', new Set(names));
          let synced = 0;
          let failed = 0;
          let lastError = '';
          for (const r of rows) {
            const resSync = await pushToLiveSheet(sheetUrl, r);
            if (resSync.ok) synced++;
            else {
              failed++;
              lastError = resSync.message || 'Sync error';
            }
          }
          return send(res, 200, { ok: failed === 0, synced, failed, lastError });
        }
        const resAll = await syncLocalAccountsToSheet(sheetUrl, { accountsOnly: true });
        const autoRes = await runPendingAutoSheetSyncOnce();
        return send(res, 200, {
          ok: resAll.ok,
          synced: (resAll.synced || 0) + (autoRes?.synced || 0),
          skipped: resAll.skipped || 0,
          failed: resAll.failed || 0,
          lastError: resAll.lastError || ''
        });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/profiles/auto-delete-config' && req.method === 'GET') {
      return send(res, 200, { ok: true, enabled: loadAutoDelete24h() });
    }

    if (url.pathname === '/api/profiles/auto-delete-config' && req.method === 'POST') {
      const body = await readBody(req);
      const enabled = body.enabled !== false;
      saveAutoDelete24h(enabled);
      let cleanupRes = { deleted: [], orphansRemoved: 0 };
      if (enabled && body.runNow) {
        cleanupRes = cleanupExpiredCreatorProfiles({ force: true });
      }
      return send(res, 200, {
        ok: true,
        enabled,
        deletedCount: cleanupRes.deleted?.length || 0,
        orphansRemoved: cleanupRes.orphansRemoved || 0
      });
    }

    if (url.pathname === '/api/profiles' && req.method === 'GET') {
      cleanupUncreatedCreatorProfiles();
      cleanupExpiredCreatorProfiles();
      ensureProfileNumbers(PROFILES_DIR);
      const { byProfile, byUid } = readCreatedAccountsFallback();
      const sessions = Object.fromEntries(listSessions().map((s) => [s.name, s]));
      const profiles = listProfiles().map((name) => {
        let p;
        try { p = loadProfile(name); }
        catch { return { name, browserPlatform: 'Unreadable profile', state: 'invalid', running: false }; }
        const uid = profileUid(p, name);
        const fallback = byProfile.get(name) || (uid ? byUid.get(String(uid)) : null);
        let sheetSync = p.sheetSync || null;
        if (!sheetSync || !sheetSync.status || sheetSync.status === 'none') {
          if (fallback) {
            sheetSync = fallback.sheetSynced
              ? { status: 'synced', tab: fallback.sheetTab || '', error: '', updatedAt: fallback.lastAttemptAt || null }
              : { status: 'pending', tab: '', error: fallback.lastSheetError || 'Not synced to Google Sheet yet', updatedAt: fallback.lastAttemptAt || null };
          } else {
            sheetSync = { status: 'none', tab: '', error: '' };
          }
        }
        return {
          name,
          folder: p.folder || 'General',
          serialNumber: p.serialNumber,
          createdAt: p.createdAt,
          phone: p.phone || fallback?.number || '',
          has2fa: !!(p.twoFactorSecret || fallback?.twoFactor),
          createdPageName: p.createdPage?.pageName || '',
          sheetSync,
          uid,
          composerLogin: p.composerLogin || null,
          uidCheck: getUidCheck(name, p),
          lastUpload: p.lastUpload || null,
          accountStatus: p.accountStatus ? {
            scannedAt: p.accountStatus.scannedAt,
            failed: !!p.accountStatus.scanFailed,
            risk: !!(p.accountStatus.risk || p.accountStatus.scanFailed),
            error: p.accountStatus.error || null,
            totalCount: p.accountStatus.totalCount,
            warningCount: p.accountStatus.warningCount,
            healthyCount: p.accountStatus.healthyCount,
            unknownCount: p.accountStatus.unknownCount
          } : null,
          browserPlatform: p.browserPlatform || (p.isMobile ? 'Android' : 'Windows'),
          isMobile: !!p.isMobile,
          userAgent: p.userAgent || '',
          proxy: p.proxy ? { scheme: p.proxy.scheme, host: p.proxy.host, port: p.proxy.port } : null,
          running: !!sessions[name] && sessions[name].state === 'running',
          state: sessions[name] ? sessions[name].state : 'stopped',
          hardware: p.hardware,
          device: p.device,
          webgl: p.webgl
        };
      });
      return send(res, 200, { list: profiles, autoDelete24h: loadAutoDelete24h() });
    }

    if (url.pathname === '/api/upload/start' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const result = startUpload({
          videoPaths: body.videoPaths,
          videoPath: body.videoPath,
          title: body.title || '',
          description: body.description || '',
          firstComment: body.firstComment || '',
          antiCopyright: body.antiCopyright !== false && body.antiCopyright !== 'false',
          humanize: body.humanize !== false && body.humanize !== 'false',
          profiles: body.profiles || 'all',
          parallel: body.parallel,
          timeoutPerProfile: body.timeoutPerProfile
        });
        return send(res, 200, { ok: true, ...result });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/campaigns' && req.method === 'GET') {
      return send(res, 200, { campaigns: listCampaigns() });
    }

    if (url.pathname === '/api/campaigns' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const camp = saveCampaign(body);
        return send(res, 200, { ok: true, campaign: camp });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/campaigns/run' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const result = await triggerCampaignRun(body.id);
        return send(res, 200, result);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/campaigns/toggle' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const camp = toggleCampaign(body.id, body.active);
        return send(res, 200, { ok: true, campaign: camp });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/campaigns/delete' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        return send(res, 200, deleteCampaign(body.id));
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/campaigns/scan-folder' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const videos = scanFolderVideos(body.folder);
        return send(res, 200, { videos, count: videos.length });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/profiles/warmup' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const profiles = Array.isArray(body.profiles) && body.profiles.length ? body.profiles : (body.profile ? [body.profile] : []);
        if (!profiles.length) return send(res, 400, { error: 'No profiles specified for warm-up' });
        const durationSeconds = Number(body.durationSeconds) || 30;
        const parallel = Math.max(1, Math.min(5, Number(body.parallel) || 2));
        const jobId = await warmupBatch(profiles, { durationSeconds, parallel });
        return send(res, 200, { ok: true, jobId });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/profiles/warmup/status' && req.method === 'GET') {
      const jobId = url.searchParams.get('id');
      const status = getWarmupStatus(jobId);
      if (!status) return send(res, 404, { error: 'Warm-up job not found' });
      return send(res, 200, status);
    }

    if (url.pathname === '/api/video/split' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        if (!body.filePath) return send(res, 400, { error: 'No filePath provided' });
        const result = await splitVideo(body.filePath, {
          chunkDuration: body.chunkDuration,
          outputFolder: body.outputFolder
        });
        return send(res, 200, result);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/video/duration' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const dur = await getVideoDuration(body.filePath);
        return send(res, 200, { ok: true, duration: dur });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    // 1. One-Click Backup & Restore
    if (url.pathname === '/api/backup/export' && req.method === 'GET') {
      try {
        const backup = createFullBackup();
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="LuminousTech-Backup-${new Date().toISOString().slice(0, 10)}.json"`
        });
        return res.end(JSON.stringify(backup, null, 2));
      } catch (err) {
        return send(res, 500, { error: err.message });
      }
    }

    if (url.pathname === '/api/backup/restore' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const result = restoreFullBackup(body);
        return send(res, 200, result);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    // 2. Auto-Reply to Viewer Comments (Engagement Booster)
    if (url.pathname === '/api/comments/reply' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        if (!body.profileName) return send(res, 400, { error: 'profileName is required' });
        const result = await autoReplyComments(body.profileName, {
          pageId: body.pageId,
          reelUrl: body.reelUrl,
          spintaxReply: body.spintaxReply,
          maxReplies: body.maxReplies || 5
        });
        return send(res, 200, result);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    // 3. AI Voiceover Generator & Merger
    if (url.pathname === '/api/voiceover/generate' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const result = await generateSpeech(body.text, {
          lang: body.lang || 'en',
          speed: body.speed || 1.0
        });
        return send(res, 200, result);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/voiceover/merge' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const result = await mergeVoiceover(body.videoPath, body.audioPath, {
          mixWithOriginal: body.mixWithOriginal,
          outputFolder: body.outputFolder
        });
        return send(res, 200, result);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname.startsWith('/api/voiceover/audio/') && req.method === 'GET') {
      const fileName = path.basename(decodeURIComponent(url.pathname.replace('/api/voiceover/audio/', '')));
      const filePath = path.join(VOICEOVER_DIR, fileName);
      if (fs.existsSync(filePath)) {
        res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
        return fs.createReadStream(filePath).pipe(res);
      }
      return send(res, 404, { error: 'Audio file not found' });
    }

    // 4. Growth Booster (Farm Booster & SMM Reseller API)
    if (url.pathname === '/api/booster/smm/config' && req.method === 'GET') {
      return send(res, 200, getSmmConfig());
    }

    if (url.pathname === '/api/booster/smm/config' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const config = saveSmmConfig(body);
        return send(res, 200, { ok: true, config });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/booster/smm/balance' && req.method === 'GET') {
      try {
        const balance = await fetchSmmBalance();
        return send(res, 200, balance);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/booster/smm/services' && req.method === 'GET') {
      try {
        const services = await fetchSmmServices();
        return send(res, 200, services);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/booster/smm/order' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const result = await placeSmmOrder(body);
        return send(res, 200, result);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/booster/smm/orders' && req.method === 'GET') {
      return send(res, 200, { orders: getSmmOrders() });
    }

    if (url.pathname === '/api/booster/farm/run' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const jobId = await runFarmBoost(body);
        return send(res, 200, { ok: true, jobId });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/booster/farm/status' && req.method === 'GET') {
      const jobId = url.searchParams.get('id');
      const job = getFarmJob(jobId);
      if (!job) return send(res, 404, { error: 'Job not found' });
      return send(res, 200, { ok: true, job });
    }

    // 5. Bulk Facebook Page Creator
    if (url.pathname === '/api/pages/without2fa-pending' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const targetUrl = String(body.sheetUrl || loadSheetUrl() || '').trim();
        const resData = await fetchWithout2faPendingPages(targetUrl);
        return send(res, 200, { ok: true, tab: resData.tab, count: resData.rows.length, rows: resData.rows.slice(0, 200) });
      } catch (err) {
        return send(res, 400, { ok: false, error: err.message });
      }
    }

    if (url.pathname === '/api/pages/create' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const sourceMode = body.sourceMode === 'sheet_without_2fa' ? 'sheet_without_2fa' : 'profiles';
        const sheetUrl = String(body.sheetUrl || loadSheetUrl() || '').trim();
        if (sourceMode === 'profiles' && (!Array.isArray(body.profiles) || !body.profiles.length)) {
          return send(res, 400, { error: 'Please select at least one profile.' });
        }
        if (sourceMode === 'sheet_without_2fa' && (!sheetUrl || !/^https?:\/\//i.test(sheetUrl))) {
          return send(res, 400, { error: 'Please enter your Live Google Sheet Web App URL first.' });
        }
        if (!Array.isArray(body.pageNames) || !body.pageNames.length) {
          return send(res, 400, { error: 'Please enter at least one Page Name.' });
        }
        const proxyString = String(body.proxyString || '').trim();
        const proxyScheme = String(body.proxyScheme || 'http').trim() || 'http';
        if (proxyString) {
          parseProxyInput(proxyString, proxyScheme);
        }
        const jobId = startPageCreationJob({
          sourceMode,
          sheetUrl,
          profiles: Array.isArray(body.profiles) ? body.profiles : [],
          pageNames: body.pageNames,
          category: body.category || 'Digital creator',
          bio: body.bio || '',
          delaySec: Number(body.delaySec) || 20,
          mode: body.mode || 'failover',
          maxPerProfile: Number(body.maxPerProfile) || 1,
          autoRetryNext: body.autoRetryNext !== false,
          parallel: Math.min(8, Math.max(1, Math.floor(Number(body.parallel) || 1))),
          screenBounds: body.screenBounds || null,
          proxyString,
          proxyScheme,
          autoStickySession: body.autoStickySession !== false
        });
        return send(res, 200, { ok: true, jobId });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/pages/create/status' && req.method === 'GET') {
      const jobId = url.searchParams.get('id');
      if (!jobId) return send(res, 400, { error: 'job id is required' });
      const job = getPageCreationJob(jobId);
      if (!job) return send(res, 404, { error: 'Job not found' });
      return send(res, 200, { ok: true, job });
    }

    if (url.pathname === '/api/pages/create/cancel' && req.method === 'POST') {
      const body = await readBody(req);
      const ok = cancelPageCreationJob(body.id);
      return send(res, 200, { ok });
    }

    // 6. FB Account Creator (Dynamic Proxy + Random UA + Auto-Fill Female Name)
    if (url.pathname === '/api/fb-creator/random-ua' && req.method === 'GET') {
      const limitedMode = url.searchParams.get('limitedMode') === '1' || url.searchParams.get('limitedMode') === 'true';
      const reqPlat = url.searchParams.get('platform') || 'Windows';
      const platform = limitedMode ? (reqPlat === 'iPhone' ? 'iPhone' : 'Android') : reqPlat;
      const userAgent = generateRandomUserAgent(platform);
      return send(res, 200, { ok: true, userAgent });
    }

    if (url.pathname === '/api/fb-creator/parse-proxy' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const parsed = parseProxyInput(body.proxyString || '', body.proxyScheme || 'http');
        return send(res, 200, { ok: true, proxy: parsed });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/fb-creator/check-proxy' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const firstLine = String(body.proxyString || '')
          .split(/\r?\n/)
          .map(s => s.trim())
          .find(s => s && !s.startsWith('#')) || '';
        const parsed = parseProxyInput(firstLine, body.proxyScheme || 'http');
        if (!parsed) return send(res, 400, { error: 'Enter a valid proxy first' });
        const geo = await inspectProxyLocation(parsed);
        return send(res, 200, geo);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/fb-creator/apps-script' && req.method === 'GET') {
      return send(res, 200, { ok: true, code: GOOGLE_APPS_SCRIPT_CODE, csvPath: LOCAL_CSV });
    }

    if (url.pathname === '/api/fb-creator/test-sheet' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const result = await testSheetWebhook(body.sheetUrl || '');
        return send(res, 200, result);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/fb-creator/save-sheet-config' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const saved = saveSheetUrl(body.sheetUrl || '');
        return send(res, 200, { ok: saved });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/fb-creator/sync-sheet' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const result = await syncLocalAccountsToSheet(body.sheetUrl || '');
        return send(res, 200, result);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/fb-creator/pic-folder-info' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const info = inspectPicFolder(body.folderPath || '');
        return send(res, 200, { ok: true, ...info });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/fb-creator/reports' && req.method === 'GET') {
      const syncSheet = url.searchParams.get('syncSheet') === '1';
      const localDigits = loadSettledPhoneDigits();
      let merged = localDigits;
      if (syncSheet) {
        const sheetDigits = await fetchSheetSettledPhoneDigits().catch(() => []);
        if (sheetDigits.length) {
          merged = Array.from(new Set([...localDigits, ...sheetDigits]));
        }
      }
      return send(res, 200, { ok: true, reports: loadCreatorReports(), settledNumbers: merged });
    }

    if (url.pathname === '/api/fb-creator/reports/xlsx' && req.method === 'GET') {
      const accounts = loadLocalAccounts();
      const reports = loadCreatorReports();
      const buf = buildCreatorReportsXlsxBuffer({ accounts, reports });
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="FB-Creator-Report-${new Date().toISOString().slice(0, 10)}.xlsx"`,
        'Content-Length': buf.length
      });
      return res.end(buf);
    }

    if (url.pathname === '/api/fb-creator/reports/clear' && req.method === 'POST') {
      clearCreatorReports();
      return send(res, 200, { ok: true, settledNumbers: loadSettledPhoneDigits() });
    }

    if (url.pathname === '/api/fb-creator/run-2fa' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        if (!body.profileName) return send(res, 400, { error: 'profileName is required' });
        const result = await run2faAndExportForProfile(body.profileName, {
          sheetUrl: body.sheetUrl || '',
          password: body.password || '',
          phone: body.phone || '',
          auto2fa: body.auto2fa !== false,
          autoProfilePic: body.autoProfilePic === true,
          profilePicFolder: body.profilePicFolder || '',
          aiPicFallback: body.aiPicFallback !== false
        });
        return send(res, 200, result);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/fb-creator/mumu-status' && req.method === 'GET') {
      try {
        const status = await listMuMuDevices();
        return send(res, 200, status);
      } catch (err) {
        return send(res, 200, { ok: false, managerFound: false, adbFound: false, devices: [], instances: [], error: err.message });
      }
    }

    if (url.pathname === '/api/fb-creator/mumu-launch' && req.method === 'POST') {
      try {
        const body = await readBody(req).catch(() => ({}));
        const resLaunch = await launchMuMuInstances(body?.index || 'all', body?.screenBounds || null, body?.count || 0);
        return send(res, 200, resLaunch);
      } catch (err) {
        return send(res, 400, { ok: false, error: err.message });
      }
    }

    if (url.pathname === '/api/fb-creator/mumu-shutdown' && req.method === 'POST') {
      try {
        const body = await readBody(req).catch(() => ({}));
        const resStop = await shutdownMuMuInstances(body?.index || 'all');
        return send(res, 200, resStop);
      } catch (err) {
        return send(res, 400, { ok: false, error: err.message });
      }
    }

    if (url.pathname === '/api/fb-creator/scrcpy-launch' && req.method === 'POST') {
      try {
        const body = await readBody(req).catch(() => ({}));
        const resScrcpy = await launchScrcpyMirrors(null, body?.screenBounds || null);
        return send(res, resScrcpy.ok ? 200 : 400, resScrcpy);
      } catch (err) {
        return send(res, 400, { ok: false, error: err.message });
      }
    }

    if (url.pathname === '/api/fb-creator/start' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const jobId = startFbCreatorJob({
          proxyString: body.proxyString || '',
          proxyScheme: body.proxyScheme || 'http',
          autoStickySession: body.autoStickySession !== false,
          platform: body.platform || 'Windows',
          browserProfileMode: body.browserProfileMode === 'fresh' ? 'fresh' : 'guest',
          pauseAfterOtp: body.pauseAfterOtp === true,
          loginConfirmMode: body.loginConfirmMode === true,
          loginPassword: String(body.loginPassword || ''),
          limitedMode: body.limitedMode === true,
          limitedResendOtp: body.limitedResendOtp === true,
          mumuMode: body.mumuMode === true,
          mumuApp: body.mumuApp === 'fb_lite' ? 'fb_lite' : 'fbx',
          mumuPauseAfterRound: body.mumuPauseAfterRound === true,
          realPhoneMode: body.realPhoneMode === true,
          realPhoneApp: ['fbx', 'fb_lite', 'fb_lite_phone_id'].includes(body.realPhoneApp) ? body.realPhoneApp : 'fb_lite_phone_id',
          mumuDeviceCount: Number(body.mumuDeviceCount) || 0,
          filterOnlyMode: body.filterOnlyMode === true,
          alwaysRandomUa: body.alwaysRandomUa !== false,
          customUserAgent: body.customUserAgent || '',
          folder: body.folder || 'General',
          autoFill: body.autoFill !== false,
          warmupFirst: body.warmupFirst !== false,
          auto2fa: body.auto2fa !== false,
          autoExport: body.autoExport !== false,
          autoProfilePic: body.autoProfilePic === true,
          profilePicFolder: body.profilePicFolder || '',
          aiPicFallback: body.aiPicFallback !== false,
          autoCreatePage: body.autoCreatePage === true,
          sheetUrl: body.sheetUrl || '',
          customFirstName: body.customFirstName || '',
          customLastName: body.customLastName || '',
          customNames: Array.isArray(body.customNames) ? body.customNames : [],
          repeatCustomNames: body.repeatCustomNames !== false,
          genderMode: ['auto', 'female', 'male', 'random'].includes(String(body.genderMode || '').toLowerCase())
            ? String(body.genderMode).toLowerCase()
            : 'auto',
          phone: body.phone || '',
          otp: body.otp || '',
          accounts: Array.isArray(body.accounts) ? body.accounts : null,
          parallel: Number(body.parallel) || 1,
          screenBounds: body.screenBounds && typeof body.screenBounds === 'object' ? body.screenBounds : null,
          password: body.password || '',
          randomPassword: body.randomPassword === true
        });
        return send(res, 200, { ok: true, jobId });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/fb-creator/set-otp' && req.method === 'POST') {
      const body = await readBody(req);
      const ok = setFbCreatorOtp(body.id, body.otp || '');
      return send(res, 200, { ok });
    }

    if (url.pathname === '/api/fb-creator/active' && req.method === 'GET') {
      return send(res, 200, { ok: true, job: getActiveFbCreatorJobSummary() });
    }

    if (url.pathname === '/api/fb-creator/status' && req.method === 'GET') {
      const jobId = url.searchParams.get('id');
      if (!jobId) return send(res, 400, { error: 'job id is required' });
      const job = getFbCreatorJob(jobId);
      if (!job) return send(res, 404, { error: 'Job not found' });
      return send(res, 200, { ok: true, job });
    }

    if (url.pathname === '/api/fb-creator/pause' && req.method === 'POST') {
      const body = await readBody(req);
      const ok = pauseFbCreatorJob(body.id);
      return send(res, 200, { ok });
    }

    const pickLiveCreatorUpdates = (body = {}) => ({
      proxyString: typeof body.proxyString === 'string' ? body.proxyString : undefined,
      proxyScheme: body.proxyScheme,
      autoStickySession: body.autoStickySession,
      platform: typeof body.platform === 'string' ? body.platform : undefined,
      browserProfileMode: body.browserProfileMode === 'fresh' || body.browserProfileMode === 'guest' ? body.browserProfileMode : undefined,
      pauseAfterOtp: typeof body.pauseAfterOtp === 'boolean' ? body.pauseAfterOtp : undefined,
      limitedMode: typeof body.limitedMode === 'boolean' ? body.limitedMode : undefined,
      limitedResendOtp: typeof body.limitedResendOtp === 'boolean' ? body.limitedResendOtp : undefined,
      warmupFirst: typeof body.warmupFirst === 'boolean' ? body.warmupFirst : undefined,
      randomPassword: typeof body.randomPassword === 'boolean' ? body.randomPassword : undefined,
      password: typeof body.password === 'string' ? body.password : undefined,
      accounts: Array.isArray(body.accounts) ? body.accounts : undefined,
      customNames: Array.isArray(body.customNames) ? body.customNames : undefined,
      repeatCustomNames: typeof body.repeatCustomNames === 'boolean' ? body.repeatCustomNames : undefined,
      genderMode: ['auto', 'female', 'male', 'random'].includes(String(body.genderMode || '').toLowerCase())
        ? String(body.genderMode).toLowerCase()
        : undefined
    });

    if (url.pathname === '/api/fb-creator/resume' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const ok = resumeFbCreatorJob(body.id, pickLiveCreatorUpdates(body));
      return send(res, 200, { ok });
    }

    if (url.pathname === '/api/fb-creator/update-live' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const result = updateLiveFbCreatorJob(body.id, pickLiveCreatorUpdates(body));
      return send(res, 200, result);
    }

    if (url.pathname === '/api/fb-creator/cancel' && req.method === 'POST') {
      const body = await readBody(req);
      const ok = cancelFbCreatorJob(body.id);
      return send(res, 200, { ok });
    }

    if (url.pathname === '/api/upload/status' && req.method === 'GET') {
      return send(res, 200, { jobs: allJobs() });
    }

    if (url.pathname.startsWith('/api/upload/status/') && req.method === 'GET') {
      const jobId = decodeURIComponent(parts[3]);
      const status = jobStatus(jobId);
      if (!status) return send(res, 404, { error: 'job not found' });
      return send(res, 200, status);
    }

    if (url.pathname.startsWith('/api/upload/stop/') && req.method === 'POST') {
      const jobId = decodeURIComponent(parts[3]);
      return send(res, 200, { ok: cancelUpload(jobId) });
    }

    if (url.pathname === '/api/upload/history' && req.method === 'GET') {
      try {
        const historyFile = path.join(storageRoot, 'data', 'upload-history.json');
        if (fs.existsSync(historyFile)) {
          const list = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
          return send(res, 200, { history: Array.isArray(list) ? list : [] });
        }
      } catch (e) {}
      return send(res, 200, { history: [] });
    }

    if (url.pathname === '/api/upload/history/clear' && req.method === 'POST') {
      try {
        const historyFile = path.join(storageRoot, 'data', 'upload-history.json');
        fs.writeFileSync(historyFile, JSON.stringify([], null, 2));
      } catch (e) {}
      return send(res, 200, { ok: true });
    }

    if (url.pathname === '/api/upload/history/delete' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const targetId = body && (body.id || body.batchId);
        const historyFile = path.join(storageRoot, 'data', 'upload-history.json');
        if (fs.existsSync(historyFile)) {
          let list = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
          if (Array.isArray(list)) {
            list = list.filter(item => item.id !== targetId && String(item.createdAt) !== String(targetId));
            fs.writeFileSync(historyFile, JSON.stringify(list, null, 2));
            return send(res, 200, { ok: true, remaining: list.length });
          }
        }
      } catch (e) {
        return send(res, 500, { error: e.message });
      }
      return send(res, 200, { ok: true });
    }

    if (url.pathname === '/api/profiles/import-cookies' && req.method === 'POST') {
      const body = await readBody(req);
      const platform = body.browserPlatform || 'Windows';
      const folder = (typeof body.folder === 'string' && body.folder.trim()) ? body.folder.trim() : 'General';
      if (!['Windows', 'Android'].includes(platform)) {
        return send(res, 400, { error: 'device type must be Windows or Android' });
      }
      const { importProfiles } = require('./profile-import');
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once('close', cancel);
      if (res.destroyed) cancel();
      let created;
      try { created = await importProfiles(body.text, platform, controller.signal, folder); }
      finally { res.removeListener('close', cancel); }
      return send(res, 200, { ok: true, created });
    }

    if (url.pathname === '/api/folders' && req.method === 'GET') {
      const folders = listFolders();
      const counts = {};
      folders.forEach(f => { counts[f] = 0; });
      try {
        if (fs.existsSync(PROFILES_DIR)) {
          const files = fs.readdirSync(PROFILES_DIR).filter(f => f.endsWith('.json'));
          for (const file of files) {
            try {
              const p = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, file), 'utf8'));
              const f = (p.folder && typeof p.folder === 'string' && p.folder.trim()) ? p.folder.trim() : 'General';
              counts[f] = (counts[f] || 0) + 1;
            } catch {}
          }
        }
      } catch {}
      const list = folders.map(f => ({ name: f, count: counts[f] || 0 }));
      return send(res, 200, { ok: true, folders: list });
    }

    if (url.pathname === '/api/folders' && req.method === 'POST') {
      const body = await readBody(req);
      const name = (typeof body.name === 'string' && body.name.trim()) ? body.name.trim() : '';
      if (!name) return send(res, 400, { error: 'Folder name cannot be empty' });
      const current = listFolders();
      if (!current.includes(name)) {
        current.push(name);
        saveFolders(current);
      }
      return send(res, 200, { ok: true, name });
    }

    if (((url.pathname === '/api/folders' && req.method === 'DELETE') || (url.pathname === '/api/folders/delete' && req.method === 'POST'))) {
      const body = await readBody(req);
      const name = (typeof body.name === 'string' && body.name.trim()) ? body.name.trim() : '';
      if (!name || name === 'General') return send(res, 400, { error: 'Cannot delete default General folder' });
      
      // Update profile-folders.json
      let saved = [];
      try {
        if (fs.existsSync(FOLDERS_FILE)) saved = JSON.parse(fs.readFileSync(FOLDERS_FILE, 'utf8'));
      } catch {}
      saved = saved.filter(f => f !== name);
      saveFolders(saved);

      // Move profiles in this folder to 'General'
      let movedProfiles = 0;
      try {
        if (fs.existsSync(PROFILES_DIR)) {
          const files = fs.readdirSync(PROFILES_DIR).filter(f => f.endsWith('.json'));
          for (const file of files) {
            const fp = path.join(PROFILES_DIR, file);
            try {
              const p = JSON.parse(fs.readFileSync(fp, 'utf8'));
              if (p.folder === name) {
                p.folder = 'General';
                fs.writeFileSync(fp, JSON.stringify(p, null, 2));
                movedProfiles++;
              }
            } catch {}
          }
        }
      } catch {}

      return send(res, 200, { ok: true, deleted: name, movedProfiles });
    }

    if (url.pathname === '/api/folders/rename' && req.method === 'POST') {
      const body = await readBody(req);
      const oldName = (typeof body.oldName === 'string' && body.oldName.trim()) ? body.oldName.trim() : '';
      const newName = (typeof body.newName === 'string' && body.newName.trim()) ? body.newName.trim() : '';
      if (!oldName || !newName) return send(res, 400, { error: 'Both old and new folder names are required' });
      if (oldName === 'General') return send(res, 400, { error: 'Cannot rename default General folder' });
      if (oldName === newName) return send(res, 200, { ok: true, oldName, newName, updatedProfiles: 0 });

      // Update profile-folders.json
      let saved = [];
      try {
        if (fs.existsSync(FOLDERS_FILE)) saved = JSON.parse(fs.readFileSync(FOLDERS_FILE, 'utf8'));
      } catch {}
      saved = saved.map(f => f === oldName ? newName : f);
      if (!saved.includes(newName)) saved.push(newName);
      saveFolders(saved);

      // Update all profiles currently in oldName
      let updatedProfiles = 0;
      try {
        if (fs.existsSync(PROFILES_DIR)) {
          const files = fs.readdirSync(PROFILES_DIR).filter(f => f.endsWith('.json'));
          for (const file of files) {
            const fp = path.join(PROFILES_DIR, file);
            try {
              const p = JSON.parse(fs.readFileSync(fp, 'utf8'));
              if ((p.folder || 'General') === oldName) {
                p.folder = newName;
                fs.writeFileSync(fp, JSON.stringify(p, null, 2));
                updatedProfiles++;
              }
            } catch {}
          }
        }
      } catch {}

      return send(res, 200, { ok: true, oldName, newName, updatedProfiles });
    }

    if (url.pathname === '/api/profiles/set-folder' && req.method === 'POST') {
      const body = await readBody(req);
      const names = Array.isArray(body.names) ? body.names : [];
      const folder = (typeof body.folder === 'string' && body.folder.trim()) ? body.folder.trim() : 'General';
      let updated = 0;
      for (const name of names) {
        try {
          const file = path.join(PROFILES_DIR, name + '.json');
          if (fs.existsSync(file)) {
            const p = JSON.parse(fs.readFileSync(file, 'utf8'));
            p.folder = folder;
            fs.writeFileSync(file, JSON.stringify(p, null, 2));
            updated++;
          }
        } catch {}
      }
      return send(res, 200, { ok: true, updated, folder });
    }

    if (url.pathname === '/api/profiles/check-uids' && req.method === 'POST') {
      const body = await readBody(req);
      const names = Array.isArray(body.names) && body.names.length ? body.names : listProfiles();
      const results = await checkBatchProfileUids(names, loadProfile);
      return send(res, 200, { ok: true, results });
    }

    if (url.pathname === '/api/profiles/check-sessions' && req.method === 'POST') {
      const body = await readBody(req);
      const names = Array.isArray(body.names) && body.names.length ? body.names : listProfiles();
      const result = await checkBatchSessions(names);
      return send(res, 200, result);
    }

    if (url.pathname === '/api/profiles/delete-many' && req.method === 'POST') {
      const body = await readBody(req);
      const names = Array.isArray(body.names) ? body.names.filter((n) => validName(n)) : [];
      if (!names.length) return send(res, 400, { error: 'no profiles selected' });
      const deleted = [];
      const skipped = [];
      for (const name of names) {
        if (body.onlyDead === true) {
          try {
            if (!isDeletableDead(name, loadProfile(name))) { skipped.push(name); continue; }
          } catch { skipped.push(name); continue; }
        }
        await stopProfile(name);
        if (body.onlyDead === true && !isDeletableDead(name, loadProfile(name))) { skipped.push(name); continue; }
        const file = path.join(PROFILES_DIR, name + '.json');
        if (fs.existsSync(file)) {
          fs.unlinkSync(file);
          deleted.push(name);
          forgetUidCheck(name);
        }
        const dataDir = path.join(storageRoot, 'data', name);
        enqueueBackgroundDataDelete(dataDir);
      }
      return send(res, 200, { ok: true, deleted, skipped });
    }

    if (url.pathname === '/api/profiles' && req.method === 'POST') {
      const body = await readBody(req);
      const platform = body.browserPlatform || 'Windows';
      const folder = (typeof body.folder === 'string' && body.folder.trim()) ? body.folder.trim() : 'General';
      if (!['Windows', 'Android'].includes(platform)) {
        return send(res, 400, { error: 'device type must be Windows or Android' });
      }
      const profile = generateRandomProfile({ platforms: [platform] });
      const defaultName = 'profile-' + Math.random().toString(36).slice(2, 6);
      if (body.name !== undefined && !validName(body.name)) return send(res, 400, { error: 'Use 1–120 letters, numbers, dots, underscores or hyphens; start with a letter, number or underscore.' });
      profile.name = body.name || defaultName;
      profile.folder = folder;
      const names = new Set(listProfiles());
      let name = profile.name;
      let i = 2;
      while (names.has(name)) {
        name = `${profile.name}-${i++}`;
      }
      profile.name = name;
      numberNewProfile(profile, PROFILES_DIR);
      fs.writeFileSync(path.join(PROFILES_DIR, name + '.json'), JSON.stringify(profile, null, 2));
      return send(res, 200, { ok: true, profile });
    }

    if (url.pathname.startsWith('/api/profiles/')) {
      const name = decodeURIComponent(parts[2]);
      if (!validName(name)) return send(res, 400, { error: 'invalid profile name' });

      if (parts.length === 4 && parts[3] === 'check-uid' && req.method === 'POST') {
        await readBody(req);
        return send(res, 200, { name, uidCheck: await checkProfileUid(name, loadProfile(name)) });
      }

      if (parts.length === 4 && parts[3] === 'check-session' && req.method === 'POST') {
        await readBody(req);
        return send(res, 200, await checkProfileSession(name));
      }

      if (parts.length === 4 && parts[3] === 'folder' && req.method === 'POST') {
        const body = await readBody(req);
        const folder = (typeof body.folder === 'string' && body.folder.trim()) ? body.folder.trim() : 'General';
        const file = path.join(PROFILES_DIR, name + '.json');
        if (!fs.existsSync(file)) return send(res, 404, { error: 'profile not found' });
        const p = JSON.parse(fs.readFileSync(file, 'utf8'));
        p.folder = folder;
        fs.writeFileSync(file, JSON.stringify(p, null, 2));
        return send(res, 200, { ok: true, name, folder });
      }

      if (url.pathname.endsWith('/start') && req.method === 'POST') {
        await readBody(req);
        const result = await startProfile(name);
        return send(res, 200, result);
      }
      if (url.pathname.endsWith('/stop') && req.method === 'POST') {
        return send(res, 200, await stopProfile(name));
      }
      if (url.pathname.endsWith('/proxy') && req.method === 'POST') {
        const body = await readBody(req);
        const profile = loadProfile(name);
        if (body.proxy && body.proxy.host) {
          const { host, scheme = 'http', port = 80 } = body.proxy;
          if (typeof host !== 'string' || !host.trim() || /[\s/@\\?#]/.test(host) || !['http', 'https', 'socks5'].includes(scheme) || !Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535) {
            return send(res, 400, { error: 'Enter a valid proxy host, scheme and port (1–65535).' });
          }
          profile.proxy = {
            scheme: body.proxy.scheme || 'http',
            host: body.proxy.host.trim(),
            port: Number(body.proxy.port) || 80,
            username: body.proxy.username || undefined,
            password: body.proxy.password || undefined
          };
        } else {
          delete profile.proxy;
        }
        fs.writeFileSync(path.join(PROFILES_DIR, name + '.json'), JSON.stringify(profile, null, 2));
        if (await stopProfile(name)) { /* proxy change requires restart */ }
        return send(res, 200, { ok: true, proxy: profile.proxy || null });
      }
      if (req.method === 'DELETE') {
        await stopProfile(name);
        const file = path.join(PROFILES_DIR, name + '.json');
        if (fs.existsSync(file)) fs.unlinkSync(file);
        forgetUidCheck(name);
        const dataDir = path.join(storageRoot, 'data', name);
        enqueueBackgroundDataDelete(dataDir);
        return send(res, 200, { ok: true, name });
      }
      if (req.method === 'GET') {
        return send(res, 200, loadProfile(name));
      }
    }

    if (url.pathname === '/api/stop-all' && req.method === 'POST') {
      const counts = await resetAppState();
      return send(res, 200, { ok: true, ...counts });
    }

    if (url.pathname === '/api/app/reset' && req.method === 'POST') {
      const counts = await resetAppState();
      return send(res, 200, { ok: true, ...counts });
    }

    return send(res, 404, { error: 'not found' });
  } catch (err) {
    return send(res, err.status || (err.message.startsWith('profile not found:') ? 404 : 500), { error: err.message });
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function serveStatic(req, res, url) {
  let rel = url.pathname === '/' ? '/index.html' : url.pathname;
  const file = path.join(GUI_DIR, path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, ''));
  if (!file.startsWith(GUI_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('not found');
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-store'
  });
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

async function resetAppState() {
  const fbCancelled = cancelAllFbCreatorJobs();
  const pageCancelled = cancelAllPageCreationJobs();
  let uploadCancelled = 0;
  for (const j of allJobs()) {
    if (j.state === 'running' || j.state === 'queued') {
      if (cancelUpload(j.id)) uploadCancelled++;
    }
  }
  await stopAll().catch(() => {});
  let cleanedProfiles = 0;
  try {
    const removed = cleanupUncreatedCreatorProfiles({ force: true });
    cleanedProfiles = Array.isArray(removed) ? removed.length : 0;
  } catch {}
  return { fbCancelled, pageCancelled, uploadCancelled, cleanedProfiles };
}

function startServer(port = PORT) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(PROFILES_DIR, { recursive: true });
    const server = http.createServer((req, res) => {
      const authority = `127.0.0.1:${server.address().port}`;
      if (req.headers.host !== authority && req.headers.host !== `localhost:${server.address().port}`) return send(res, 403, { error: 'Invalid host' });
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return send(res, 403, { error: 'Cross-origin requests are not allowed' });
      let url;
      try { url = new URL(req.url, `http://${authority}`); }
      catch { return send(res, 400, { error: 'Invalid URL' }); }
      if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);
      return serveStatic(req, res, url);
    });
    const onError = (err) => {
      if (err.code === 'EADDRINUSE' && Number(port) !== 0) {
        console.warn(`port ${port} busy, binding a free port instead`);
        resolve(startServer(0));
        return;
      }
      reject(err);
    };
    server.once('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', onError);
      server.on('error', (err) => console.warn('[api]', err.message));
      const actualPort = server.address().port;
      console.log(`API server running at http://127.0.0.1:${actualPort}`);
      startAutoSheetSyncLoop(20000);
      startAutoDelete24hLoop(10 * 60 * 1000);
      setTimeout(() => {
        try {
          const cleaned = cleanupUncreatedCreatorProfiles({ force: true });
          if (cleaned.length) {
            console.log(`[Startup] Queued cleanup for ${cleaned.length} uncreated fb-create profile(s).`);
          }
        } catch {}
      }, 3500).unref?.();
      resolve({ server, port: actualPort });
    });
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('server failed:', err.message);
    process.exit(1);
  });
}

module.exports = { startServer, resetAppState };
