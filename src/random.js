const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { LIB, pickWebgl } = require('./presets');

const LOCALES = ['en-US', 'en-GB', 'es-419', 'pt-BR', 'de-DE', 'fr-FR', 'ja-JP', 'zh-CN', 'ar-SA', 'tr-TR', 'hi-IN', 'id-ID', 'vi-VN', 'th-TH', 'ru-RU', 'it-IT', 'pl-PL', 'nl-NL', 'sv-SE', 'ko-KR'];
const DESKTOP_RES = ['1920_1080', '1366_768', '2560_1440', '1536_864', '1280_720', '3840_2160', '1680_1050', '1600_900'];
const MOBILE_RES = ['1080_2408', '1080_2340', '1080_1920', '720_1600', '720_1280', '1440_3120', '2400_1080', '2340_1080'];
const ANDROID_DPR = [2.625, 2.75, 2.8125, 3, 3.5];
const DESKTOP_DPR = [1, 1, 1, 1, 1.25, 1.5, 2];
const DESKTOP_CPU = [2, 4, 4, 6, 8, 8, 8, 12, 16];
const DESKTOP_RAM = [4, 8, 8, 8];
const MOBILE_CPU = [4, 6, 8, 8, 8, 10, 10, 12];
const MOBILE_RAM = [3, 4, 4, 6, 6, 8, 8, 8, 12];
const ANDROID_VERSIONS = ['10', '11', '12', '13', '14', '15'];
const KERNEL_MAJOR = '153';
const IOS_SAFARI_VERSIONS = ['18_5', '18_4_1', '18_4', '18_3_2', '18_3_1', '18_3', '18_2_1', '18_2', '18_1_1', '18_1', '18_0_1', '17_7', '17_6_1', '17_5_1'];
const IPHONE_DEVICES = [
  { name: 'iPhone 16 Pro Max', model: 'iPhone17,2', width: 440, height: 956, dpr: 3 },
  { name: 'iPhone 15 Pro Max', model: 'iPhone16,2', width: 430, height: 932, dpr: 3 },
  { name: 'iPhone 16 Pro', model: 'iPhone17,1', width: 402, height: 874, dpr: 3 },
  { name: 'iPhone 15 Pro', model: 'iPhone16,1', width: 393, height: 852, dpr: 3 },
  { name: 'iPhone 14', model: 'iPhone14,7', width: 390, height: 844, dpr: 3 }
];

function iosSafariUa(offset = null) {
  const idx = Number.isInteger(offset) ? (Math.abs(offset) % IOS_SAFARI_VERSIONS.length) : Math.floor(Math.random() * IOS_SAFARI_VERSIONS.length);
  const osVer = IOS_SAFARI_VERSIONS[idx];
  const safariVer = osVer.split('_').slice(0, 2).join('.');
  return `Mozilla/5.0 (iPhone; CPU iPhone OS ${osVer} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${safariVer} Mobile/15E148 Safari/604.1`;
}

const SAMSUNG_MODELS = {
  'Samsung Galaxy S8+': 'SM-G955F',
  'Samsung Galaxy S20 Ultra': 'SM-G988B',
  'Samsung Galaxy A55': 'SM-A556E',
  'Samsung Galaxy A51/71': 'SM-A515F',
  'Galaxy Z Fold 6': 'SM-F956B',
  'Galaxy Z Fold 5': 'SM-F946B',
  'Galaxy Tab S4': 'SM-T830'
};

const rnd = (arr) => arr[Math.floor(Math.random() * arr.length)];
const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const chance = (p) => Math.random() < p;
const hexBytes = (n) => Array.from(crypto.randomBytes(n)).map((b) => b.toString(16).padStart(2, '0'));

function randomMac() {
  const b = crypto.randomBytes(6);
  b[0] = (b[0] & 0xfe) | 0x02;
  return Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join(':');
}

function randomDesktopName() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let s = '';
  for (let i = 0; i < 7; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return 'DESKTOP-' + s;
}

function detectInstalledChromeVersion() {
  const dirs = [
    'C:\\Program Files\\Google\\Chrome\\Application',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application'
  ];
  for (const dir of dirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      const entries = fs.readdirSync(dir);
      const verDir = entries.find(e => /^\d+\.\d+\.\d+\.\d+$/.test(e));
      if (verDir) {
        return { full: verDir, major: verDir.split('.')[0] };
      }
    } catch {}
  }
  return { full: `${KERNEL_MAJOR}.0.8010.52`, major: KERNEL_MAJOR };
}

function androidUa(model) {
  const detected = detectInstalledChromeVersion();
  // Real modern Chrome on Android uses UA Reduction ("Android 10; K"); real model & OS go in Sec-CH-UA headers
  return `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${detected.major}.0.0.0 Mobile Safari/537.36`;
}

function buildUaCandidate(target, baseMajor, offset, forceEdge = false) {
  const verMajor = Math.max(120, baseMajor - offset);
  if (target === 'macOS' || target === 'MacOS') {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${verMajor}.0.0.0 Safari/537.36`;
  }
  if (target === 'Linux') {
    const distro = (offset <= 1 && forceEdge)
      ? 'X11; CrOS x86_64 14541.0.0'
      : 'X11; Linux x86_64';
    return `Mozilla/5.0 (${distro}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${verMajor}.0.0.0 Safari/537.36`;
  }
  if (forceEdge) {
    const edgeBuild = randInt(3350, 3890);
    const edgePatch = randInt(32, 195);
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${verMajor}.0.0.0 Safari/537.36 Edg/${verMajor}.0.${edgeBuild}.${edgePatch}`;
  }
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${verMajor}.0.0.0 Safari/537.36`;
}

function generateRandomUserAgent(platform = 'Windows', opts = {}) {
  const target = platform === 'random'
    ? rnd(['Windows', 'macOS', 'Linux', 'Android'])
    : platform;
  const exclude = opts?.excludeUas instanceof Set ? opts.excludeUas : null;

  if (target === 'iPhone') {
    const startIdx = Number.isInteger(opts?.slotIndex) ? opts.slotIndex : Math.floor(Math.random() * IOS_SAFARI_VERSIONS.length);
    for (let i = 0; i < IOS_SAFARI_VERSIONS.length; i++) {
      const candidate = iosSafariUa(startIdx + i);
      if (!exclude || !exclude.has(candidate)) return candidate;
    }
    return iosSafariUa(startIdx);
  }

  if (target === 'Android') {
    let ua = mobileFromDevice(target).userAgent;
    if (exclude) {
      for (let t = 0; t < 10 && exclude.has(ua); t++) {
        ua = mobileFromDevice(target).userAgent;
      }
    }
    return ua;
  }

  const detected = detectInstalledChromeVersion();
  if (opts?.nativeExact && target === 'Windows') {
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${detected.full} Safari/537.36`;
  }

  const baseMajor = Number(detected.major) || 158;
  const offsets = [0, 1, 2, 3, 4, 5]; // e.g. 158 down to 153

  if (target === 'Windows') {
    // Rotate cleanly across Chrome 158..153 first (plus Edge variants) so parallel slots stay distinct
    const variants = [];
    for (const off of offsets) {
      variants.push({ off, edge: false });
    }
    for (const off of offsets.slice(0, 4)) {
      variants.push({ off, edge: true });
    }
    const startIdx = Number.isInteger(opts?.slotIndex) ? (opts.slotIndex % variants.length) : Math.floor(Math.random() * variants.length);
    for (let i = 0; i < variants.length; i++) {
      const v = variants[(startIdx + i) % variants.length];
      const candidate = buildUaCandidate('Windows', baseMajor, v.off, v.edge);
      if (!exclude || !exclude.has(candidate)) {
        return candidate;
      }
    }
    const fallback = variants[startIdx % variants.length];
    return buildUaCandidate('Windows', baseMajor, fallback.off, fallback.edge);
  }

  if (target === 'Linux') {
    const linuxVariants = [];
    for (const off of offsets) {
      linuxVariants.push({ off, cros: false });
      if (off <= 1) linuxVariants.push({ off, cros: true }); // CrOS 158 & 157
    }
    const startIdx = Number.isInteger(opts?.slotIndex) ? (opts.slotIndex % linuxVariants.length) : Math.floor(Math.random() * linuxVariants.length);
    for (let i = 0; i < linuxVariants.length; i++) {
      const v = linuxVariants[(startIdx + i) % linuxVariants.length];
      const candidate = buildUaCandidate('Linux', baseMajor, v.off, v.cros);
      if (!exclude || !exclude.has(candidate)) {
        return candidate;
      }
    }
    const fallback = linuxVariants[startIdx % linuxVariants.length];
    return buildUaCandidate('Linux', baseMajor, fallback.off, fallback.cros);
  }

  const startOff = Number.isInteger(opts?.slotIndex) ? (opts.slotIndex % offsets.length) : Math.floor(Math.random() * offsets.length);
  for (let i = 0; i < offsets.length; i++) {
    const candidate = buildUaCandidate(target, baseMajor, offsets[(startOff + i) % offsets.length], false);
    if (!exclude || !exclude.has(candidate)) {
      return candidate;
    }
  }
  return buildUaCandidate(target, baseMajor, offsets[startOff], false);
}

function mobileFromDevice(platform) {
  if (platform === 'iPhone') {
    const dev = rnd(IPHONE_DEVICES);
    return {
      userAgent: iosSafariUa(),
      dpr: dev.dpr,
      width: dev.width,
      height: dev.height,
      screenResolution: `${Math.round(dev.width * dev.dpr)}_${Math.round(dev.height * dev.dpr)}`,
      model: dev.model,
      name: dev.name
    };
  }
  let pool = LIB.standardDevices.filter((d) => d.type === 'phone');
  pool = pool.filter((d) => {
    if (/^(iPhone|iPad)|JioPhone|Facebook|Nest|Surface|Duo|Fold|Tab/i.test(d.title)) return false;
    const vw = d.screen?.vertical?.width || 390;
    const vh = d.screen?.vertical?.height || 844;
    return vw >= 360 && vw <= 440 && vh >= 780;
  });
  if (!pool.length) pool = LIB.standardDevices.filter((d) => d.type === 'phone' && !/iPhone|Surface|Duo|Fold|Tab/i.test(d.title));
  const d = rnd(pool);
  const vertical = d.screen ? d.screen.vertical : { width: 390, height: 844 };
  const dpr = d.screen && d.screen['device-pixel-ratio'] ? d.screen['device-pixel-ratio'] : rnd(ANDROID_DPR);
  const res = `${Math.round(vertical.width * dpr)}_${Math.round(vertical.height * dpr)}`;
  const model = SAMSUNG_MODELS[d.title] || d.title.replace(/[()]/g, '').trim();
  return {
    userAgent: androidUa(model),
    dpr,
    screenResolution: res,
    model,
    name: d.title
  };
}

function voicesFor(locale) {
  const base = String(locale || 'en-US');
  const tag = base.split('-')[0].toUpperCase();
  return [
    { name: `Google ${base}`, lang: base },
    { name: `Google ${tag} English`, lang: base },
    { name: `Google ${base} Female`, lang: base }
  ];
}

function generateRandomProfile(opts = {}) {
  const platforms = opts.platforms && opts.platforms.length ? opts.platforms : ['Android', 'iPhone', 'Windows', 'macOS', 'Linux'];
  const platform = rnd(platforms);
  const isMobile = platform === 'Android' || platform === 'iPhone';
  const seed = crypto.randomBytes(8).toString('hex');

  const locale = opts.locale || 'en-US';

  const profile = {
    engine: 'kernel',
    id: 'pf_' + seed,
    browserPlatform: platform,
    isMobile,
    locale,
    timezoneId: 'auto',
    geolocation: 'auto',
    hardware: {
      cpu: isMobile ? rnd(MOBILE_CPU) : rnd(DESKTOP_CPU),
      ram: isMobile ? rnd(MOBILE_RAM) : rnd(DESKTOP_RAM)
    },
    canvas: { mode: chance(0.5) ? 'noise' : 'real' },
    audioContext: { mode: chance(0.5) ? 'noise' : 'real' },
    clientRects: chance(0.6) ? { mode: 'noise' } : { mode: 'real' },
    mediaDevices: { mode: isMobile ? 'real' : 'noise' },
    webrtc: rnd(['real', 'proxy-udp', 'proxy-udp', 'disabled']),
    connectionType: isMobile ? rnd(['default', 'default', 'wifi', 'cellular']) : 'default',
    dnt: chance(0.3),
    portScanProtection: chance(0.7),
    gyroscope: isMobile && chance(0.7),
    hardwareAcceleration: chance(0.9) ? 'default' : 'off',
    webgpu: chance(0.8) ? 'on' : 'off',
    tlsFeaturesDisabled: chance(0.15),
    headless: false,
    openHiddenDevTools: false
  };

  if (isMobile && chance(0.5)) {
    profile.speechVoices = voicesFor(locale);
  }

  const webgl = pickWebgl(platform, randInt(0, 100000));
  profile.webgl = chance(0.5)
    ? { mode: 'noise', vendor: webgl.vendor, renderer: webgl.renderer, architecture: webgl.architecture }
    : { mode: 'real', vendor: webgl.vendor, renderer: webgl.renderer, architecture: webgl.architecture };

  if (isMobile) {
    const dev = mobileFromDevice(platform);
    profile.userAgent = dev.userAgent;
    profile.dpr = dev.dpr;
    profile.screenResolution = dev.screenResolution;
    profile.device = { name: dev.name, model: dev.model, mac: randomMac() };
    if (platform === 'Android') {
      const det = detectInstalledChromeVersion();
      profile.clientHints = {
        platform_version: rnd(['14.0.0', '15.0.0']),
        build_patch: det.full.split('.').slice(2).join('.') || '8127.108'
      };
    }
  } else {
    profile.screenResolution = rnd(DESKTOP_RES);
    profile.dpr = rnd(DESKTOP_DPR);
    profile.userAgent = generateRandomUserAgent(platform);
    profile.clientHints = {
      platform_version: platform === 'Windows'
        ? rnd(['10.0.0', '13.0.0', '14.0.0', '15.0.0', '16.0.0'])
        : (platform === 'macOS' || platform === 'MacOS' ? rnd(['13.6.4', '14.6.1', '15.1.1', '15.2.0']) : '6.12.0'),
      build_patch: `${randInt(6700, 7450)}.${randInt(35, 220)}`
    };
    profile.device = { name: randomDesktopName(), model: '', mac: randomMac() };
  }

  if (opts.namePrefix) profile._namePrefix = opts.namePrefix;
  return profile;
}

function generateBatch(count, opts = {}) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const p = generateRandomProfile(opts);
    const prefix = opts.namePrefix || 'profile';
    p.name = `${prefix}-${String(i + 1).padStart(2, '0')}-${hexBytes(2).join('')}`;
    delete p._namePrefix;
    out.push(p);
  }
  return out;
}

module.exports = { generateRandomProfile, generateBatch, randomMac, generateRandomUserAgent, detectInstalledChromeVersion };
