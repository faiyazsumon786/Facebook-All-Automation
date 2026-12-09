const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const KEYAUTH_ENDPOINT = 'https://keyauth.win/api/1.3/';
const KEYAUTH_APP_NAME = 'Fb Creator Tools';
const KEYAUTH_OWNER_ID = 'oUYaFjENEh';
const KEYAUTH_VERSION = '1.0';

let cachedHwid = null;
let activeSession = null;
let activeCheckPromise = null;

function isExplicitLicenseRejection(message = '') {
  const m = String(message || '').toLowerCase();
  if (!m) return false;
  // Ephemeral KeyAuth session errors or transient HTTP/network glitches must NOT wipe saved valid keys
  if (
    m.includes('session not found') ||
    m.includes('use latest code') ||
    m.includes('internet') ||
    m.includes('timed out') ||
    m.includes('fetch failed') ||
    m.includes('network') ||
    m.includes('unexpected response') ||
    m.includes('initialization failed') ||
    m.includes('too many requests') ||
    m.includes('rate limit')
  ) {
    return false;
  }
  return (
    m.includes('invalid') ||
    m.includes('key not found') ||
    m.includes('license not found') ||
    (m.includes('not found') && !m.includes('session')) ||
    m.includes('does not exist') ||
    m.includes("doesn't exist") ||
    m.includes('hwid') ||
    m.includes('expired') ||
    m.includes('banned') ||
    m.includes('blacklist') ||
    m.includes('disabled') ||
    m.includes('paused') ||
    m.includes('subscription') ||
    m.includes('validation failed')
  );
}

function readWindowsMachineGuid() {
  if (process.platform !== 'win32') return '';
  try {
    const out = execFileSync(
      'reg',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
      { windowsHide: true, encoding: 'utf8', timeout: 3000 }
    );
    const m = /MachineGuid\s+REG_\w+\s+([^\r\n]+)/i.exec(out || '');
    return m ? m[1].trim() : '';
  } catch {
    return '';
  }
}

function getHwid() {
  if (cachedHwid) return cachedHwid;
  const machineGuid = readWindowsMachineGuid();
  const cpuModel = (os.cpus() && os.cpus()[0] && os.cpus()[0].model) || '';
  const fingerprintSource = [
    machineGuid || os.hostname(),
    os.platform(),
    os.arch(),
    cpuModel,
    String(os.totalmem() || 0),
    KEYAUTH_OWNER_ID
  ].join('|');
  cachedHwid = crypto.createHash('sha256').update(fingerprintSource).digest('hex').slice(0, 32).toUpperCase();
  return cachedHwid;
}

function licenseStorageKey() {
  return crypto.createHash('sha256').update(`${getHwid()}|${KEYAUTH_OWNER_ID}|${KEYAUTH_APP_NAME}`).digest();
}

function getLicenseFilePath() {
  try {
    const electron = require('electron');
    if (electron && electron.app) {
      return path.join(electron.app.getPath('userData'), 'keyauth-license.dat');
    }
  } catch {}
  return path.join(path.resolve(__dirname, '..'), 'data', '.keyauth-license.dat');
}

function saveEncryptedLicense(licenseKey) {
  const cleanKey = String(licenseKey || '').trim();
  if (!cleanKey) return false;
  const filePath = getLicenseFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', licenseStorageKey(), iv);
  const payload = JSON.stringify({
    key: cleanKey,
    hwid: getHwid(),
    savedAt: Date.now()
  });
  const enc = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  fs.writeFileSync(filePath, JSON.stringify({
    v: 1,
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    data: enc.toString('hex')
  }));
  return true;
}

function loadEncryptedLicense() {
  try {
    const filePath = getLicenseFilePath();
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!raw || !raw.iv || !raw.tag || !raw.data) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', licenseStorageKey(), Buffer.from(raw.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(raw.tag, 'hex'));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(raw.data, 'hex')),
      decipher.final()
    ]).toString('utf8');
    const parsed = JSON.parse(dec);
    if (!parsed || parsed.hwid !== getHwid() || !parsed.key) return null;
    return parsed.key;
  } catch {
    return null;
  }
}

function clearSavedLicense() {
  activeSession = null;
  try {
    const filePath = getLicenseFilePath();
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {}
}

async function postKeyAuth(params) {
  const body = new URLSearchParams(params);
  const res = await fetch(KEYAUTH_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'FbCreatorTools-Client/1.0'
    },
    body: body.toString(),
    signal: AbortSignal.timeout(15000)
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Unexpected response from KeyAuth (HTTP ${res.status})`);
  }
}

async function initKeyAuth() {
  const data = await postKeyAuth({
    type: 'init',
    ver: KEYAUTH_VERSION,
    name: KEYAUTH_APP_NAME,
    ownerid: KEYAUTH_OWNER_ID
  });
  if (!data || !data.success || !data.sessionid) {
    throw new Error(data?.message || 'KeyAuth initialization failed');
  }
  return data.sessionid;
}

async function verifyLicense(rawKey) {
  const key = String(rawKey || '').trim();
  if (!key) return { ok: false, message: 'Please enter a valid license key.' };
  const hwid = getHwid();
  try {
    let sessionid = '';
    let res = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      sessionid = await initKeyAuth();
      res = await postKeyAuth({
        type: 'license',
        key,
        hwid,
        sessionid,
        name: KEYAUTH_APP_NAME,
        ownerid: KEYAUTH_OWNER_ID
      });
      if (res && res.success === true) break;
      const msg = String(res?.message || '').toLowerCase();
      if (attempt === 0 && (msg.includes('session') || msg.includes('use latest code'))) {
        await new Promise(r => setTimeout(r, 350));
        continue;
      }
      break;
    }
    if (!res || res.success !== true) {
      return { ok: false, hwid, message: res?.message || 'License validation failed.' };
    }

    const sub = Array.isArray(res.info?.subscriptions) && res.info.subscriptions[0]
      ? res.info.subscriptions[0]
      : null;
    const expiryUnix = sub?.expiry ? Number(sub.expiry) : null;

    saveEncryptedLicense(key);
    activeSession = {
      verified: true,
      sessionid,
      key,
      hwid,
      username: res.info?.username || 'Licensed User',
      subscription: sub?.subscription || 'Standard',
      expiry: expiryUnix ? new Date(expiryUnix * 1000).toISOString() : null,
      verifiedAt: Date.now()
    };
    return { ok: true, session: activeSession };
  } catch (err) {
    const msg = err?.name === 'TimeoutError'
      ? 'KeyAuth server timed out. Check your internet connection.'
      : (err?.message || 'Could not reach KeyAuth license server.');
    return { ok: false, hwid, message: msg };
  }
}

async function checkSavedLicense() {
  const savedKey = loadEncryptedLicense();
  if (!savedKey) {
    return { ok: false, noKey: true, hwid: getHwid(), message: '' };
  }
  const result = await verifyLicense(savedKey);
  if (!result.ok && isExplicitLicenseRejection(result.message)) {
    clearSavedLicense();
  }
  return result;
}

async function refreshSessionWithSavedKey(savedKey, fallbackMessage = 'License validation failed.') {
  const reauth = await verifyLicense(savedKey);
  if (reauth.ok) return { ok: true, refreshed: true };
  const errMsg = reauth.message || fallbackMessage;
  if (isExplicitLicenseRejection(errMsg)) {
    clearSavedLicense();
    return { ok: false, message: errMsg };
  }
  return { ok: true, transient: true };
}

async function checkActiveSession() {
  if (activeCheckPromise) return activeCheckPromise;
  activeCheckPromise = (async () => {
    const savedKey = activeSession?.key || loadEncryptedLicense();
    if (!activeSession || !activeSession.sessionid) {
      if (savedKey) return refreshSessionWithSavedKey(savedKey);
      return { ok: false, message: 'No active session' };
    }
    try {
      const res = await postKeyAuth({
        type: 'check',
        sessionid: activeSession.sessionid,
        name: KEYAUTH_APP_NAME,
        ownerid: KEYAUTH_OWNER_ID
      });
      if (res && res.success === true) return { ok: true };

      // KeyAuth expires idle session IDs periodically ("Session not found. Use latest code...").
      // Re-verify the stored license key + HWID cleanly to obtain a fresh session instead of logging out.
      if (savedKey) {
        return refreshSessionWithSavedKey(savedKey, res?.message || 'License session ended or revoked.');
      }

      const rawMsg = res?.message || 'License session ended or revoked.';
      if (isExplicitLicenseRejection(rawMsg)) {
        clearSavedLicense();
      }
      return { ok: false, message: rawMsg };
    } catch {
      // Transient network blip during active run: allow next check to verify
      return { ok: true, transient: true };
    }
  })().finally(() => {
    activeCheckPromise = null;
  });
  return activeCheckPromise;
}

function getSessionInfo() {
  return activeSession;
}

module.exports = {
  KEYAUTH_APP_NAME,
  KEYAUTH_OWNER_ID,
  KEYAUTH_VERSION,
  getHwid,
  verifyLicense,
  checkSavedLicense,
  checkActiveSession,
  clearSavedLicense,
  getSessionInfo
};
