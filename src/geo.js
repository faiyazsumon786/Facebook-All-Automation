const net = require('net');
const tls = require('tls');

const LOCALES = {
  AF: 'fa-AF', AL: 'sq-AL', DZ: 'ar-DZ', AR: 'es-AR', AM: 'hy-AM', AU: 'en-AU',
  AT: 'de-AT', AZ: 'az-AZ', BD: 'bn-BD', BY: 'be-BY', BE: 'nl-BE', BO: 'es-BO',
  BA: 'bs-BA', BR: 'pt-BR', BG: 'bg-BG', KH: 'km-KH', CA: 'en-CA', CL: 'es-CL',
  CN: 'zh-CN', CO: 'es-CO', CR: 'es-CR', HR: 'hr-HR', CZ: 'cs-CZ', DK: 'da-DK',
  DO: 'es-DO', EC: 'es-EC', EG: 'ar-EG', SV: 'es-SV', EE: 'et-EE', FI: 'fi-FI',
  FR: 'fr-FR', GE: 'ka-GE', DE: 'de-DE', GR: 'el-GR', GT: 'es-GT', HN: 'es-HN',
  HK: 'zh-HK', HU: 'hu-HU', IS: 'is-IS', IN: 'en-IN', ID: 'id-ID', IR: 'fa-IR',
  IQ: 'ar-IQ', IE: 'en-IE', IL: 'he-IL', IT: 'it-IT', JM: 'en-JM', JP: 'ja-JP',
  JO: 'ar-JO', KZ: 'kk-KZ', KE: 'sw-KE', KR: 'ko-KR', KW: 'ar-KW', LV: 'lv-LV',
  LB: 'ar-LB', LT: 'lt-LT', LU: 'fr-LU', MY: 'ms-MY', MT: 'mt-MT', MX: 'es-MX',
  MD: 'ro-MD', MN: 'mn-MN', ME: 'sr-ME', MA: 'ar-MA', NP: 'ne-NP', NL: 'nl-NL',
  NZ: 'en-NZ', NI: 'es-NI', NG: 'en-NG', MK: 'mk-MK', NO: 'nb-NO', OM: 'ar-OM',
  PK: 'ur-PK', PA: 'es-PA', PY: 'es-PY', PE: 'es-PE', PH: 'en-PH', PL: 'pl-PL',
  PT: 'pt-PT', PR: 'es-PR', QA: 'ar-QA', RO: 'ro-RO', RU: 'ru-RU', SA: 'ar-SA',
  RS: 'sr-RS', SG: 'en-SG', SK: 'sk-SK', SI: 'sl-SI', ZA: 'en-ZA', ES: 'es-ES',
  LK: 'si-LK', SE: 'sv-SE', CH: 'de-CH', TW: 'zh-TW', TZ: 'sw-TZ', TH: 'th-TH',
  TN: 'ar-TN', TR: 'tr-TR', UA: 'uk-UA', AE: 'ar-AE', GB: 'en-GB', US: 'en-US',
  UY: 'es-UY', UZ: 'uz-UZ', VE: 'es-VE', VN: 'vi-VN', YE: 'ar-YE', ZW: 'en-ZW'
};

function parseProxy(proxy) {
  if (!proxy) return null;
  if (typeof proxy === 'string') return new URL(proxy);
  if (proxy.server) return new URL(proxy.server);
  if (proxy.host) {
    const u = new URL(`${proxy.scheme || 'http'}://${proxy.host}:${proxy.port || 80}`);
    u.username = proxy.username || '';
    u.password = proxy.password || '';
    return u;
  }
  throw new Error('Invalid proxy configuration');
}

function decodeChunked(raw) {
  let out = '';
  let data = raw;
  while (data.length) {
    const lineEnd = data.indexOf('\r\n');
    if (lineEnd === -1) return out + data;
    const size = parseInt(data.slice(0, lineEnd), 16);
    if (!size) return out;
    out += data.slice(lineEnd + 2, lineEnd + 2 + size);
    data = data.slice(lineEnd + 2 + size + 2);
  }
  return out;
}

function httpsViaProxy(proxyUrl, host, port, request, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const u = new URL(proxyUrl);
    if (!['http:', 'https:'].includes(u.protocol)) return reject(new Error('Geo lookup does not support this proxy scheme'));
    let settled = false;
    const fail = (err) => { if (!settled) { settled = true; socket?.destroy(); reject(err); } };
    const done = (body) => { if (!settled) { settled = true; resolve(body); } };
    let connectHead = '';
    let socket;
    const onConnectData = (chunk) => {
      connectHead += chunk.toString('latin1');
      const idx = connectHead.indexOf('\r\n\r\n');
      if (idx === -1) return;
      const status = connectHead.split('\r\n')[0] || '';
      if (!status.includes(' 200 ')) return fail(new Error('proxy CONNECT failed: ' + status));
      socket.removeListener('data', onConnectData);
      const secure = tls.connect({ socket, servername: host, rejectUnauthorized: true }, () => {
        secure.write(request);
      });
      let headBuf = Buffer.alloc(0);
      let bodyBuf = Buffer.alloc(0);
      let inBody = false;
      let chunked = false;
      secure.on('data', (c) => {
        if (!inBody) {
          headBuf = Buffer.concat([headBuf, c]);
          const sep = headBuf.indexOf('\r\n\r\n');
          if (sep === -1) return;
          chunked = /transfer-encoding:\s*chunked/i.test(headBuf.slice(0, sep).toString('latin1'));
          bodyBuf = headBuf.slice(sep + 4);
          inBody = true;
        } else {
          bodyBuf = Buffer.concat([bodyBuf, c]);
        }
      });
      secure.on('error', fail);
      secure.on('end', () => {
        let latin = bodyBuf.toString('latin1');
        if (chunked) latin = decodeChunked(latin);
        done(Buffer.from(latin, 'latin1').toString('utf8'));
      });
    };
    const connect = u.protocol === 'https:' ? tls.connect : net.connect;
    socket = connect({ host: u.hostname, port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)), ...(u.protocol === 'https:' ? { servername: u.hostname } : {}) }, () => {
      let connectLine = `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n`;
      if (u.username) {
        const auth = Buffer.from(decodeURIComponent(u.username) + ':' + decodeURIComponent(u.password || '')).toString('base64');
        connectLine += `Proxy-Authorization: Basic ${auth}\r\n`;
      }
      socket.write(connectLine + '\r\n');
    });
    socket.setTimeout(Math.max(3500, Number(timeoutMs) || 8000), () => fail(new Error('Proxy lookup timed out')));
    socket.on('data', onConnectData);
    socket.on('error', fail);
  });
}

const COUNTRY_DEFAULTS = {
  US: { countryCode: 'US', locale: 'en-US', timezone: 'America/New_York', geolocation: { latitude: 40.7128, longitude: -74.006, accuracy: 20 } },
  GB: { countryCode: 'GB', locale: 'en-GB', timezone: 'Europe/London', geolocation: { latitude: 51.5074, longitude: -0.1278, accuracy: 20 } },
  UK: { countryCode: 'GB', locale: 'en-GB', timezone: 'Europe/London', geolocation: { latitude: 51.5074, longitude: -0.1278, accuracy: 20 } },
  CA: { countryCode: 'CA', locale: 'en-CA', timezone: 'America/Toronto', geolocation: { latitude: 43.6532, longitude: -79.3832, accuracy: 20 } },
  DE: { countryCode: 'DE', locale: 'de-DE', timezone: 'Europe/Berlin', geolocation: { latitude: 52.52, longitude: 13.405, accuracy: 20 } },
  FR: { countryCode: 'FR', locale: 'fr-FR', timezone: 'Europe/Paris', geolocation: { latitude: 48.8566, longitude: 2.3522, accuracy: 20 } },
  IT: { countryCode: 'IT', locale: 'it-IT', timezone: 'Europe/Rome', geolocation: { latitude: 41.9028, longitude: 12.4964, accuracy: 20 } },
  ES: { countryCode: 'ES', locale: 'es-ES', timezone: 'Europe/Madrid', geolocation: { latitude: 40.4168, longitude: -3.7038, accuracy: 20 } },
  NL: { countryCode: 'NL', locale: 'nl-NL', timezone: 'Europe/Amsterdam', geolocation: { latitude: 52.3676, longitude: 4.9041, accuracy: 20 } },
  AU: { countryCode: 'AU', locale: 'en-AU', timezone: 'Australia/Sydney', geolocation: { latitude: -33.8688, longitude: 151.2093, accuracy: 20 } },
  BD: { countryCode: 'BD', locale: 'bn-BD', timezone: 'Asia/Dhaka', geolocation: { latitude: 23.8103, longitude: 90.4125, accuracy: 20 } },
  IN: { countryCode: 'IN', locale: 'en-IN', timezone: 'Asia/Kolkata', geolocation: { latitude: 28.6139, longitude: 77.209, accuracy: 20 } },
  PK: { countryCode: 'PK', locale: 'ur-PK', timezone: 'Asia/Karachi', geolocation: { latitude: 24.8607, longitude: 67.0011, accuracy: 20 } },
  SG: { countryCode: 'SG', locale: 'en-SG', timezone: 'Asia/Singapore', geolocation: { latitude: 1.3521, longitude: 103.8198, accuracy: 20 } },
  MY: { countryCode: 'MY', locale: 'ms-MY', timezone: 'Asia/Kuala_Lumpur', geolocation: { latitude: 3.139, longitude: 101.6869, accuracy: 20 } },
  ID: { countryCode: 'ID', locale: 'id-ID', timezone: 'Asia/Jakarta', geolocation: { latitude: -6.2088, longitude: 106.8456, accuracy: 20 } },
  PH: { countryCode: 'PH', locale: 'en-PH', timezone: 'Asia/Manila', geolocation: { latitude: 14.5995, longitude: 120.9842, accuracy: 20 } },
  TH: { countryCode: 'TH', locale: 'th-TH', timezone: 'Asia/Bangkok', geolocation: { latitude: 13.7563, longitude: 100.5018, accuracy: 20 } },
  VN: { countryCode: 'VN', locale: 'vi-VN', timezone: 'Asia/Ho_Chi_Minh', geolocation: { latitude: 10.8231, longitude: 106.6297, accuracy: 20 } },
  JP: { countryCode: 'JP', locale: 'ja-JP', timezone: 'Asia/Tokyo', geolocation: { latitude: 35.6762, longitude: 139.6503, accuracy: 20 } },
  KR: { countryCode: 'KR', locale: 'ko-KR', timezone: 'Asia/Seoul', geolocation: { latitude: 37.5665, longitude: 126.978, accuracy: 20 } },
  TR: { countryCode: 'TR', locale: 'tr-TR', timezone: 'Europe/Istanbul', geolocation: { latitude: 41.0082, longitude: 28.9784, accuracy: 20 } },
  PL: { countryCode: 'PL', locale: 'pl-PL', timezone: 'Europe/Warsaw', geolocation: { latitude: 52.2297, longitude: 21.0122, accuracy: 20 } },
  RO: { countryCode: 'RO', locale: 'ro-MD', timezone: 'Europe/Bucharest', geolocation: { latitude: 44.4268, longitude: 26.1025, accuracy: 20 } },
  BR: { countryCode: 'BR', locale: 'pt-BR', timezone: 'America/Sao_Paulo', geolocation: { latitude: -23.5505, longitude: -46.6333, accuracy: 20 } },
  MX: { countryCode: 'MX', locale: 'es-419', timezone: 'America/Mexico_City', geolocation: { latitude: 19.4326, longitude: -99.1332, accuracy: 20 } }
};

const GEO_CACHE_TTL_MS = 5 * 60 * 1000;
const geoCache = new Map();

function inferCountryFromProxy(proxyUrl) {
  if (!proxyUrl) return null;
  const m = /(?:country|geo|cc|region|loc)[-_=:]([a-z]{2})\b/i.exec(String(proxyUrl));
  if (!m) return null;
  const rawCode = m[1].toUpperCase();
  const code = rawCode === 'UK' ? 'GB' : rawCode;
  return COUNTRY_DEFAULTS[code] || (LOCALES[code] ? { countryCode: code, locale: LOCALES[code], timezone: 'UTC', geolocation: null } : { countryCode: code, locale: 'en-US', timezone: 'UTC', geolocation: null });
}

async function fetchIpInfo(proxyUrl, timeoutMs = 8000) {
  if (proxyUrl) {
    const request = `GET / HTTP/1.1\r\nHost: ipwho.is\r\nUser-Agent: Mozilla/5.0\r\nAccept: application/json\r\nConnection: close\r\n\r\n`;
    const text = await withTimeout(httpsViaProxy(proxyUrl, 'ipwho.is', 443, request, timeoutMs), timeoutMs, 'geo lookup via proxy timed out');
    const data = JSON.parse(text.trim());
    if (data && data.success) {
      return {
        status: 'success',
        countryCode: data.country_code,
        timezone: data.timezone?.id || 'UTC',
        lat: data.latitude,
        lon: data.longitude,
        city: data.city,
        query: data.ip
      };
    }
    throw new Error(data?.message || 'ipwho.is failed');
  }
  const fields = 'status,message,countryCode,timezone,lat,lon,city,query';
  const res = await fetch(`http://ip-api.com/json/?fields=${fields}`, { signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  return JSON.parse(text.trim());
}

function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}

async function resolveGeo(profile) {
  const fallback = { locale: 'en-US', timezone: 'UTC', geolocation: null, ip: null };
  let proxyStr = null;
  try {
    const proxy = parseProxy(profile.proxy);
    proxyStr = proxy ? proxy.toString() : null;
    const isRotating = !!(proxyStr && /(?:rotate|rotating)/i.test(proxyStr));
    const cacheKey = proxyStr || 'direct';

    // Fast path 1: reuse cached geo for sticky/direct proxies within TTL
    if (!isRotating) {
      const cached = geoCache.get(cacheKey);
      if (cached && (Date.now() - cached.ts) < GEO_CACHE_TTL_MS) {
        return cached.value;
      }
    }

    // Fast path 2: for rotating proxies with explicit country hint (e.g. -country-bd-rotate),
    // skip slow external geo lookup unless WebRTC specifically needs live IP
    const inferred = inferCountryFromProxy(proxyStr);
    const needsLiveIp = profile.webrtc === 'proxy' || profile.webrtc === 'proxy-udp';
    if (isRotating && inferred && !needsLiveIp) {
      return { ...inferred, ip: null };
    }

    const info = await fetchIpInfo(proxyStr, isRotating ? 4500 : 6500);
    if (info.status !== 'success') {
      return inferred || fallback;
    }
    const resolved = {
      locale: LOCALES[info.countryCode] || 'en-US',
      timezone: info.timezone || 'UTC',
      geolocation: (info.lat !== undefined && info.lon !== undefined) ? { latitude: info.lat, longitude: info.lon, accuracy: 20 } : null,
      countryCode: info.countryCode,
      city: info.city || null,
      ip: info.query || null
    };
    if (!isRotating) {
      geoCache.set(cacheKey, { ts: Date.now(), value: resolved });
    }
    return resolved;
  } catch (err) {
    const inferred = inferCountryFromProxy(proxyStr);
    if (inferred) {
      console.warn(`[geo] lookup failed (${err.message}), inferred ${inferred.countryCode} (${inferred.timezone}) from proxy`);
      return inferred;
    }
    console.warn('[geo] lookup failed, using defaults:', err.message);
    return fallback;
  }
}

async function inspectProxyLocation(proxyInput) {
  let proxyStr = null;
  try {
    const proxy = parseProxy(proxyInput);
    proxyStr = proxy ? proxy.toString() : null;
    if (!proxyStr) return { ok: false, error: 'Empty proxy' };
    const info = await fetchIpInfo(proxyStr, 8500);
    if (info && info.status === 'success') {
      return {
        ok: true,
        countryCode: info.countryCode || '',
        city: info.city || '',
        timezone: info.timezone || '',
        ip: info.query || ''
      };
    }
    const inferred = inferCountryFromProxy(proxyStr);
    return {
      ok: false,
      inferredCode: inferred?.countryCode || '',
      error: 'Could not detect proxy IP location'
    };
  } catch (err) {
    const inferred = inferCountryFromProxy(proxyStr);
    return {
      ok: false,
      inferredCode: inferred?.countryCode || '',
      error: err.message || 'Proxy check failed'
    };
  }
}

module.exports = { resolveGeo, parseProxy, inferCountryFromProxy, inspectProxyLocation };
