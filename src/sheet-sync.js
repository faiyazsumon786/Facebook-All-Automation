const fs = require('fs');
const path = require('path');
const { storageRoot } = require('./storage');

const DATA_DIR = path.join(storageRoot, 'data');
const PROFILES_DIR = path.join(storageRoot, 'profiles');
const LOCAL_CSV = path.join(DATA_DIR, 'created-accounts.csv');
const LOCAL_PHONE_CSV = path.join(DATA_DIR, 'phone-created-accounts.csv');
const LOCAL_JSON = path.join(DATA_DIR, 'created-accounts.json');
const REPORTS_JSON = path.join(DATA_DIR, 'fb-creator-reports.json');
const SETTLED_NUMBERS_JSON = path.join(DATA_DIR, 'settled-numbers.json');
const SHEET_CONFIG_JSON = path.join(DATA_DIR, 'sheet-config.json');

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const serialized = JSON.stringify(value, null, 2);
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, serialized, 'utf8');
  for (let i = 0; i < 3; i++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      if ((err?.code !== 'EPERM' && err?.code !== 'EBUSY' && err?.code !== 'EACCES') || i === 2) {
        try { fs.unlinkSync(tmpPath); } catch {}
        fs.writeFileSync(filePath, serialized, 'utf8');
        return;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60 * (i + 1));
    }
  }
}

function loadSheetConfig() {
  try {
    if (!fs.existsSync(SHEET_CONFIG_JSON)) return { sheetUrl: '', autoDelete24h: true };
    const parsed = JSON.parse(fs.readFileSync(SHEET_CONFIG_JSON, 'utf8'));
    return {
      sheetUrl: String(parsed?.sheetUrl || '').trim(),
      autoDelete24h: parsed?.autoDelete24h !== false,
      updatedAt: parsed?.updatedAt || null
    };
  } catch {
    return { sheetUrl: '', autoDelete24h: true };
  }
}

function loadSheetUrl() {
  const url = loadSheetConfig().sheetUrl;
  return /^https?:\/\//i.test(url) ? url : '';
}

function saveSheetUrl(sheetUrl) {
  const url = String(sheetUrl || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) return false;
  try {
    const cfg = loadSheetConfig();
    if (cfg.sheetUrl === url) return true;
    writeJsonAtomic(SHEET_CONFIG_JSON, { ...cfg, sheetUrl: url, updatedAt: Date.now() });
    return true;
  } catch {
    return false;
  }
}

function loadAutoDelete24h() {
  return loadSheetConfig().autoDelete24h !== false;
}

function saveAutoDelete24h(enabled) {
  try {
    const cfg = loadSheetConfig();
    writeJsonAtomic(SHEET_CONFIG_JSON, { ...cfg, autoDelete24h: !!enabled, updatedAt: Date.now() });
    return true;
  } catch {
    return false;
  }
}

function isTransientSheetNetworkError(msg) {
  const lower = String(msg || '').toLowerCase();
  if (!lower) return true;
  if (/not bound to|who has access|invalid live sheet url|not found:\s*do(post|get)/i.test(lower)) {
    return false;
  }
  return /(fetch failed|network|timeout|timed out|abort|etimedout|econn|enotfound|eai_again|socket|429|500|502|503|504|lock|too many times|service invoked|maximum execution|service timed out|unavailable)/i.test(lower);
}

let _sheetUploadQueue = Promise.resolve();
const _inFlightAccountSyncKeys = new Set();
const _claimedUidOwners = new Map();

function normalizePhoneDigitsOnly(num) {
  return String(num || '').replace(/[^\d]/g, '').trim();
}

function findExistingAccountByUid(uid) {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || cleanUid.toUpperCase() === 'N/A' || !/^\d{6,22}$/.test(cleanUid)) return null;
  const mem = _claimedUidOwners.get(cleanUid);
  if (mem) return mem;
  try {
    if (fs.existsSync(LOCAL_JSON)) {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
      if (Array.isArray(parsed)) {
        const hit = parsed.find(item => String(item?.uid || '').trim() === cleanUid);
        if (hit) {
          return {
            uid: cleanUid,
            number: String(hit.number || '').trim(),
            profileName: String(hit.profileName || '').trim(),
            createdAt: hit.createdAt || '',
            source: 'local'
          };
        }
      }
    }
  } catch {}
  return null;
}

function claimUniqueUidForNumber(uid, number = '', profileName = '') {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || cleanUid.toUpperCase() === 'N/A' || !/^\d{6,22}$/.test(cleanUid)) {
    return { duplicate: false };
  }
  const curDigits = normalizePhoneDigitsOnly(number);
  const existing = findExistingAccountByUid(cleanUid);
  if (existing) {
    const prevDigits = normalizePhoneDigitsOnly(existing.number);
    const sameNumber = !!(curDigits && prevDigits && curDigits === prevDigits);
    const sameProfile = !!(profileName && existing.profileName && profileName === existing.profileName);
    if (!sameNumber && !sameProfile && prevDigits) {
      return {
        duplicate: true,
        uid: cleanUid,
        existingNumber: existing.number,
        existingProfile: existing.profileName
      };
    }
  }
  _claimedUidOwners.set(cleanUid, {
    uid: cleanUid,
    number: String(number || '').replace(/^\+/, '').trim(),
    profileName: String(profileName || '').trim(),
    createdAt: formatLocalDateTime(),
    source: 'memory'
  });
  return { duplicate: false };
}

function releaseClaimedUidIfOwner(uid, profileName = '') {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return;
  const mem = _claimedUidOwners.get(cleanUid);
  if (mem && (!profileName || mem.profileName === profileName) && mem.source === 'memory') {
    _claimedUidOwners.delete(cleanUid);
  }
}

function getAccountSyncKey(record) {
  const uid = String(record?.uid || '').trim();
  if (uid && uid.toUpperCase() !== 'N/A') return `uid:${uid}`;
  const prof = String(record?.profileName || '').trim();
  if (prof) return `prof:${prof}`;
  const num = String(record?.number || '').replace(/\D+/g, '');
  return num ? `num:${num}` : '';
}

function enqueueSheetPost(taskFn) {
  const run = _sheetUploadQueue.then(() => taskFn());
  _sheetUploadQueue = run.catch(() => {});
  return run;
}

async function postAppsScriptJsonWithRetry(url, payload, { timeoutMs = 35000, maxAttempts = 3 } = {}) {
  let lastErrMsg = 'Empty response from Apps Script';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs)
      });
      const text = await res.text().catch(() => '');
      const check = parseAppsScriptResponse(res, text);
      if (check.ok) return check;
      lastErrMsg = check.message || 'Apps Script error';
      if (!isTransientSheetNetworkError(lastErrMsg) || attempt >= maxAttempts) {
        return { ok: false, message: lastErrMsg };
      }
    } catch (err) {
      lastErrMsg = err?.message || 'Network error while syncing sheet';
      if (!isTransientSheetNetworkError(lastErrMsg) || attempt >= maxAttempts) {
        return { ok: false, message: lastErrMsg };
      }
    }
    await new Promise(r => setTimeout(r, attempt * 1500));
  }
  return { ok: false, message: lastErrMsg };
}

function updateProfileSheetStatus(profileName, uid, statusObj) {
  try {
    if (!fs.existsSync(PROFILES_DIR)) return false;
    const cleanName = String(profileName || '').trim();
    const cleanUid = String(uid || '').trim();
    let targetFile = cleanName ? path.join(PROFILES_DIR, `${cleanName}.json`) : '';
    if (!targetFile || !fs.existsSync(targetFile)) {
      if (!cleanUid) return false;
      const files = fs.readdirSync(PROFILES_DIR).filter(f => f.endsWith('.json'));
      for (const f of files) {
        try {
          const p = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, f), 'utf8'));
          if (String(p?.uid || '').trim() === cleanUid) {
            targetFile = path.join(PROFILES_DIR, f);
            break;
          }
        } catch {}
      }
    }
    if (!targetFile || !fs.existsSync(targetFile)) return false;
    const profile = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
    profile.sheetSync = {
      status: statusObj?.status || 'none',
      tab: statusObj?.tab || profile.sheetSync?.tab || '',
      error: statusObj?.error || '',
      updatedAt: statusObj?.updatedAt || Date.now()
    };
    writeJsonAtomic(targetFile, profile);
    return true;
  } catch {
    return false;
  }
}

const GOOGLE_APPS_SCRIPT_CODE = `function doGet(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) {
      return ContentService
        .createTextOutput(JSON.stringify({ ok: false, error: "Script is not bound to a Google Sheet! Open your Sheet -> Extensions -> Apps Script." }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    var action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action).toLowerCase() : "";
    if (action === "list_settled_numbers") {
      var settledTabs = [
        findSheetFlexible_(ss, ["Create ID", "Created Accounts"]),
        findSheetFlexible_(ss, ["Without 2FA", "Without 2fa", "No 2FA"]),
        findSheetFlexible_(ss, ["Phone ID", "Phone Id", "Phone Accounts"]),
        findSheetFlexible_(ss, ["Checkpoint Id", "Checkpoint ID", "Checkpoint"]),
        findSheetFlexible_(ss, ["Failed Number", "Failed Numbers", "Number Problem"])
      ];
      var numMap = {};
      for (var st = 0; st < settledTabs.length; st++) {
        var tab = settledTabs[st];
        if (!tab || tab.getLastRow() < 2) continue;
        var tHdr = getHeaderMap_(tab);
        var nCol = tHdr.map.number || 1;
        var tVals = tab.getRange(2, nCol, tab.getLastRow() - 1, 1).getValues();
        for (var tv = 0; tv < tVals.length; tv++) {
          var d = String(tVals[tv][0] || "").replace(/[^0-9]/g, "");
          if (d.length >= 8) numMap[d] = 1;
        }
      }
      return ContentService
        .createTextOutput(JSON.stringify({ ok: true, numbers: Object.keys(numMap) }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (action === "list_no_page") {
      var no2faTab = findSheetFlexible_(ss, ["Without 2FA", "Without 2fa", "No 2FA"]);
      if (!no2faTab || no2faTab.getLastRow() < 2) {
        return ContentService
          .createTextOutput(JSON.stringify({ ok: true, tab: no2faTab ? no2faTab.getName() : "Without 2FA", rows: [] }))
          .setMimeType(ContentService.MimeType.JSON);
      }
      var hdr = getHeaderMap_(no2faTab);
      var lastRow = no2faTab.getLastRow();
      var totalCols = Math.max(hdr.count || 0, no2faTab.getLastColumn(), 7);
      var values = no2faTab.getRange(2, 1, lastRow - 1, totalCols).getValues();
      var numIdx = (hdr.map.number || 1) - 1;
      var uidIdx = (hdr.map.uid || 2) - 1;
      var passIdx = (hdr.map.pass || 3) - 1;
      var ckIdx = (hdr.map.cookies || 4) - 1;
      var profIdx = (hdr.map.profile || 5) - 1;
      var dtIdx = (hdr.map.createdat || 6) - 1;
      var pageIdx = (hdr.map.page || 7) - 1;
      var pending = [];
      for (var i = 0; i < values.length; i++) {
        var row = values[i];
        var num = String(row[numIdx] || "").trim();
        var uid = String(row[uidIdx] || "").trim();
        var pass = String(row[passIdx] || "").trim();
        var cookies = String(row[ckIdx] || "").trim();
        var prof = String(row[profIdx] || "").trim();
        var pageVal = String(row[pageIdx] || "").trim();
        var pageNorm = pageVal.toLowerCase().replace(/\\s+/g, " ");
        if (!uid && !cookies && !num) continue;
        if (pageNorm && pageNorm !== "no create") continue;
        pending.push({
          rowIndex: i + 2,
          number: num,
          uid: uid,
          pass: pass,
          cookies: cookies,
          profileName: prof,
          createdAt: String(row[dtIdx] || "").trim(),
          page: pageVal || "No Create"
        });
      }
      return ContentService
        .createTextOutput(JSON.stringify({ ok: true, tab: no2faTab.getName(), rows: pending }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    var sheet = findSheetFlexible_(ss, ["Create ID", "Created Accounts"]) || ss.getSheets()[0];
    var hRow = (sheet.getLastRow() >= 1 && sheet.getLastColumn() >= 1)
      ? sheet.getRange(1, 1, 1, Math.min(12, sheet.getLastColumn())).getValues()[0].map(function(x){ return String(x || "").trim(); })
      : [];
    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, status: "Connected to Sheet: " + ss.getName() + " (Tab: " + sheet.getName() + ", Rows: " + sheet.getLastRow() + ", Headers: " + JSON.stringify(hRow) + ")" }))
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

function normalizeHeaderKey_(h) {
  var k = String(h || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (k === "number" || k === "phone" || k === "phonenumber" || k === "mobile" || k === "mobilenumber") return "number";
  if (k === "uid" || k === "userid" || k === "fbuid" || k === "accountuid" || k === "fbid" || k === "id") return "uid";
  if (k === "pass" || k === "password" || k === "fbpass" || k === "fbpassword") return "pass";
  if (k === "2fa" || k === "twofa" || k === "twofactor" || k === "2fakey" || k === "2facode" || k === "2fasecret" || k === "secret" || k === "secretkey") return "2fa";
  if (k === "cookies" || k === "cookie" || k === "fbcookies") return "cookies";
  if (k === "otp") return "otp";
  if (k === "numberotp") return "numberotp";
  if (k === "name") return "name";
  if (k === "stage") return "stage";
  if (k === "reason") return "reason";
  if (k === "profile" || k === "profilename" || k === "browserprofile") return "profile";
  if (k === "createdat" || k === "createdate" || k === "createddate" || k === "createdtime" || k === "date" || k === "time") return "createdat";
  if (k === "page" || k === "pagestatus" || k === "pagename") return "page";
  return k;
}

function getHeaderMap_(sheet) {
  var lastCol = sheet ? sheet.getLastColumn() : 0;
  var map = {};
  if (!sheet || lastCol < 1 || sheet.getLastRow() < 1) return { map: map, count: 0 };
  var row1 = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var count = 0;
  for (var i = 0; i < row1.length; i++) {
    var key = normalizeHeaderKey_(row1[i]);
    if (String(row1[i] || "").trim()) count = i + 1;
    if (key && !map[key]) map[key] = i + 1;
  }
  return { map: map, count: count };
}

function deleteMatchingRowsFromSheet_(sheet, targetUid, targetProfile, targetNum) {
  if (!sheet) return 0;
  var deleted = 0;
  var lastRow = sheet.getLastRow();
  if (lastRow >= 2 && (targetUid || targetProfile || targetNum)) {
    var hdr = getHeaderMap_(sheet);
    var numIdx = (hdr.map.number || 1) - 1;
    var uidIdx = (hdr.map.uid || 2) - 1;
    var profIdx = (hdr.map.profile || 6) - 1;
    var colsToRead = Math.max(2, hdr.count || sheet.getLastColumn(), uidIdx + 1, profIdx + 1);
    var values = sheet.getRange(2, 1, lastRow - 1, colsToRead).getValues();
    for (var r = values.length - 1; r >= 0; r--) {
      var rowNum = String(values[r][numIdx] || "").trim();
      var rowUid = String(values[r][uidIdx] || "").trim();
      var rowProf = String(values[r][profIdx] || "").trim();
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

function findRowByValue_(sheet, colIndex, targetVal) {
  var clean = String(targetVal || "").trim();
  if (!sheet || !clean) return -1;
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  var vals = sheet.getRange(2, colIndex, lastRow - 1, 1).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0] || "").trim() === clean) {
      return i + 2;
    }
  }
  return -1;
}

function deduplicateUidRows_(sheet, uidColIndex) {
  if (!sheet || sheet.getLastRow() < 3) return 0;
  var lastRow = sheet.getLastRow();
  var vals = sheet.getRange(2, uidColIndex, lastRow - 1, 1).getValues();
  var seen = {};
  var dupRows = [];
  for (var i = 0; i < vals.length; i++) {
    var u = String(vals[i][0] || "").trim();
    if (!u || u.toUpperCase() === "N/A") continue;
    if (seen[u]) {
      dupRows.push(i + 2);
    } else {
      seen[u] = true;
    }
  }
  for (var d = dupRows.length - 1; d >= 0; d--) {
    sheet.deleteRow(dupRows[d]);
  }
  return dupRows.length;
}

function upsertRow_(sheet, matchRow, rowValues) {
  if (matchRow >= 2) {
    sheet.getRange(matchRow, 1, 1, rowValues.length).setValues([rowValues]);
    return { row: matchRow, updated: true };
  }
  sheet.appendRow(rowValues);
  return { row: sheet.getLastRow(), updated: false };
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var payload = JSON.parse(e.postData.contents || "{}");
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) {
      throw new Error("Script is not attached to any Google Sheet! Open your Sheet -> Extensions -> Apps Script.");
    }
    var action = String(payload.action || "").toLowerCase();
    var accountHeadersWith2fa = ["Number", "UID", "Pass", "2FA", "Cookies", "Profile", "Created At", "Page"];
    var accountHeadersNo2fa = ["Number", "UID", "Pass", "Cookies", "Profile", "Created At", "Page"];
    var accountHeadersPhoneId = ["Number", "UID", "Pass"];
    var reportHeaders = ["Number", "OTP", "Number|OTP", "Name", "UID", "Stage", "Reason", "Profile", "Time"];
    var checkpointHeaders = ["Number", "OTP", "Number|OTP", "Name", "UID", "Pass", "Cookies", "Stage", "Reason", "Profile", "Time"];

    if (action === "update_page") {
      var upSheet = findSheetFlexible_(ss, ["Without 2FA", "Without 2fa", "No 2FA"]) || findSheetFlexible_(ss, ["Create ID", "Created Accounts"]) || ss.getSheets()[0];
      var upHdr = getHeaderMap_(upSheet);
      if (!upHdr.map.page && upSheet.getLastRow() >= 1) {
        var newPgCol = Math.max(1, upHdr.count) + 1;
        upSheet.getRange(1, newPgCol).setValue("Page").setFontWeight("bold");
        upHdr = getHeaderMap_(upSheet);
      }
      var upPageCol = upHdr.map.page || 7;
      var upUidCol = upHdr.map.uid || 2;
      var upNumCol = upHdr.map.number || 1;
      var upProfCol = upHdr.map.profile || 5;
      var reqRowIdx = Number(payload.rowIndex || 0);
      var upUid = String(payload.uid || "").trim();
      var upNum = String(payload.number || "").trim();
      var upProf = String(payload.profileName || "").trim();
      var matchUpRow = -1;
      if (reqRowIdx >= 2 && reqRowIdx <= upSheet.getLastRow()) {
        var rowUidCell = String(upSheet.getRange(reqRowIdx, upUidCol).getValue() || "").trim();
        var rowNumCell = String(upSheet.getRange(reqRowIdx, upNumCol).getValue() || "").trim();
        if ((upUid && rowUidCell === upUid) || (upNum && rowNumCell === upNum) || (!upUid && !upNum)) {
          matchUpRow = reqRowIdx;
        }
      }
      if (matchUpRow < 2 && upUid) matchUpRow = findRowByValue_(upSheet, upUidCol, upUid);
      if (matchUpRow < 2 && upProf) matchUpRow = findRowByValue_(upSheet, upProfCol, upProf);
      if (matchUpRow < 2 && upNum) matchUpRow = findRowByValue_(upSheet, upNumCol, upNum);
      if (matchUpRow < 2) {
        return ContentService
          .createTextOutput(JSON.stringify({ ok: false, error: "Matching row not found in Without 2FA sheet" }))
          .setMimeType(ContentService.MimeType.JSON);
      }
      var nextPageVal = String(payload.page || "").trim() || "No Create";
      upSheet.getRange(matchUpRow, upPageCol).setValue(nextPageVal);
      if (payload.suspended === true) {
        var rowWidth = Math.max(upHdr.count || 0, upSheet.getLastColumn(), upPageCol);
        var rowRange = upSheet.getRange(matchUpRow, 1, 1, rowWidth);
        rowRange.setBackground("#fca5a5");
        rowRange.setFontColor("#7f1d1d");
        upSheet.getRange(matchUpRow, upPageCol).setFontWeight("bold");
      }
      return ContentService
        .createTextOutput(JSON.stringify({ ok: true, tab: upSheet.getName(), row: matchUpRow, page: nextPageVal, suspended: payload.suspended === true }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (action === "dedup_without_2fa" || action === "dedup") {
      var dSheet = findSheetFlexible_(ss, ["Without 2FA", "Without 2fa", "No 2FA"]);
      var dHdr = dSheet ? getHeaderMap_(dSheet) : { map: {} };
      var dUidCol = dHdr.map.uid || 2;
      var removed = dSheet ? deduplicateUidRows_(dSheet, dUidCol) : 0;
      return ContentService
        .createTextOutput(JSON.stringify({ ok: true, tab: dSheet ? dSheet.getName() : "Without 2FA", removed: removed }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (action === "delete") {
      var targetUid = String(payload.uid || "").trim();
      var targetProfile = String(payload.profileName || "").trim();
      var targetNum = String(payload.number || "").trim();
      var createSheet = findSheetFlexible_(ss, ["Create ID", "Created Accounts"]) || ss.getSheets()[0];
      var no2faSheet = findSheetFlexible_(ss, ["Without 2FA", "Without 2fa", "No 2FA"]);
      var phoneIdSheet = findSheetFlexible_(ss, ["Phone ID", "Phone Id", "Phone Accounts"]);
      var deleted = deleteMatchingRowsFromSheet_(createSheet, targetUid, targetProfile, targetNum);
      if (no2faSheet && no2faSheet.getSheetId() !== createSheet.getSheetId()) {
        deleted += deleteMatchingRowsFromSheet_(no2faSheet, targetUid, targetProfile, targetNum);
      }
      if (phoneIdSheet && phoneIdSheet.getSheetId() !== createSheet.getSheetId()) {
        deleted += deleteMatchingRowsFromSheet_(phoneIdSheet, targetUid, targetProfile, targetNum);
      }
      return ContentService
        .createTextOutput(JSON.stringify({ ok: true, deleted: deleted }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (action === "report") {
      var cat = String(payload.category || "").toLowerCase();
      var uidVal = String(payload.uid || "").trim();
      var num = String(payload.number || "").trim();
      var otp = String(payload.otp || "").trim();
      var pair = otp ? (num + "|" + otp) : num;
      var tsVal = String(payload.timestamp || new Date().toISOString());

      if (cat === "valid_number" || cat === "valid") {
        var validHeaders = ["Number|OTP", "Stage", "Reason", "Time"];
        var validSheet = getOrCreateTargetSheet_(ss, ["Valid Number", "Valid Numbers"], "Valid Number", validHeaders, "#15803d");
        var dupValidRow = -1;
        var lastValid = validSheet.getLastRow();
        if (lastValid >= 2 && pair) {
          var existingValidVals = validSheet.getRange(2, 1, lastValid - 1, 1).getValues();
          for (var vr = existingValidVals.length - 1; vr >= 0; vr--) {
            var curCell = String(existingValidVals[vr][0] || "").trim();
            if (curCell === pair || (num && (curCell === num || curCell.indexOf(num + "|") === 0))) {
              dupValidRow = vr + 2;
              break;
            }
          }
        }
        var validRow = [
          pair,
          String(payload.stage || "Valid Number"),
          String(payload.reason || ""),
          tsVal
        ];
        var validSaved = upsertRow_(validSheet, dupValidRow, validRow);
        return ContentService
          .createTextOutput(JSON.stringify({ ok: true, tab: validSheet.getName(), row: validSaved.row, updated: validSaved.updated }))
          .setMimeType(ContentService.MimeType.JSON);
      }

      var repSheet;
      if (cat === "checkpoint") {
        repSheet = getOrCreateTargetSheet_(ss, ["Checkpoint Id", "Checkpoint ID", "Checkpoint"], "Checkpoint Id", checkpointHeaders, "#c2410c");
      } else {
        repSheet = getOrCreateTargetSheet_(ss, ["Failed Number", "Failed Numbers", "Number Problem"], "Failed Number", reportHeaders, "#b45309");
      }
      var repHdr = getHeaderMap_(repSheet);
      if (cat === "checkpoint" && !repHdr.map.pass) {
        var nextPassCol = Math.max(1, repHdr.count) + 1;
        var passHdrCell = repSheet.getRange(1, nextPassCol);
        passHdrCell.setValue("Pass");
        passHdrCell.setFontWeight("bold");
        passHdrCell.setBackground("#c2410c");
        passHdrCell.setFontColor("#ffffff");
        repHdr = getHeaderMap_(repSheet);
      }
      if (cat === "checkpoint" && !repHdr.map.cookies) {
        var nextCkCol = Math.max(1, repHdr.count) + 1;
        var ckHdrCell = repSheet.getRange(1, nextCkCol);
        ckHdrCell.setValue("Cookies");
        ckHdrCell.setFontWeight("bold");
        ckHdrCell.setBackground("#c2410c");
        ckHdrCell.setFontColor("#ffffff");
        repHdr = getHeaderMap_(repSheet);
      }
      var passVal = String(payload.pass || "");
      var cookiesVal = String(payload.cookies || "");
      var repRow = [];
      if (repHdr.count > 0 && repHdr.map.number && repHdr.map.uid) {
        var repFieldMap = {
          number: num,
          otp: otp,
          numberotp: pair,
          name: String(payload.femaleName || ""),
          uid: uidVal,
          pass: passVal,
          cookies: cookiesVal,
          stage: String(payload.stage || ""),
          reason: String(payload.reason || ""),
          profile: String(payload.profileName || ""),
          createdat: tsVal
        };
        var row1Rep = repSheet.getRange(1, 1, 1, repHdr.count).getValues()[0];
        for (var rci = 0; rci < row1Rep.length; rci++) {
          var rKey = normalizeHeaderKey_(row1Rep[rci]);
          repRow.push(repFieldMap.hasOwnProperty(rKey) ? repFieldMap[rKey] : "");
        }
      } else {
        repRow = (cat === "checkpoint")
          ? [num, otp, pair, String(payload.femaleName || ""), uidVal, passVal, cookiesVal, String(payload.stage || ""), String(payload.reason || ""), String(payload.profileName || ""), tsVal]
          : [num, otp, pair, String(payload.femaleName || ""), uidVal, String(payload.stage || ""), String(payload.reason || ""), String(payload.profileName || ""), tsVal];
      }
      var uidColIdx = repHdr.map.uid || 5;
      var numColIdx = repHdr.map.number || 1;
      var stageColIdx = repHdr.map.stage || (cat === "checkpoint" ? 7 : 6);
      var dupRepRow = uidVal ? findRowByValue_(repSheet, uidColIdx, uidVal) : -1;
      if (dupRepRow < 2 && num) {
        var lastRep = repSheet.getLastRow();
        if (lastRep >= 2) {
          var maxScanCol = Math.max(numColIdx, stageColIdx);
          var existingRepVals = repSheet.getRange(2, 1, lastRep - 1, maxScanCol).getValues();
          var targetStage = String(payload.stage || "").trim();
          for (var rr = existingRepVals.length - 1; rr >= 0; rr--) {
            if (String(existingRepVals[rr][numColIdx - 1] || "").trim() === num && String(existingRepVals[rr][stageColIdx - 1] || "").trim() === targetStage) {
              dupRepRow = rr + 2;
              break;
            }
          }
        }
      }
      var repSaved = upsertRow_(repSheet, dupRepRow, repRow);
      return ContentService
        .createTextOutput(JSON.stringify({ ok: true, tab: repSheet.getName(), row: repSaved.row, updated: repSaved.updated }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    var twoFaVal = String(payload.twoFactor || "").trim();
    var modeVal = String(payload.mode || "").toLowerCase();
    var isPhoneId = (modeVal === "phone_id");
    var isWithout2fa = !isPhoneId && ((modeVal === "no_2fa") || !twoFaVal || twoFaVal.toUpperCase() === "N/A");
    var createTab = findSheetFlexible_(ss, ["Create ID", "Created Accounts"]) || ss.getSheets()[0];
    var no2faTab = findSheetFlexible_(ss, ["Without 2FA", "Without 2fa", "No 2FA"]);
    var targetSheet;
    if (isPhoneId) {
      targetSheet = getOrCreateTargetSheet_(ss, ["Phone ID", "Phone Id", "Phone Accounts"], "Phone ID", accountHeadersPhoneId, "#7c3aed");
    } else if (isWithout2fa) {
      targetSheet = getOrCreateTargetSheet_(ss, ["Without 2FA", "Without 2fa", "No 2FA"], "Without 2FA", accountHeadersNo2fa, "#0f766e");
    } else {
      targetSheet = createTab;
      ensureHeaders_(targetSheet, accountHeadersWith2fa, "#1e293b");
    }
    var hdrInfo = getHeaderMap_(targetSheet);
    var hasStandardHeaders = Boolean(hdrInfo.map.number && hdrInfo.map.uid && hdrInfo.map.pass);
    if (!hasStandardHeaders && targetSheet.getLastRow() >= 1) {
      var expectedHeaders = isPhoneId ? accountHeadersPhoneId : (isWithout2fa ? accountHeadersNo2fa : accountHeadersWith2fa);
      var row1Preview = targetSheet.getRange(1, 1, 1, Math.min(3, Math.max(3, expectedHeaders.length))).getValues()[0];
      var row1First3Empty = !String(row1Preview[0] || "").trim() && !String(row1Preview[1] || "").trim() && !String(row1Preview[2] || "").trim();
      if (row1First3Empty) {
        for (var hi = 0; hi < expectedHeaders.length; hi++) {
          var cellVal = String(targetSheet.getRange(1, hi + 1).getValue() || "").trim();
          if (!cellVal) {
            targetSheet.getRange(1, hi + 1).setValue(expectedHeaders[hi]).setFontWeight("bold");
          }
        }
        hdrInfo = getHeaderMap_(targetSheet);
        hasStandardHeaders = Boolean(hdrInfo.map.number && hdrInfo.map.uid && hdrInfo.map.pass);
      }
    }
    if (!isPhoneId && hasStandardHeaders && !hdrInfo.map.page && targetSheet.getLastRow() >= 1) {
      var pageCol = hdrInfo.count + 1;
      targetSheet.getRange(1, pageCol).setValue("Page").setFontWeight("bold");
      hdrInfo = getHeaderMap_(targetSheet);
    }

    var accUid = String(payload.uid || "").trim();
    var accProfile = String(payload.profileName || "").trim();
    // If account was upgraded from Without 2FA -> Create ID, remove old row from Without 2FA first
    if (!isPhoneId && !isWithout2fa && no2faTab && no2faTab.getSheetId() !== targetSheet.getSheetId()) {
      deleteMatchingRowsFromSheet_(no2faTab, accUid, accProfile, "");
    }

    var uidCol = hdrInfo.map.uid || 2;
    var profCol = hdrInfo.map.profile || (isPhoneId ? 0 : (isWithout2fa ? 5 : 6));
    var existingAccRow = accUid ? findRowByValue_(targetSheet, uidCol, accUid) : -1;
    if (existingAccRow < 2 && accProfile && profCol > 0) {
      existingAccRow = findRowByValue_(targetSheet, profCol, accProfile);
    }
    if (existingAccRow < 2 && targetSheet.getLastRow() >= 2) {
      var lastR = targetSheet.getLastRow();
      var scanStart = Math.max(2, lastR - 10);
      var scanVals = targetSheet.getRange(scanStart, 1, lastR - scanStart + 1, 2).getValues();
      for (var sv = 0; sv < scanVals.length; sv++) {
        if (!String(scanVals[sv][0] || "").trim() && !String(scanVals[sv][1] || "").trim()) {
          existingAccRow = scanStart + sv;
          break;
        }
      }
    }

    var fieldMap = {
      number: String(payload.number || ""),
      uid: accUid,
      pass: String(payload.pass || ""),
      "2fa": twoFaVal,
      cookies: String(payload.cookies || ""),
      profile: accProfile,
      createdat: String(payload.createdAt || new Date().toISOString()),
      page: String(payload.page || payload.pageStatus || "No Create")
    };
    var accRow = [];
    if (hasStandardHeaders && hdrInfo.count > 0) {
      var row1Vals = targetSheet.getRange(1, 1, 1, hdrInfo.count).getValues()[0];
      for (var c = 0; c < row1Vals.length; c++) {
        var normKey = normalizeHeaderKey_(row1Vals[c]);
        accRow.push(Object.prototype.hasOwnProperty.call(fieldMap, normKey) ? fieldMap[normKey] : "");
      }
    } else {
      accRow = isPhoneId
        ? [fieldMap.number, fieldMap.uid, fieldMap.pass]
        : (isWithout2fa
            ? [fieldMap.number, fieldMap.uid, fieldMap.pass, fieldMap.cookies, fieldMap.profile, fieldMap.createdat, fieldMap.page]
            : [fieldMap.number, fieldMap.uid, fieldMap.pass, fieldMap["2fa"], fieldMap.cookies, fieldMap.profile, fieldMap.createdat, fieldMap.page]);
    }
    var accSaved = upsertRow_(targetSheet, existingAccRow, accRow);

    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, tab: targetSheet.getName(), row: accSaved.row, updated: accSaved.updated }))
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

function writeAccountsCsvFromList(list) {
  const csvLines = ['Number,UID,Pass,2FA,Cookies,Profile,Created At,Page'];
  for (const rowObj of list) {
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

  const phoneItems = list.filter(r => r && r.mode === 'phone_id');
  if (phoneItems.length > 0 || fs.existsSync(LOCAL_PHONE_CSV)) {
    const phoneCsvLines = ['Number,UID,Pass'];
    for (const rowObj of phoneItems) {
      phoneCsvLines.push([
        csvEscape(rowObj.number || ''),
        csvEscape(rowObj.uid || ''),
        csvEscape(rowObj.pass || '')
      ].join(','));
    }
    fs.writeFileSync(LOCAL_PHONE_CSV, phoneCsvLines.join('\r\n') + '\r\n', 'utf8');
  }
}

function markLocalAccountSynced(record, tab = '') {
  try {
    if (!fs.existsSync(LOCAL_JSON)) return;
    const list = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
    if (!Array.isArray(list)) return;
    const recUid = String(record.uid || '').trim();
    const recProf = String(record.profileName || '').trim();
    let changed = false;
    for (const item of list) {
      if ((recUid && String(item?.uid || '').trim() === recUid) || (recProf && String(item?.profileName || '').trim() === recProf)) {
        if (!item.sheetSynced || item.lastSheetError) {
          item.sheetSynced = true;
          item.sheetTab = tab || item.sheetTab || '';
          item.lastSheetError = '';
          item.lastAttemptAt = Date.now();
          changed = true;
        }
      }
    }
    if (changed) writeJsonAtomic(LOCAL_JSON, list);
  } catch {}
}

function markLocalAccountSyncFailed(record, errorMsg = '') {
  try {
    if (!fs.existsSync(LOCAL_JSON)) return;
    const list = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
    if (!Array.isArray(list)) return;
    const recUid = String(record.uid || '').trim();
    const recProf = String(record.profileName || '').trim();
    let changed = false;
    for (const item of list) {
      if ((recUid && String(item?.uid || '').trim() === recUid) || (recProf && String(item?.profileName || '').trim() === recProf)) {
        item.sheetSynced = false;
        item.lastSheetError = String(errorMsg || 'Sync failed').slice(0, 220);
        item.lastAttemptAt = Date.now();
        changed = true;
      }
    }
    if (changed) writeJsonAtomic(LOCAL_JSON, list);
  } catch {}
}

/**
 * Always persists created account credentials locally (CSV + JSON)
 * in exact order: Number, UID, Pass, 2FA, Cookies (deduplicated by UID / Profile).
 */
function saveAccountLocally(record) {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  const rowObj = {
    number: String(record.number || ''),
    uid: String(record.uid || '').trim(),
    pass: String(record.pass || ''),
    twoFactor: String(record.twoFactor || ''),
    mode: String(record.mode || ''),
    cookies: String(record.cookies || ''),
    profileName: String(record.profileName || '').trim(),
    createdAt: record.createdAt || formatLocalDateTime(),
    page: String(record.page || record.pageStatus || 'No Create')
  };

  let list = [];
  try {
    if (fs.existsSync(LOCAL_JSON)) {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
      if (Array.isArray(parsed)) list = parsed;
    }
  } catch {}

  const normUid = (rowObj.uid && rowObj.uid.toUpperCase() !== 'N/A') ? rowObj.uid : '';
  const existingIdx = list.findIndex(item => {
    const itemUid = String(item?.uid || '').trim();
    const validItemUid = (itemUid && itemUid.toUpperCase() !== 'N/A') ? itemUid : '';
    if (normUid && validItemUid === normUid) return true;
    if (!normUid && rowObj.profileName && String(item?.profileName || '').trim() === rowObj.profileName) return true;
    return false;
  });
  if (existingIdx !== -1) {
    const prev = list[existingIdx];
    const unchanged =
      prev.twoFactor === rowObj.twoFactor &&
      (prev.mode || '') === (rowObj.mode || '') &&
      prev.page === rowObj.page &&
      prev.cookies === rowObj.cookies &&
      prev.pass === rowObj.pass;
    list[existingIdx] = {
      ...prev,
      ...rowObj,
      createdAt: prev.createdAt || rowObj.createdAt,
      sheetSynced: unchanged ? !!prev.sheetSynced : false
    };
  } else {
    list.push({ ...rowObj, sheetSynced: false });
  }
  writeJsonAtomic(LOCAL_JSON, list);
  writeAccountsCsvFromList(list);
  recordSettledNumbers([{ number: rowObj.number, category: 'success' }]);

  return {
    csvPath: rowObj.mode === 'phone_id' ? LOCAL_PHONE_CSV : LOCAL_CSV,
    jsonPath: LOCAL_JSON,
    record: rowObj
  };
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
  saveSheetUrl(url);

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

  const syncKey = getAccountSyncKey(record);
  if (syncKey) _inFlightAccountSyncKeys.add(syncKey);
  try {
    return await enqueueSheetPost(async () => {
      const check = await postAppsScriptJsonWithRetry(url, payload, { timeoutMs: 35000, maxAttempts: 3 });
      if (!check.ok) {
        const errMsg = check.message || 'Apps Script error';
        markLocalAccountSyncFailed(record, errMsg);
        updateProfileSheetStatus(record.profileName, record.uid, {
          status: isTransientSheetNetworkError(errMsg) ? 'pending' : 'failed',
          error: errMsg,
          updatedAt: Date.now()
        });
        return { ok: false, message: errMsg };
      }

      const defaultTab = modeVal === 'phone_id'
        ? 'Phone ID'
        : (modeVal === 'no_2fa' ? 'Without 2FA' : 'Create ID');
      const targetTab = check.parsed?.tab || defaultTab;
      const needsScriptUpdate = (modeVal === 'phone_id' && targetTab !== 'Phone ID');

      // Mark matching local record & profile as synced
      markLocalAccountSynced(record, targetTab);
      updateProfileSheetStatus(record.profileName, record.uid, {
        status: 'synced',
        tab: targetTab,
        error: '',
        updatedAt: Date.now()
      });

      return {
        ok: true,
        tab: targetTab,
        needsScriptUpdate,
        row: check.parsed?.row || null,
        message: `Saved to Live Google Sheet (${targetTab})`
      };
    });
  } catch (err) {
    const errMsg = err.message || 'Network error while syncing sheet';
    markLocalAccountSyncFailed(record, errMsg);
    updateProfileSheetStatus(record.profileName, record.uid, {
      status: isTransientSheetNetworkError(errMsg) ? 'pending' : 'failed',
      error: errMsg,
      updatedAt: Date.now()
    });
    return { ok: false, message: errMsg };
  } finally {
    if (syncKey) _inFlightAccountSyncKeys.delete(syncKey);
  }
}

async function testSheetWebhook(webhookUrl) {
  const url = String(webhookUrl || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error('Please enter a valid Apps Script Web App URL (https://script.google.com/...)');
  }
  saveSheetUrl(url);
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
  if (entry.category === 'valid_number' || entry.status === 'valid') return 'valid_number';
  const stage = String(entry.stage || '').toLowerCase();
  const reason = String(entry.reason || '').toLowerCase();
  if (stage.includes('valid number') && !stage.includes('invalid')) return 'valid_number';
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
    text.includes('stuck on confirmemail') ||
    text.includes('did not complete confirmation')
  ) {
    return 'other_failed';
  }
  if (
    stage.includes('number rejected') ||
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
    pass: String(entry.pass || entry.password || ''),
    cookies: String(entry.cookies || ''),
    stage: String(entry.stage || ''),
    reason: String(entry.reason || ''),
    profileName: String(entry.profileName || ''),
    timestamp: String(entry.timestamp || formatLocalDateTime())
  };

  try {
    const check = await enqueueSheetPost(() =>
      postAppsScriptJsonWithRetry(url, payload, { timeoutMs: 25000, maxAttempts: 2 })
    );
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

async function syncLocalAccountsToSheet(webhookUrl, { accountsOnly = false, stopOnNetworkError = false } = {}) {
  const url = String(webhookUrl || loadSheetUrl() || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error('Please enter a valid Apps Script Web App URL first.');
  }
  saveSheetUrl(url);

  let list = [];
  if (fs.existsSync(LOCAL_JSON)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
      if (Array.isArray(parsed)) list = parsed;
    } catch (err) {
      if (!accountsOnly) throw new Error('Failed to read local created-accounts.json: ' + err.message);
      list = [];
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
    const itemKey = getAccountSyncKey(item);
    if (itemKey && _inFlightAccountSyncKeys.has(itemKey)) {
      skipped++;
      continue;
    }
    const res = await pushToLiveSheet(url, item);
    if (res.ok) {
      synced++;
    } else {
      failed++;
      lastError = res.message || 'Sync error';
      if (stopOnNetworkError && isTransientSheetNetworkError(lastError)) {
        break;
      }
    }
  }

  if (accountsOnly) {
    return {
      ok: failed === 0,
      total: list.length,
      synced,
      skipped,
      failed,
      reportSynced: 0,
      reportSkipped: 0,
      reportFailed: 0,
      checkpointSynced: 0,
      numberProblemSynced: 0,
      lastError
    };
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
    writeJsonAtomic(REPORTS_JSON, reports);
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

let _autoSheetSyncRunning = false;
let _autoSheetSyncTimer = null;

async function runPendingAutoSheetSyncOnce() {
  if (_autoSheetSyncRunning) return { skipped: true };
  const url = loadSheetUrl();
  if (!url) return { skipped: true, reason: 'no_url' };
  const accounts = loadLocalAccounts();
  const hasUnsyncedLocal = accounts.some(a => !a?.sheetSynced);
  let pendingProfiles = [];
  try {
    if (fs.existsSync(PROFILES_DIR)) {
      for (const f of fs.readdirSync(PROFILES_DIR)) {
        if (!f.endsWith('.json')) continue;
        try {
          const p = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, f), 'utf8'));
          if (p?.sheetSync?.status === 'pending' && p.uid) {
            pendingProfiles.push({
              number: p.phone || '',
              uid: p.uid || '',
              pass: p.password || '',
              twoFactor: p.twoFactorSecret || '',
              cookies: Array.isArray(p.importCookie) ? p.importCookie.join('; ') : String(p.importCookie || ''),
              profileName: p.name || f.replace(/\.json$/i, ''),
              createdAt: p.createdAt ? formatLocalDateTime(new Date(p.createdAt)) : formatLocalDateTime(),
              page: p.createdPage?.pageName ? `Created (${p.createdPage.pageName})` : 'No Create'
            });
          }
        } catch {}
      }
    }
  } catch {}
  if (!hasUnsyncedLocal && !pendingProfiles.length) return { skipped: true, reason: 'none_pending' };

  _autoSheetSyncRunning = true;
  try {
    let synced = 0;
    if (hasUnsyncedLocal) {
      const res = await syncLocalAccountsToSheet(url, { accountsOnly: true, stopOnNetworkError: true });
      synced += res.synced || 0;
      if (res.failed > 0 && isTransientSheetNetworkError(res.lastError)) {
        return { synced, pausedOffline: true };
      }
    }
    for (const row of pendingProfiles) {
      // Skip if already synced during local accounts pass above
      const freshProf = row.profileName && fs.existsSync(path.join(PROFILES_DIR, `${row.profileName}.json`))
        ? JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, `${row.profileName}.json`), 'utf8'))
        : null;
      if (freshProf?.sheetSync?.status === 'synced') continue;
      const r = await pushToLiveSheet(url, row);
      if (r.ok) {
        synced++;
      } else if (isTransientSheetNetworkError(r.message)) {
        break;
      }
    }
    if (synced > 0) {
      console.log(`[AutoSheetSync] Synced ${synced} pending account(s) to Google Sheet.`);
    }
    return { synced };
  } catch (err) {
    return { error: err.message };
  } finally {
    _autoSheetSyncRunning = false;
  }
}

function startAutoSheetSyncLoop(intervalMs = 20000) {
  if (_autoSheetSyncTimer) return _autoSheetSyncTimer;
  _autoSheetSyncTimer = setInterval(() => {
    runPendingAutoSheetSyncOnce().catch(() => {});
  }, intervalMs);
  if (typeof _autoSheetSyncTimer.unref === 'function') {
    _autoSheetSyncTimer.unref();
  }
  setTimeout(() => runPendingAutoSheetSyncOnce().catch(() => {}), 4000).unref?.();
  return _autoSheetSyncTimer;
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
          writeAccountsCsvFromList(kept);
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
      pass: String(entry.pass || entry.password || '').trim(),
      twoFactor: String(entry.twoFactor || '').trim(),
      cookies: String(entry.cookies || '').trim(),
      goodProxyString: String(entry.goodProxyString || '').trim(),
      proxyIp: String(entry.proxyIp || '').trim(),
      status: entry.status || 'failed',
      stage: String(entry.stage || '').trim(),
      reason: String(entry.reason || '').trim()
    };
    record.category = classifyCreatorReport(record);
    record.sheetReportSynced = false;
    list.unshift(record);
    if (list.length > 500) list.length = 500;
    fs.writeFileSync(REPORTS_JSON, JSON.stringify(list, null, 2), 'utf8');
    if (record.status === 'success' || record.category === 'checkpoint' || record.category === 'number_problem') {
      recordSettledNumbers([{ number: record.number, category: record.category || record.status }]);
    }
    return record;
  } catch {
    return null;
  }
}

function recordSettledNumbers(entries = []) {
  try {
    const cleanMap = {};
    if (fs.existsSync(SETTLED_NUMBERS_JSON)) {
      const parsed = JSON.parse(fs.readFileSync(SETTLED_NUMBERS_JSON, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        Object.assign(cleanMap, parsed);
      }
    }
    let changed = false;
    for (const ent of entries) {
      const d = normalizePhoneDigitsOnly(ent?.number || ent);
      if (d.length < 8) continue;
      const cat = String(ent?.category || 'settled');
      if (!cleanMap[d]) {
        cleanMap[d] = cat;
        changed = true;
      }
    }
    if (changed) {
      writeJsonAtomic(SETTLED_NUMBERS_JSON, cleanMap);
    }
  } catch {}
}

function loadSettledPhoneDigits() {
  const digitsSet = new Set();
  const addNum = (val) => {
    const d = normalizePhoneDigitsOnly(val);
    if (d.length >= 8) digitsSet.add(d);
  };
  try {
    if (fs.existsSync(LOCAL_JSON)) {
      const accs = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
      if (Array.isArray(accs)) {
        for (const a of accs) addNum(a?.number);
      }
    }
  } catch {}
  try {
    if (fs.existsSync(PROFILES_DIR)) {
      for (const f of fs.readdirSync(PROFILES_DIR)) {
        if (!f.endsWith('.json')) continue;
        try {
          const p = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, f), 'utf8'));
          if (p?.uid && p?.phone) addNum(p.phone);
        } catch {}
      }
    }
  } catch {}
  try {
    if (fs.existsSync(SETTLED_NUMBERS_JSON)) {
      const sMap = JSON.parse(fs.readFileSync(SETTLED_NUMBERS_JSON, 'utf8'));
      if (sMap && typeof sMap === 'object') {
        for (const k of Object.keys(sMap)) addNum(k);
      }
    }
  } catch {}
  for (const r of loadCreatorReports()) {
    if (!r) continue;
    const cat = r.category || classifyCreatorReport(r);
    if (r.status === 'success' || cat === 'checkpoint' || cat === 'number_problem') {
      addNum(r.number);
    }
  }
  return Array.from(digitsSet);
}

async function fetchSheetSettledPhoneDigits(webhookUrl = '') {
  const url = String(webhookUrl || loadSheetUrl() || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) return [];
  try {
    const sep = url.includes('?') ? '&' : '?';
    const r1 = await fetch(`${url}${sep}action=list_settled_numbers`, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(15000)
    });
    const t1 = await r1.text().catch(() => '');
    const p1 = JSON.parse(t1);
    if (p1?.ok && Array.isArray(p1.numbers)) {
      return p1.numbers;
    }
  } catch {}
  try {
    const pending = await fetchWithout2faPendingPages(url);
    return (pending?.rows || []).map(r => normalizePhoneDigitsOnly(r?.number)).filter(d => d.length >= 8);
  } catch {
    return [];
  }
}

function clearCreatorReports() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(REPORTS_JSON, '[]', 'utf8');
  return true;
}

async function fetchWithout2faPendingPages(webhookUrl) {
  const url = String(webhookUrl || loadSheetUrl() || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error('Please enter a valid Apps Script Web App URL (https://script.google.com/...).');
  }
  saveSheetUrl(url);
  const sep = url.includes('?') ? '&' : '?';
  const res = await fetch(`${url}${sep}action=list_no_page`, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(25000)
  });
  const text = await res.text().catch(() => '');
  const check = parseAppsScriptResponse(res, text);
  if (!check.ok) {
    throw new Error(check.message || 'Could not load Without 2FA sheet rows');
  }
  if (!Array.isArray(check.parsed?.rows)) {
    throw new Error('Apps Script needs 1-time update! Click "📋 Script", copy the updated code, and re-deploy a New Version in Google Sheets.');
  }
  return {
    ok: true,
    tab: check.parsed.tab || 'Without 2FA',
    rows: check.parsed.rows
  };
}

function updateLocalAccountPage({ uid = '', profileName = '', number = '', page = '', suspended = false } = {}) {
  const targetUid = String(uid || '').trim();
  const targetProfile = String(profileName || '').trim();
  const targetNum = String(number || '').replace(/^\+/, '').trim();
  if (!targetUid && !targetProfile && !targetNum) return { updated: 0 };
  let updated = 0;
  try {
    if (fs.existsSync(LOCAL_JSON)) {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const hit = (targetUid && String(item?.uid || '').trim() === targetUid) ||
            (targetProfile && String(item?.profileName || '').trim() === targetProfile) ||
            (!targetUid && !targetProfile && targetNum && String(item?.number || '').replace(/^\+/, '').trim() === targetNum);
          if (hit) {
            if (page) item.page = String(page);
            if (suspended) item.suspended = true;
            updated++;
          }
        }
        if (updated > 0) {
          writeJsonAtomic(LOCAL_JSON, parsed);
          writeAccountsCsvFromList(parsed);
        }
      }
    }
  } catch {}
  return { updated };
}

async function updateSheetPageStatus(webhookUrl, { rowIndex = 0, uid = '', number = '', profileName = '', page = '', suspended = false, failed = false } = {}) {
  updateLocalAccountPage({ uid, profileName, number, page, suspended });
  const url = String(webhookUrl || loadSheetUrl() || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) return { ok: false, skipped: true, message: 'No Live Sheet URL configured' };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'update_page',
        rowIndex: Number(rowIndex) || 0,
        uid: String(uid || '').trim(),
        number: String(number || '').replace(/^\+/, '').trim(),
        profileName: String(profileName || '').trim(),
        page: String(page || '').trim(),
        suspended: suspended === true,
        failed: failed === true
      }),
      redirect: 'follow',
      signal: AbortSignal.timeout(20000)
    });
    const text = await res.text().catch(() => '');
    const check = parseAppsScriptResponse(res, text);
    if (!check.ok) return { ok: false, message: check.message };
    return { ok: true, tab: check.parsed?.tab || 'Without 2FA', row: check.parsed?.row || rowIndex, page: check.parsed?.page || page };
  } catch (err) {
    return { ok: false, message: err.message || 'Failed to update Google Sheet page column' };
  }
}

module.exports = {
  GOOGLE_APPS_SCRIPT_CODE,
  LOCAL_CSV,
  LOCAL_JSON,
  REPORTS_JSON,
  SHEET_CONFIG_JSON,
  csvEscape,
  formatLocalDateTime,
  classifyCreatorReport,
  loadSheetUrl,
  saveSheetUrl,
  loadAutoDelete24h,
  saveAutoDelete24h,
  updateProfileSheetStatus,
  loadLocalAccounts,
  findExistingAccountByUid,
  claimUniqueUidForNumber,
  releaseClaimedUidIfOwner,
  saveAccountLocally,
  removeAccountLocally,
  pushToLiveSheet,
  pushReportToLiveSheet,
  removeFromLiveSheet,
  testSheetWebhook,
  syncLocalAccountsToSheet,
  runPendingAutoSheetSyncOnce,
  startAutoSheetSyncLoop,
  loadCreatorReports,
  loadSettledPhoneDigits,
  fetchSheetSettledPhoneDigits,
  saveCreatorReportEntry,
  clearCreatorReports,
  fetchWithout2faPendingPages,
  updateLocalAccountPage,
  updateSheetPageStatus
};
