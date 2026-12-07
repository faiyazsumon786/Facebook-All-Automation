const fs = require('fs');
const path = require('path');
const { storageRoot } = require('./storage');

const DATA_DIR = path.join(storageRoot, 'data');
const LOCAL_CSV = path.join(DATA_DIR, 'created-accounts.csv');
const LOCAL_JSON = path.join(DATA_DIR, 'created-accounts.json');
const REPORTS_JSON = path.join(DATA_DIR, 'fb-creator-reports.json');

const GOOGLE_APPS_SCRIPT_CODE = `function doGet(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) {
      return ContentService
        .createTextOutput(JSON.stringify({ ok: false, error: "Script is not bound to a Google Sheet! Open your Sheet -> Extensions -> Apps Script." }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    var sheet = ss.getSheets()[0];
    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, status: "Connected to Sheet: " + ss.getName() + " (Rows: " + sheet.getLastRow() + ")" }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: err.message }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var payload = JSON.parse(e.postData.contents || "{}");
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) {
      throw new Error("Script is not attached to any Google Sheet! Open your Sheet -> Extensions -> Apps Script.");
    }
    var sheet = ss.getSheets()[0];

    if (String(payload.action || "").toLowerCase() === "delete") {
      var targetUid = String(payload.uid || "").trim();
      var targetProfile = String(payload.profileName || "").trim();
      var targetNum = String(payload.number || "").trim();
      var deleted = 0;
      var lastRow = sheet.getLastRow();
      if (lastRow >= 2 && (targetUid || targetProfile || targetNum)) {
        var values = sheet.getRange(2, 1, lastRow - 1, 6).getValues();
        for (var r = values.length - 1; r >= 0; r--) {
          var rowNum = String(values[r][0] || "").trim();
          var rowUid = String(values[r][1] || "").trim();
          var rowProf = String(values[r][5] || "").trim();
          if ((targetUid && rowUid === targetUid) ||
              (targetProfile && rowProf === targetProfile) ||
              (!targetUid && !targetProfile && targetNum && rowNum === targetNum)) {
            sheet.deleteRow(r + 2);
            deleted++;
          }
        }
      }
      return ContentService
        .createTextOutput(JSON.stringify({ ok: true, deleted: deleted }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // Auto-create headers if sheet is empty
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(["Number", "UID", "Pass", "2FA", "Cookies", "Profile", "Created At", "Page"]);
      sheet.getRange(1, 1, 1, 8).setFontWeight("bold");
    } else if (!sheet.getRange(1, 8).getValue()) {
      sheet.getRange(1, 8).setValue("Page").setFontWeight("bold");
    }

    sheet.appendRow([
      String(payload.number || ""),
      String(payload.uid || ""),
      String(payload.pass || ""),
      String(payload.twoFactor || ""),
      String(payload.cookies || ""),
      String(payload.profileName || ""),
      String(payload.createdAt || new Date().toISOString()),
      String(payload.page || payload.pageStatus || "No Create")
    ]);

    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, row: sheet.getLastRow() }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: err.message }))
      .setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}`;

function csvEscape(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function formatLocalDateTime(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  let hh = date.getHours();
  const ampm = hh >= 12 ? 'PM' : 'AM';
  hh = hh % 12 || 12;
  return `${y}-${m}-${d} ${pad(hh)}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${ampm}`;
}

/**
 * Always persists created account credentials locally (CSV + JSON)
 * in exact order: Number, UID, Pass, 2FA, Cookies.
 */
function saveAccountLocally(record) {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  const rowObj = {
    number: String(record.number || ''),
    uid: String(record.uid || ''),
    pass: String(record.pass || ''),
    twoFactor: String(record.twoFactor || ''),
    cookies: String(record.cookies || ''),
    profileName: String(record.profileName || ''),
    createdAt: record.createdAt || formatLocalDateTime(),
    page: String(record.page || record.pageStatus || 'No Create')
  };

  // Append to CSV
  const hasHeader = fs.existsSync(LOCAL_CSV) && fs.statSync(LOCAL_CSV).size > 0;
  const lines = [];
  if (!hasHeader) {
    lines.push('Number,UID,Pass,2FA,Cookies,Profile,Created At,Page');
  }
  lines.push([
    csvEscape(rowObj.number),
    csvEscape(rowObj.uid),
    csvEscape(rowObj.pass),
    csvEscape(rowObj.twoFactor),
    csvEscape(rowObj.cookies),
    csvEscape(rowObj.profileName),
    csvEscape(rowObj.createdAt),
    csvEscape(rowObj.page)
  ].join(','));
  fs.appendFileSync(LOCAL_CSV, lines.join('\r\n') + '\r\n', 'utf8');

  // Append to JSON
  let list = [];
  try {
    if (fs.existsSync(LOCAL_JSON)) {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
      if (Array.isArray(parsed)) list = parsed;
    }
  } catch {}
  list.push(rowObj);
  fs.writeFileSync(LOCAL_JSON, JSON.stringify(list, null, 2), 'utf8');

  return { csvPath: LOCAL_CSV, jsonPath: LOCAL_JSON, record: rowObj };
}

function parseAppsScriptResponse(res, text) {
  const raw = String(text || '');
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch {}

  if (parsed && parsed.ok === true) {
    return { ok: true, parsed };
  }
  if (parsed && parsed.ok === false) {
    return { ok: false, message: parsed.error || 'Apps Script rejected request' };
  }
  if (/accounts\.google\.com|ServiceLogin|<title>\s*Sign in/i.test(raw)) {
    return {
      ok: false,
      message: 'Google Sign-In required — Apps Script Deploy এ "Who has access" অবশ্যই "Anyone" সেট করুন!'
    };
  }
  if (/Script function not found:\s*do(Post|Get)/i.test(raw)) {
    return {
      ok: false,
      message: 'Apps Script-এ Code.gs সেভ (Ctrl+S) করে নতুন Deployment করুন (doPost/doGet পাওয়া যায়নি)!'
    };
  }
  if (/<html/i.test(raw)) {
    return {
      ok: false,
      message: `Apps Script returned HTML (HTTP ${res.status}) instead of JSON — check deployment & permissions.`
    };
  }
  return { ok: false, message: `HTTP ${res.status}: ${raw.slice(0, 140) || 'Empty response from Apps Script'}` };
}

/**
 * Sends created account record to a live Google Sheet (Apps Script Web App or Webhook URL)
 */
async function pushToLiveSheet(webhookUrl, record) {
  const url = String(webhookUrl || '').trim();
  if (!url) return { ok: false, skipped: true, message: 'No Live Sheet URL configured' };
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, message: 'Invalid Live Sheet URL (must start with https://)' };
  }

  const payload = {
    number: String(record.number || ''),
    uid: String(record.uid || ''),
    pass: String(record.pass || ''),
    twoFactor: String(record.twoFactor || ''),
    cookies: String(record.cookies || ''),
    profileName: String(record.profileName || ''),
    createdAt: record.createdAt || formatLocalDateTime(),
    page: String(record.page || record.pageStatus || 'No Create')
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow',
      signal: AbortSignal.timeout(25000)
    });

    const text = await res.text().catch(() => '');
    const check = parseAppsScriptResponse(res, text);
    if (!check.ok) {
      return { ok: false, message: check.message };
    }

    // Mark matching local record as synced so manual Sync doesn't duplicate it
    try {
      if (fs.existsSync(LOCAL_JSON)) {
        const list = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
        if (Array.isArray(list)) {
          let changed = false;
          for (const item of list) {
            if ((record.profileName && item.profileName === record.profileName) || (record.uid && item.uid === record.uid)) {
              item.sheetSynced = true;
              changed = true;
            }
          }
          if (changed) fs.writeFileSync(LOCAL_JSON, JSON.stringify(list, null, 2), 'utf8');
        }
      }
    } catch {}

    return { ok: true, row: check.parsed?.row || null, message: 'Saved to Live Google Sheet' };
  } catch (err) {
    return { ok: false, message: err.message || 'Network error while syncing sheet' };
  }
}

async function testSheetWebhook(webhookUrl) {
  const url = String(webhookUrl || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error('Please enter a valid Apps Script Web App URL (https://script.google.com/...)');
  }
  const res = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(15000)
  });
  const text = await res.text().catch(() => '');
  const check = parseAppsScriptResponse(res, text);
  if (!check.ok) {
    throw new Error(check.message);
  }
  return { ok: true, status: check.parsed?.status || 'Connected to Live Sheet successfully!' };
}

async function syncLocalAccountsToSheet(webhookUrl) {
  const url = String(webhookUrl || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error('Please enter a valid Apps Script Web App URL first.');
  }
  if (!fs.existsSync(LOCAL_JSON)) {
    return { ok: true, total: 0, synced: 0, skipped: 0, failed: 0 };
  }
  let list = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
    if (Array.isArray(parsed)) list = parsed;
  } catch (err) {
    throw new Error('Failed to read local created-accounts.json: ' + err.message);
  }

  let synced = 0;
  let skipped = 0;
  let failed = 0;
  let lastError = '';

  for (const item of list) {
    if (item.sheetSynced) {
      skipped++;
      continue;
    }
    const res = await pushToLiveSheet(url, item);
    if (res.ok) {
      item.sheetSynced = true;
      synced++;
    } else {
      failed++;
      lastError = res.message || 'Sync error';
    }
  }

  fs.writeFileSync(LOCAL_JSON, JSON.stringify(list, null, 2), 'utf8');
  return { ok: failed === 0, total: list.length, synced, skipped, failed, lastError };
}

function removeAccountLocally({ uid = '', profileName = '', number = '' } = {}) {
  const targetUid = String(uid || '').trim();
  const targetProfile = String(profileName || '').trim();
  const targetNum = String(number || '').replace(/^\+/, '').trim();
  if (!targetUid && !targetProfile && !targetNum) return { removed: 0 };

  let removed = 0;
  try {
    if (fs.existsSync(LOCAL_JSON)) {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
      if (Array.isArray(parsed)) {
        const kept = parsed.filter(item => {
          const hit = (targetUid && String(item?.uid || '').trim() === targetUid) ||
            (targetProfile && String(item?.profileName || '').trim() === targetProfile) ||
            (!targetUid && !targetProfile && targetNum && String(item?.number || '').replace(/^\+/, '').trim() === targetNum);
          if (hit) removed++;
          return !hit;
        });
        if (removed > 0) {
          fs.writeFileSync(LOCAL_JSON, JSON.stringify(kept, null, 2), 'utf8');
          const csvLines = ['Number,UID,Pass,2FA,Cookies,Profile,Created At,Page'];
          for (const rowObj of kept) {
            csvLines.push([
              csvEscape(rowObj.number || ''),
              csvEscape(rowObj.uid || ''),
              csvEscape(rowObj.pass || ''),
              csvEscape(rowObj.twoFactor || ''),
              csvEscape(rowObj.cookies || ''),
              csvEscape(rowObj.profileName || ''),
              csvEscape(rowObj.createdAt || ''),
              csvEscape(rowObj.page || rowObj.pageStatus || 'No Create')
            ].join(','));
          }
          fs.writeFileSync(LOCAL_CSV, csvLines.join('\r\n') + '\r\n', 'utf8');
        }
      }
    }
  } catch {}
  return { removed };
}

async function removeFromLiveSheet(webhookUrl, { uid = '', profileName = '', number = '' } = {}) {
  const url = String(webhookUrl || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) return { ok: false, skipped: true };
  if (!uid && !profileName && !number) return { ok: false, skipped: true };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'delete',
        uid: String(uid || '').trim(),
        profileName: String(profileName || '').trim(),
        number: String(number || '').replace(/^\+/, '').trim()
      }),
      redirect: 'follow',
      signal: AbortSignal.timeout(20000)
    });
    const text = await res.text().catch(() => '');
    const check = parseAppsScriptResponse(res, text);
    if (!check.ok) return { ok: false, message: check.message };
    return { ok: true, deleted: Number(check.parsed?.deleted || 0) };
  } catch (err) {
    return { ok: false, message: err.message || 'Delete request failed' };
  }
}

function loadCreatorReports() {
  try {
    if (!fs.existsSync(REPORTS_JSON)) return [];
    const parsed = JSON.parse(fs.readFileSync(REPORTS_JSON, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCreatorReportEntry(entry) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const list = loadCreatorReports();
    const record = {
      id: entry.id || `rep_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: entry.timestamp || formatLocalDateTime(),
      number: String(entry.number || '').trim(),
      otp: String(entry.otp || '').trim(),
      femaleName: String(entry.femaleName || '').trim(),
      profileName: String(entry.profileName || '').trim(),
      uid: String(entry.uid || '').trim(),
      twoFactor: String(entry.twoFactor || '').trim(),
      status: entry.status || 'failed',
      stage: String(entry.stage || '').trim(),
      reason: String(entry.reason || '').trim()
    };
    list.unshift(record);
    if (list.length > 500) list.length = 500;
    fs.writeFileSync(REPORTS_JSON, JSON.stringify(list, null, 2), 'utf8');
    return record;
  } catch {
    return null;
  }
}

function clearCreatorReports() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(REPORTS_JSON, '[]', 'utf8');
  return true;
}

module.exports = {
  GOOGLE_APPS_SCRIPT_CODE,
  LOCAL_CSV,
  LOCAL_JSON,
  REPORTS_JSON,
  csvEscape,
  saveAccountLocally,
  removeAccountLocally,
  pushToLiveSheet,
  removeFromLiveSheet,
  testSheetWebhook,
  syncLocalAccountsToSheet,
  loadCreatorReports,
  saveCreatorReportEntry,
  clearCreatorReports
};
