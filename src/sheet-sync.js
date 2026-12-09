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
    var sheet = findSheetFlexible_(ss, ["Create ID", "Created Accounts"]) || ss.getSheets()[0];
    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, status: "Connected to Sheet: " + ss.getName() + " (Tab: " + sheet.getName() + ", Rows: " + sheet.getLastRow() + ")" }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: err.message }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function findSheetFlexible_(ss, names) {
  var list = Array.isArray(names) ? names : [names];
  var sheets = ss.getSheets();
  for (var n = 0; n < list.length; n++) {
    var exact = ss.getSheetByName(list[n]);
    if (exact) return exact;
  }
  for (var n = 0; n < list.length; n++) {
    var target = String(list[n] || "").toLowerCase().replace(/\\s+/g, " ").trim();
    for (var i = 0; i < sheets.length; i++) {
      var cur = String(sheets[i].getName() || "").toLowerCase().replace(/\\s+/g, " ").trim();
      if (cur === target) return sheets[i];
    }
  }
  return null;
}

function ensureHeaders_(tab, headers, headerBg) {
  if (tab.getLastRow() === 0) {
    tab.appendRow(headers);
    var hdrRange = tab.getRange(1, 1, 1, headers.length);
    hdrRange.setFontWeight("bold");
    hdrRange.setBackground(headerBg || "#1e293b");
    hdrRange.setFontColor("#ffffff");
    tab.setFrozenRows(1);
    try {
      tab.getRange(1, 1, 1, headers.length).createFilter();
    } catch (e) {}
  }
  return tab;
}

function getOrCreateTargetSheet_(ss, candidates, createName, headers, headerBg) {
  var tab = findSheetFlexible_(ss, candidates);
  if (!tab) {
    tab = ss.insertSheet(createName);
  }
  return ensureHeaders_(tab, headers, headerBg);
}

function deleteMatchingRowsFromSheet_(sheet, targetUid, targetProfile, targetNum) {
  if (!sheet) return 0;
  var deleted = 0;
  var lastRow = sheet.getLastRow();
  if (lastRow >= 2 && (targetUid || targetProfile || targetNum)) {
    var colsToRead = Math.min(6, Math.max(2, sheet.getLastColumn()));
    var values = sheet.getRange(2, 1, lastRow - 1, colsToRead).getValues();
    for (var r = values.length - 1; r >= 0; r--) {
      var rowNum = String(values[r][0] || "").trim();
      var rowUid = String(values[r][1] || "").trim();
      var rowProf = colsToRead >= 6 ? String(values[r][5] || "").trim() : "";
      if ((targetUid && rowUid === targetUid) ||
          (targetProfile && rowProf === targetProfile) ||
          (!targetUid && !targetProfile && targetNum && rowNum === targetNum)) {
        sheet.deleteRow(r + 2);
        deleted++;
      }
    }
  }
  return deleted;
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
    var action = String(payload.action || "").toLowerCase();
    var accountHeaders = ["Number", "UID", "Pass", "2FA", "Cookies", "Profile", "Created At", "Page"];
    var reportHeaders = ["Number", "OTP", "Number|OTP", "Name", "UID", "Stage", "Reason", "Profile", "Time"];

    if (action === "delete") {
      var targetUid = String(payload.uid || "").trim();
      var targetProfile = String(payload.profileName || "").trim();
      var targetNum = String(payload.number || "").trim();
      var createSheet = findSheetFlexible_(ss, ["Create ID", "Created Accounts"]) || ss.getSheets()[0];
      var no2faSheet = findSheetFlexible_(ss, ["Without 2FA", "Without 2fa", "No 2FA"]);
      var deleted = deleteMatchingRowsFromSheet_(createSheet, targetUid, targetProfile, targetNum);
      if (no2faSheet && no2faSheet.getSheetId() !== createSheet.getSheetId()) {
        deleted += deleteMatchingRowsFromSheet_(no2faSheet, targetUid, targetProfile, targetNum);
      }
      return ContentService
        .createTextOutput(JSON.stringify({ ok: true, deleted: deleted }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (action === "report") {
      var cat = String(payload.category || "").toLowerCase();
      var uidVal = String(payload.uid || "").trim();
      var repSheet;
      if (cat === "checkpoint") {
        repSheet = getOrCreateTargetSheet_(ss, ["Checkpoint Id", "Checkpoint ID", "Checkpoint"], "Checkpoint Id", reportHeaders, "#c2410c");
      } else {
        repSheet = getOrCreateTargetSheet_(ss, ["Failed Number", "Failed Numbers", "Number Problem"], "Failed Number", reportHeaders, "#b45309");
      }
      var num = String(payload.number || "").trim();
      var otp = String(payload.otp || "").trim();
      var pair = otp ? (num + "|" + otp) : num;
      repSheet.appendRow([
        num,
        otp,
        pair,
        String(payload.femaleName || ""),
        uidVal,
        String(payload.stage || ""),
        String(payload.reason || ""),
        String(payload.profileName || ""),
        String(payload.timestamp || new Date().toISOString())
      ]);
      return ContentService
        .createTextOutput(JSON.stringify({ ok: true, tab: repSheet.getName(), row: repSheet.getLastRow() }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    var twoFaVal = String(payload.twoFactor || "").trim();
    var modeVal = String(payload.mode || "").toLowerCase();
    var isWithout2fa = (modeVal === "no_2fa") || !twoFaVal || twoFaVal.toUpperCase() === "N/A";
    var targetSheet;
    if (isWithout2fa) {
      targetSheet = getOrCreateTargetSheet_(ss, ["Without 2FA", "Without 2fa", "No 2FA"], "Without 2FA", accountHeaders, "#0f766e");
    } else {
      targetSheet = findSheetFlexible_(ss, ["Create ID", "Created Accounts"]) || ss.getSheets()[0];
      ensureHeaders_(targetSheet, accountHeaders, "#1e293b");
    }
    if (targetSheet.getLastRow() >= 1 && targetSheet.getLastColumn() >= 8 && !targetSheet.getRange(1, 8).getValue()) {
      targetSheet.getRange(1, 8).setValue("Page").setFontWeight("bold");
    }

    targetSheet.appendRow([
      String(payload.number || ""),
      String(payload.uid || ""),
      String(payload.pass || ""),
      twoFaVal,
      String(payload.cookies || ""),
      String(payload.profileName || ""),
      String(payload.createdAt || new Date().toISOString()),
      String(payload.page || payload.pageStatus || "No Create")
    ]);

    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, tab: targetSheet.getName(), row: targetSheet.getLastRow() }))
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

  const twoFaVal = String(record.twoFactor || '').trim();
  const modeVal = record.mode || ((!twoFaVal || twoFaVal.toUpperCase() === 'N/A') ? 'no_2fa' : 'with_2fa');
  const payload = {
    number: String(record.number || ''),
    uid: String(record.uid || ''),
    pass: String(record.pass || ''),
    twoFactor: twoFaVal,
    mode: modeVal,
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

    const defaultTab = modeVal === 'no_2fa' ? 'Without 2FA' : 'Create ID';
    return {
      ok: true,
      tab: check.parsed?.tab || defaultTab,
      row: check.parsed?.row || null,
      message: `Saved to Live Google Sheet (${check.parsed?.tab || defaultTab})`
    };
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

function classifyCreatorReport(entry) {
  if (!entry || entry.status === 'success') return 'success';
  const stage = String(entry.stage || '').toLowerCase();
  const reason = String(entry.reason || '').toLowerCase();
  const text = `${stage} ${reason}`;
  if (
    text.includes('checkpoint') ||
    text.includes("confirm you're human") ||
    text.includes('captcha') ||
    text.includes('suspended') ||
    text.includes('disabled') ||
    text.includes('locked')
  ) {
    return 'checkpoint';
  }
  if (
    stage.includes('number rejected') ||
    stage.includes('otp') ||
    stage.includes('account confirmation') ||
    stage.includes('signup form') ||
    text.includes('mobile number') ||
    text.includes('phone') ||
    text.includes('number rejected') ||
    text.includes('recently used') ||
    text.includes('different account') ||
    text.includes('already in use') ||
    text.includes('already registered') ||
    text.includes('already an account') ||
    text.includes('associated with') ||
    text.includes('silent rejection') ||
    text.includes('no_cookie') ||
    text.includes('confirmemail') ||
    text.includes('registration') ||
    text.includes('valid mobile') ||
    text.includes('valid phone') ||
    text.includes('invalid') ||
    text.includes('expired')
  ) {
    return 'number_problem';
  }
  return 'other_failed';
}

function loadLocalAccounts() {
  try {
    if (!fs.existsSync(LOCAL_JSON)) return [];
    const parsed = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function pushReportToLiveSheet(webhookUrl, entry) {
  const url = String(webhookUrl || '').trim();
  if (!url) return { ok: false, skipped: true, message: 'No Live Sheet URL configured' };
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, message: 'Invalid Live Sheet URL (must start with https://)' };
  }
  const category = classifyCreatorReport(entry);
  if (category === 'success') return { ok: true, skipped: true };

  const payload = {
    action: 'report',
    category,
    id: String(entry.id || ''),
    number: String(entry.number || ''),
    otp: String(entry.otp || ''),
    femaleName: String(entry.femaleName || ''),
    uid: String(entry.uid || ''),
    stage: String(entry.stage || ''),
    reason: String(entry.reason || ''),
    profileName: String(entry.profileName || ''),
    timestamp: String(entry.timestamp || formatLocalDateTime())
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow',
      signal: AbortSignal.timeout(15000)
    });
    const text = await res.text().catch(() => '');
    const check = parseAppsScriptResponse(res, text);
    if (!check.ok) return { ok: false, message: check.message };

    // Mark local report entry as synced so bulk "Sync Saved" won't push duplicates
    try {
      if (entry.id && fs.existsSync(REPORTS_JSON)) {
        const list = loadCreatorReports();
        let changed = false;
        for (const rep of list) {
          if (rep.id === entry.id) {
            rep.sheetReportSynced = true;
            rep.category = category;
            changed = true;
          }
        }
        if (changed) fs.writeFileSync(REPORTS_JSON, JSON.stringify(list, null, 2), 'utf8');
      }
    } catch {}

    return { ok: true, category, tab: check.parsed?.tab || '', row: check.parsed?.row || null };
  } catch (err) {
    return { ok: false, message: err.message || 'Network error while syncing report to sheet' };
  }
}

async function syncLocalAccountsToSheet(webhookUrl) {
  const url = String(webhookUrl || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error('Please enter a valid Apps Script Web App URL first.');
  }

  let list = [];
  if (fs.existsSync(LOCAL_JSON)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
      if (Array.isArray(parsed)) list = parsed;
    } catch (err) {
      throw new Error('Failed to read local created-accounts.json: ' + err.message);
    }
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

  if (list.length) {
    fs.writeFileSync(LOCAL_JSON, JSON.stringify(list, null, 2), 'utf8');
  }

  // Also sync Checkpoint / Failed Number reports into their own Google Sheet tabs (leaving Die Id & Sell Id untouched)
  const reports = loadCreatorReports();
  let reportSynced = 0;
  let reportSkipped = 0;
  let reportFailed = 0;
  let checkpointSynced = 0;
  let numberProblemSynced = 0;

  // Iterate oldest-first so Sheet order stays chronological
  for (let i = reports.length - 1; i >= 0; i--) {
    const rep = reports[i];
    const cat = classifyCreatorReport(rep);
    if (cat === 'success') continue;
    if (rep.status === 'partial' && rep.uid && cat !== 'checkpoint') continue;
    if (rep.sheetReportSynced) {
      reportSkipped++;
      continue;
    }
    const res = await pushReportToLiveSheet(url, rep);
    if (res.ok) {
      rep.sheetReportSynced = true;
      rep.category = cat;
      reportSynced++;
      if (cat === 'checkpoint') checkpointSynced++;
      else numberProblemSynced++;
    } else {
      reportFailed++;
      lastError = res.message || lastError || 'Report sync error';
    }
  }

  if (reports.length) {
    fs.writeFileSync(REPORTS_JSON, JSON.stringify(reports, null, 2), 'utf8');
  }

  return {
    ok: failed === 0 && reportFailed === 0,
    total: list.length,
    synced,
    skipped,
    failed,
    reportSynced,
    reportSkipped,
    reportFailed,
    checkpointSynced,
    numberProblemSynced,
    lastError
  };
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
    record.category = classifyCreatorReport(record);
    record.sheetReportSynced = false;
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
  classifyCreatorReport,
  loadLocalAccounts,
  saveAccountLocally,
  removeAccountLocally,
  pushToLiveSheet,
  pushReportToLiveSheet,
  removeFromLiveSheet,
  testSheetWebhook,
  syncLocalAccountsToSheet,
  loadCreatorReports,
  saveCreatorReportEntry,
  clearCreatorReports
};
