const { accountIdFromLine } = require('./cookies');
const ENDPOINT = 'https://check.fb.tools/api/check/facebook';
const MAX_AGE = 15 * 60 * 1000;
const results = new Map();
const pending = new Map();

function profileUid(profile, name = profile?.name || '') {
  if (!profile && name) {
    try { profile = require('./index').loadProfile(name); } catch {}
  }
  if (!profile) {
    const fallback = (/^fb-(\d+)(?:-\d+)?$/.exec(name) || [])[1];
    return fallback && /^\d{1,30}$/.test(fallback) ? fallback : null;
  }
  const lines = Array.isArray(profile.importCookie) ? profile.importCookie : [profile.importCookie];
  const ids = [...new Set(lines.filter(line => typeof line === 'string').map(accountIdFromLine).filter(Boolean))];
  if (ids.length > 1) return null;
  const fallbackProfileUid = (profile.uid && /^\d{1,30}$/.test(String(profile.uid))) ? String(profile.uid) : null;
  const uid = ids[0] || fallbackProfileUid || (/^fb-(\d+)(?:-\d+)?$/.exec(name) || [])[1];
  return uid && /^\d{1,30}$/.test(uid) ? uid : null;
}

// Accept NDJSON as well as adjacent pretty-printed JSON objects from the service.
function parseEvents(text) {
  const events = [];
  let start = -1, depth = 0, quoted = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (start === -1) {
      if (/\s/.test(ch)) continue;
      if (ch !== '{') throw new Error('Unexpected checker response');
      start = i;
    }
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      events.push(JSON.parse(text.slice(start, i + 1)));
      start = -1;
    }
  }
  if (start !== -1) throw new Error('Incomplete checker response');
  return events;
}

function normalizeStatusResult(uid, status) {
  const providerStatus = typeof status?.name === 'string' ? status.name : '';
  const normalized = providerStatus.toLowerCase();
  const state = normalized === 'valid' ? 'alive' : ['invalid', 'noexist'].includes(normalized) ? 'dead' : 'error';
  return {
    uid,
    state,
    providerStatus,
    message: String(status?.message || 'Unrecognized checker status').slice(0, 200),
    checkedAt: Date.now()
  };
}

async function queryCheckerBatch(uids, fetchImpl = fetch) {
  const response = await fetchImpl(ENDPOINT, {
    method: 'POST',
    signal: AbortSignal.timeout(28000),
    headers: { accept: 'application/x-ndjson', 'content-type': 'application/json', origin: 'https://check.fb.tools', referer: 'https://check.fb.tools/' },
    body: JSON.stringify({ inputData: uids, userLang: 'en', checkFriends: false })
  });
  if (!response.ok) {
    await response.body?.cancel();
    const err = new Error(`Checker returned HTTP ${response.status}`);
    err.httpStatus = response.status;
    throw err;
  }
  let text = '', size = 0;
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 1024 * 1024) throw new Error('Checker response is too large');
    text += decoder.decode(chunk, { stream: true });
  }
  text += decoder.decode();
  const byUid = new Map();
  for (const event of parseEvents(text)) {
    if (event.event !== 'result') continue;
    const evUid = String(event.data?.uid || event.data?.account || '');
    if (evUid && uids.includes(evUid) && !byUid.has(evUid)) {
      byUid.set(evUid, normalizeStatusResult(evUid, event.data?.status));
    }
  }
  return byUid;
}

function isRetryableCheckerError(error) {
  const st = error?.httpStatus;
  return error?.name === 'TimeoutError' || st === 429 || (st >= 500 && st < 600) || /fetch failed|network|econnreset|etimedout/i.test(error?.message || '');
}

async function checkUid(uid, fetchImpl = fetch) {
  if (!/^\d{1,30}$/.test(uid)) throw new Error('Invalid UID');
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const byUid = await queryCheckerBatch([uid], fetchImpl);
      const res = byUid.get(uid);
      if (!res) throw new Error('Checker did not return a unique result for this UID');
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < 2 && isRetryableCheckerError(err)) {
        await new Promise(r => setTimeout(r, 900 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function getUidCheck(name, profile) {
  const result = results.get(name);
  return result && result.uid === profileUid(profile, name) ? result : null;
}

function isDeletableDead(name, profile, now = Date.now()) {
  const result = getUidCheck(name, profile);
  return !!result && result.state === 'dead' && now - result.checkedAt < MAX_AGE;
}

async function checkProfileUid(name, profile, fetchImpl = fetch) {
  const uid = profileUid(profile, name);
  if (!uid) {
    const result = { uid: null, state: 'skipped', message: 'No unambiguous UID in cookies or profile name', checkedAt: Date.now() };
    results.set(name, result);
    return result;
  }
  const key = name + ':' + uid;
  if (pending.has(key)) return pending.get(key);
  results.delete(name);
  const task = (async () => {
    let result;
    try { result = await checkUid(uid, fetchImpl); }
    catch (error) { result = { uid, state: 'error', message: error.name === 'TimeoutError' ? 'Checker timed out; retry' : error.message, checkedAt: Date.now() }; }
    results.set(name, result);
    return result;
  })();
  pending.set(key, task);
  try { return await task; } finally { pending.delete(key); }
}

async function checkBatchProfileUids(names = [], loadProfileFn = null, fetchImpl = fetch) {
  const loader = loadProfileFn || ((n) => require('./index').loadProfile(n));
  const output = {};
  const uidTargets = [];

  for (const name of names) {
    let prof = null;
    try { prof = loader(name); } catch {}
    const uid = profileUid(prof, name);
    if (!uid) {
      const skippedRes = { uid: null, state: 'skipped', message: 'No unambiguous UID in cookies or profile name', checkedAt: Date.now() };
      results.set(name, skippedRes);
      output[name] = skippedRes;
    } else {
      uidTargets.push({ name, prof, uid });
    }
  }

  const CHUNK_SIZE = 10;
  for (let i = 0; i < uidTargets.length; i += CHUNK_SIZE) {
    const chunk = uidTargets.slice(i, i + CHUNK_SIZE);
    const uniqueUids = [...new Set(chunk.map(t => t.uid))];
    let batchMap = null;
    let batchErr = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        batchMap = await queryCheckerBatch(uniqueUids, fetchImpl);
        batchErr = null;
        break;
      } catch (err) {
        batchErr = err;
        if (attempt < 2 && isRetryableCheckerError(err)) {
          await new Promise(r => setTimeout(r, 1100 * (attempt + 1)));
          continue;
        }
        break;
      }
    }

    for (const target of chunk) {
      const hit = batchMap?.get(target.uid);
      if (hit && hit.state !== 'error') {
        results.set(target.name, hit);
        output[target.name] = hit;
      } else {
        // Fallback single-check with retry if batch missed/errored for this UID
        try {
          const singleRes = await checkProfileUid(target.name, target.prof, fetchImpl);
          output[target.name] = singleRes;
        } catch (err) {
          const errMsg = batchErr?.name === 'TimeoutError' ? 'Checker timed out; retry' : (batchErr?.message || err.message || 'Check failed');
          const failRes = { uid: target.uid, state: 'error', message: errMsg, checkedAt: Date.now() };
          results.set(target.name, failRes);
          output[target.name] = failRes;
        }
      }
    }

    if (i + CHUNK_SIZE < uidTargets.length) {
      await new Promise(r => setTimeout(r, 450));
    }
  }

  return output;
}

function forgetUidCheck(name) { results.delete(name); }
module.exports = { profileUid, parseEvents, checkUid, checkProfileUid, checkBatchProfileUids, getUidCheck, isDeletableDead, forgetUidCheck };
