const fs = require('fs');
const path = require('path');
const { resolveGeo } = require('./geo');
const { launchKernel, waitForCdp } = require('./kernel');
const { connectOverCDP } = require('./cdp');
const { detectInstalledChromeVersion } = require('./random');

const { storageRoot, packaged } = require('./storage');

const DEFAULT_UAS = {
  Android: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.52 Mobile Safari/537.36',
  iPhone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  Windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.52 Safari/537.36',
  macOS: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.52 Safari/537.36',
  MacOS: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.52 Safari/537.36',
  Linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.52 Safari/537.36'
};

function defaultUserAgent(p) {
  const platform = p.browserPlatform || (p.isMobile ? 'Android' : 'Windows');
  return p.userAgent || DEFAULT_UAS[platform] || DEFAULT_UAS.Windows;
}

function loadProfile(name) {
  const file = name.endsWith('.json') ? name : `${name}.json`;
  const candidates = [
    path.join(storageRoot, 'profiles', file),
    ...(packaged ? [] : [path.resolve(process.cwd(), file)])
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return JSON.parse(fs.readFileSync(candidate, 'utf8'));
    }
  }
  throw new Error(`profile not found: ${name}`);
}

function listProfiles() {
  const dir = path.join(storageRoot, 'profiles');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
}

function resolveAuto(p, geo) {
  const out = { ...p };
  if (p.locale === 'auto' || p.language === 'auto' || p.displayLanguage === 'auto') {
    out.locale = geo.locale;
  }
  if (p.timezoneId === 'auto') out.timezoneId = geo.timezone;
  if (out.timezoneId && out.timezoneId !== 'auto') out.timezone = out.timezoneId;
  if (p.geolocation === 'auto') out.geolocation = geo.geolocation;
  return out;
}

function buildUaMetadata(p) {
  const uaStr = p.userAgent || '';
  const isIosSafari = /iPhone|iPad|iPod/i.test(uaStr) && !/Chrome\/|CriOS\/|Edg\//i.test(uaStr);
  const major = (uaStr.match(/Chrome\/(\d+)\./) || [])[1] || '153';
  const rawFull = (uaStr.match(/Chrome\/([\d.]+)/) || [])[1] || `${major}.0.0.0`;
  const edgeMatch = uaStr.match(/Edg\/(\d+)\.([\d.]+)/);
  const ch = p.clientHints || {};
  // Seed build.patch from real installed Chrome when major matches (avoid mismatching Chromium/TLS build)
  const detectedChrome = detectInstalledChromeVersion();
  const detectedBp = (detectedChrome && detectedChrome.major === major && detectedChrome.full)
    ? detectedChrome.full.split('.').slice(2).join('.')
    : '';
  let fallbackBp = ch.build_patch || detectedBp;
  if (!fallbackBp) {
    const s = String(p.id || p.name || major);
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    h = h >>> 0;
    fallbackBp = `${6750 + (h % 650)}.${40 + ((h >>> 10) % 180)}`;
  }
  const full = rawFull.endsWith('.0.0.0') ? `${major}.0.${fallbackBp}` : rawFull;
  const edgeFull = edgeMatch ? `${edgeMatch[1]}.${edgeMatch[2]}` : full;
  const rawRam = p.hardware && p.hardware.ram ? Number(p.hardware.ram) : 8;
  // W3C Device Memory spec & Chrome cap navigator.deviceMemory at 8
  const ram = Math.min(8, Math.max(2, Number.isFinite(rawRam) ? rawRam : 8));
  const cpu = p.hardware && p.hardware.cpu ? Number(p.hardware.cpu) : 8;
  const dnt = p.dnt ? '1' : null;
  const platform = p.browserPlatform || (p.isMobile ? 'Android' : 'Windows');
  const isMobile = !!p.isMobile;
  const mainBrand = edgeMatch ? 'Microsoft Edge' : 'Google Chrome';
  const mainMajor = edgeMatch ? edgeMatch[1] : major;
  const mainFull = edgeMatch ? edgeFull : full;
  const brands = [
    { brand: 'Chromium', version: major },
    { brand: 'Not(A:Brand', version: '24' },
    { brand: mainBrand, version: mainMajor }
  ];
  const fullVersionList = [
    { brand: 'Chromium', version: full },
    { brand: 'Not(A:Brand', version: '24.0.0.0' },
    { brand: mainBrand, version: mainFull }
  ];
  let uaMeta;
  let navPlatform = 'Win32';
  if (isMobile) {
    const androidUaMatch = /Android\s+([\d.]+);\s*([^)]+)\)/i.exec(uaStr);
    const parsedAndroidModel = androidUaMatch && androidUaMatch[2] && androidUaMatch[2].trim() !== 'K' ? androidUaMatch[2].trim() : '';
    const parsedAndroidVer = parsedAndroidModel && androidUaMatch ? (androidUaMatch[1].includes('.') ? androidUaMatch[1] : `${androidUaMatch[1]}.0.0`) : '';
    const isIos = platform === 'iPhone';
    const model = isIos ? ((p.device && p.device.model) || 'iPhone16,2') : (parsedAndroidModel || (p.device && p.device.model) || 'SM-A546B');
    navPlatform = isIos ? 'iPhone' : 'Linux armv8l';
    uaMeta = {
      brands,
      fullVersion: full,
      fullVersionList,
      mobile: true,
      platform: isIos ? 'iOS' : 'Android',
      platformVersion: isIos ? (ch.platform_version || '18.5') : (parsedAndroidVer || ch.platform_version || '14.0.0'),
      architecture: ch.architecture || (isIos ? '' : 'arm'),
      model,
      bitness: ch.bitness || '64',
      wow64: false
    };
  } else {
    const isMac = platform === 'macOS' || platform === 'MacOS';
    const isLinux = platform === 'Linux';
    navPlatform = isMac ? 'MacIntel' : (isLinux ? 'Linux x86_64' : 'Win32');
    uaMeta = {
      brands,
      fullVersion: full,
      fullVersionList,
      mobile: false,
      platform: isMac ? 'macOS' : (isLinux ? 'Linux' : 'Windows'),
      platformVersion: ch.platform_version || (isMac ? '15.1.1' : (isLinux ? '6.12.0' : '15.0.0')),
      architecture: ch.architecture || (isMac ? 'arm' : 'x86'),
      model: ch.model || '',
      bitness: ch.bitness || '64',
      wow64: ch.wow64 === '1'
    };
  }
  return { major, full, ram, cpu, dnt, uaMeta, navPlatform, isIosSafari, isMobile };
}

function kernelUaDataPatch(p, { spoofChromeFp = false, hasCdpUaOverride = false } = {}) {
  const { major, full, ram, cpu, dnt, uaMeta, navPlatform, isIosSafari, isMobile } = buildUaMetadata(p);
  const seedKey = String(p.id || p.name || `${Date.now()}`);
  const glVendor = p.webgl && p.webgl.vendor ? String(p.webgl.vendor) : '';
  const glRenderer = p.webgl && p.webgl.renderer ? String(p.webgl.renderer) : '';

  return `(function(){
    var major=${JSON.stringify(major)}, full=${JSON.stringify(full)}, ram=${Number(ram)}, cpu=${Number(cpu)}, dnt=${dnt ? JSON.stringify(dnt) : 'null'};
    var meta=${JSON.stringify(uaMeta)}, navPlatform=${JSON.stringify(navPlatform)};
    var spoofFp=${Boolean(spoofChromeFp)}, hasCdpUa=${Boolean(hasCdpUaOverride)}, isIosSafari=${Boolean(isIosSafari)}, isMobile=${Boolean(isMobile)}, seedKey=${JSON.stringify(seedKey)};
    var glVendor=${JSON.stringify(glVendor)}, glRenderer=${JSON.stringify(glRenderer)};

    var nativeNames = new WeakMap();
    var origToString = Function.prototype.toString;
    var maskNative = function(fn, label) {
      if (typeof fn === 'function') nativeNames.set(fn, 'function ' + (label || '') + '() { [native code] }');
      return fn;
    };
    try {
      var patchedToString = function toString() {
        if (typeof this === 'function' && nativeNames.has(this)) return nativeNames.get(this);
        return origToString.call(this);
      };
      nativeNames.set(patchedToString, 'function toString() { [native code] }');
      Object.defineProperty(Function.prototype, 'toString', { value: patchedToString, writable: true, configurable: true });
    } catch(e) {}

    var patchProtoGetter = function(proto, prop, val) {
      try {
        var getter = maskNative(function(){ return val; }, 'get ' + prop);
        try { Object.defineProperty(getter, 'name', { value: 'get ' + prop, configurable: true }); } catch(e) {}
        Object.defineProperty(proto, prop, { get: getter, enumerable: true, configurable: true });
      } catch(e) {}
    };

    if (!hasCdpUa) {
      try {
        var uad = {
          brands: meta.brands,
          mobile: meta.mobile,
          platform: meta.platform,
          model: meta.model,
          getHighEntropyValues: maskNative(function(hints) {
            return Promise.resolve({
              architecture: meta.architecture, bitness: meta.bitness, model: meta.model,
              platform: meta.platform, platformVersion: meta.platformVersion,
              uaFullVersion: full,
              brands: meta.brands,
              mobile: meta.mobile,
              fullVersionList: meta.fullVersionList,
              wow64: meta.wow64
            });
          }, 'getHighEntropyValues'),
          toJSON: maskNative(function() { return { brands: this.brands, mobile: this.mobile, platform: this.platform }; }, 'toJSON')
        };
        patchProtoGetter(Navigator.prototype, 'userAgentData', uad);
      } catch(e) {}
    }

    // Ensure navigator.platform, hardwareConcurrency, deviceMemory, vendor, and iOS Safari invariants stay consistent across CDP sessions
    patchProtoGetter(Navigator.prototype, 'platform', navPlatform);
    patchProtoGetter(Navigator.prototype, 'hardwareConcurrency', cpu);
    if (isIosSafari) {
      patchProtoGetter(Navigator.prototype, 'vendor', 'Apple Computer, Inc.');
      try { if (!delete Navigator.prototype.deviceMemory) patchProtoGetter(Navigator.prototype, 'deviceMemory', undefined); } catch(e) { patchProtoGetter(Navigator.prototype, 'deviceMemory', undefined); }
      try { if (!delete Navigator.prototype.userAgentData) patchProtoGetter(Navigator.prototype, 'userAgentData', undefined); } catch(e) { patchProtoGetter(Navigator.prototype, 'userAgentData', undefined); }
      try { if (!delete Navigator.prototype.connection) patchProtoGetter(Navigator.prototype, 'connection', undefined); } catch(e) {}
      try {
        var nonIosNavKeys = ['bluetooth', 'usb', 'hid', 'serial', 'presentation'];
        for (var nik = 0; nik < nonIosNavKeys.length; nik++) {
          try { delete Navigator.prototype[nonIosNavKeys[nik]]; } catch(e3) {}
        }
      } catch(e) {}
      try {
        var emptyPlugins = Object.create(PluginArray.prototype);
        Object.defineProperties(emptyPlugins, {
          length: { get: maskNative(function(){ return 0; }, 'get length'), enumerable: true, configurable: true },
          item: { value: maskNative(function(){ return null; }, 'item'), configurable: true },
          namedItem: { value: maskNative(function(){ return null; }, 'namedItem'), configurable: true },
          refresh: { value: maskNative(function(){}, 'refresh'), configurable: true }
        });
        emptyPlugins[Symbol.iterator] = function() { return { next: function() { return { done: true, value: undefined }; } }; };
        patchProtoGetter(Navigator.prototype, 'plugins', emptyPlugins);
        var emptyMimes = Object.create(MimeTypeArray.prototype);
        Object.defineProperties(emptyMimes, {
          length: { get: maskNative(function(){ return 0; }, 'get length'), enumerable: true, configurable: true },
          item: { value: maskNative(function(){ return null; }, 'item'), configurable: true },
          namedItem: { value: maskNative(function(){ return null; }, 'namedItem'), configurable: true }
        });
        emptyMimes[Symbol.iterator] = function() { return { next: function() { return { done: true, value: undefined }; } }; };
        patchProtoGetter(Navigator.prototype, 'mimeTypes', emptyMimes);
      } catch(e) {}
      try {
        if (!delete window.chrome) {
          Object.defineProperty(window, 'chrome', {
            get: maskNative(function(){ return undefined; }, 'get chrome'),
            configurable: true
          });
        }
      } catch(e) { try { window.chrome = undefined; } catch(e2) {} }
    } else {
      var quantRam = ram <= 2 ? 2 : (ram >= 6 ? 8 : 4);
      patchProtoGetter(Navigator.prototype, 'deviceMemory', quantRam);
      if (isMobile) {
        try {
          var nonMobileNavKeys = ['hid', 'serial'];
          for (var nmk = 0; nmk < nonMobileNavKeys.length; nmk++) {
            try { delete Navigator.prototype[nonMobileNavKeys[nmk]]; } catch(e4) {}
          }
        } catch(e) {}
        try {
          var emptyAndroidPlugins = Object.create(PluginArray.prototype);
          Object.defineProperties(emptyAndroidPlugins, {
            length: { get: maskNative(function(){ return 0; }, 'get length'), enumerable: true, configurable: true },
            item: { value: maskNative(function(){ return null; }, 'item'), configurable: true },
            namedItem: { value: maskNative(function(){ return null; }, 'namedItem'), configurable: true },
            refresh: { value: maskNative(function(){}, 'refresh'), configurable: true }
          });
          emptyAndroidPlugins[Symbol.iterator] = function() { return { next: function() { return { done: true, value: undefined }; } }; };
          patchProtoGetter(Navigator.prototype, 'plugins', emptyAndroidPlugins);
          var emptyAndroidMimes = Object.create(MimeTypeArray.prototype);
          Object.defineProperties(emptyAndroidMimes, {
            length: { get: maskNative(function(){ return 0; }, 'get length'), enumerable: true, configurable: true },
            item: { value: maskNative(function(){ return null; }, 'item'), configurable: true },
            namedItem: { value: maskNative(function(){ return null; }, 'namedItem'), configurable: true }
          });
          emptyAndroidMimes[Symbol.iterator] = function() { return { next: function() { return { done: true, value: undefined }; } }; };
          patchProtoGetter(Navigator.prototype, 'mimeTypes', emptyAndroidMimes);
        } catch(e) {}
      }
      if (isMobile) {
        try {
          if (!window.chrome) window.chrome = {};
          if (window.chrome.runtime) { try { delete window.chrome.runtime; } catch(e3) {} }
        } catch(e) {}
      } else {
        try { if (!window.chrome) window.chrome = { runtime: {} }; else if (!window.chrome.runtime) window.chrome.runtime = {}; } catch(e) {}
      }
    }

    // Leave native Blink C++ webdriver getter untouched when already false; only mask if true
    if (navigator.webdriver === true) {
      patchProtoGetter(Navigator.prototype, 'webdriver', false);
    }
    if (!hasCdpUa && dnt) {
      patchProtoGetter(Navigator.prototype, 'doNotTrack', dnt);
    }
    if (spoofFp) {
      var hash = 2166136261;
      for (var i = 0; i < seedKey.length; i++) {
        hash ^= seedKey.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      hash = hash >>> 0;
      var nR = ((hash & 3) % 3) - 1;
      var nG = (((hash >>> 2) & 3) % 3) - 1;
      var nB = (((hash >>> 4) & 3) % 3) - 1;
      var audioBias = ((hash % 97) + 1) * 1e-7;
      var noisedCanvases = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
      var patchedAudioBufs = typeof WeakSet !== 'undefined' ? new WeakSet() : null;

      // 1. WebGL Vendor/Renderer per profile
      if (glVendor || glRenderer) {
        var patchWebGL = function(Proto) {
          if (!Proto || !Proto.prototype || !Proto.prototype.getParameter) return;
          var origGetParam = Proto.prototype.getParameter;
          Proto.prototype.getParameter = maskNative(function(param) {
            if (param === 37445 && glVendor) return glVendor;
            if (param === 37446 && glRenderer) return glRenderer;
            return origGetParam.apply(this, arguments);
          }, 'getParameter');
        };
        try { patchWebGL(window.WebGLRenderingContext); } catch(e) {}
        try { patchWebGL(window.WebGL2RenderingContext); } catch(e) {}
      }

      // 2. Deterministic subtle Canvas 2D noise (zero extra DOM properties)
      try {
        var origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
        var origToDataURL = HTMLCanvasElement.prototype.toDataURL;
        var origToBlob = HTMLCanvasElement.prototype.toBlob;
        var applyNoiseToCanvas = function(canvas) {
          if (!canvas || !canvas.width || !canvas.height) return;
          if (canvas.width > 1024 || canvas.height > 1024) return;
          var ctx = canvas.getContext && canvas.getContext('2d');
          if (!ctx) return;
          var w = Math.min(canvas.width, 16);
          var h = Math.min(canvas.height, 16);
          var img = origGetImageData.call(ctx, 0, 0, w, h);
          var d = img.data;
          if (d && d.length >= 4) {
            var px = (hash % (w * h)) * 4;
            if (px + 2 < d.length) {
              d[px] = Math.min(255, Math.max(0, d[px] + (nR || 1)));
              d[px + 1] = Math.min(255, Math.max(0, d[px + 1] + (nG || -1)));
              d[px + 2] = Math.min(255, Math.max(0, d[px + 2] + (nB || 1)));
              ctx.putImageData(img, 0, 0);
            }
          }
        };
        HTMLCanvasElement.prototype.toDataURL = maskNative(function() {
          try {
            if (this.width && this.height && this.width <= 512 && this.height <= 512 && noisedCanvases && !noisedCanvases.has(this)) {
              noisedCanvases.add(this);
              applyNoiseToCanvas(this);
            }
          } catch(e) {}
          return origToDataURL.apply(this, arguments);
        }, 'toDataURL');
        HTMLCanvasElement.prototype.toBlob = maskNative(function() {
          try {
            if (this.width && this.height && this.width <= 512 && this.height <= 512 && noisedCanvases && !noisedCanvases.has(this)) {
              noisedCanvases.add(this);
              applyNoiseToCanvas(this);
            }
          } catch(e) {}
          return origToBlob.apply(this, arguments);
        }, 'toBlob');
      } catch(e) {}

      // 3. Deterministic subtle AudioContext noise (zero extra properties)
      try {
        var origGetChannelData = AudioBuffer.prototype.getChannelData;
        AudioBuffer.prototype.getChannelData = maskNative(function() {
          var ch = origGetChannelData.apply(this, arguments);
          if (ch && ch.length > 0 && patchedAudioBufs && !patchedAudioBufs.has(ch)) {
            patchedAudioBufs.add(ch);
            var step = Math.max(1, Math.floor(ch.length / 8));
            for (var k = 0; k < ch.length; k += step) {
              ch[k] += audioBias * ((k & 1) ? -1 : 1);
            }
          }
          return ch;
        }, 'getChannelData');
      } catch(e) {}
    }
  })();`;
}

async function launchProfileObject(profile, overrides = {}, { signal } = {}) {
  signal?.throwIfAborted();
  const p = { ...profile, ...overrides };
  const hasProxy = !!(p.proxy && (p.proxy.host || p.proxy.server));
  const geo = (p.nativeGuestMode && !hasProxy) ? {} : await resolveGeo(p);
  signal?.throwIfAborted();
  const resolved = (p.nativeGuestMode && !hasProxy) ? { ...p } : resolveAuto(p, geo);
  if (!resolved.userAgent) {
    resolved.userAgent = defaultUserAgent(resolved);
  }
  if ((resolved.webrtc === 'proxy' || resolved.webrtc === 'proxy-udp') && resolved.webrtcIp === 'auto') {
    resolved.webrtcIp = geo.ip || undefined;
  }
  const dataName = resolved.name || String(resolved.id || Date.now());
  if (typeof dataName !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(dataName) || dataName.endsWith('.')) throw new Error('Invalid profile data directory name');
  const userDataDir = path.join(storageRoot, 'data', dataName);
  fs.mkdirSync(userDataDir, { recursive: true });

  let proxyBridge = null;
  if (resolved.proxy && (resolved.proxy.host || resolved.proxy.server)) {
    const { createProxyBridge } = require('./proxy-bridge');
    proxyBridge = await createProxyBridge(resolved.proxy);
    if (proxyBridge) {
      resolved._localProxy = `http://127.0.0.1:${proxyBridge.port}`;
    }
    signal?.throwIfAborted();
  }

  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  const autoPort = overrides.startMaximized === true || overrides.ephemeralDebugPort === true;
  const oldEndpoint = autoPort && fs.existsSync(portFile) ? fs.readFileSync(portFile, 'utf8') : '';
  const launched = launchKernel(resolved, userDataDir, {ephemeralDebugPort:autoPort});
  const { proc } = launched;
  proc.once('exit', () => { try { proxyBridge?.close(); } catch {} });
  let cdpPort = launched.cdpPort;
  let browser;
  const abort = () => { try { proc.kill(); } catch {} try { proxyBridge?.close(); } catch {} };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    if (autoPort) {
      const deadline = Date.now() + 40000;
      let spawnError;
      const failed = error => { spawnError = error; };
      proc.once('error', failed);
      try {
        while (!cdpPort && Date.now() < deadline) {
          signal?.throwIfAborted();
          if (spawnError) throw spawnError;
          if (proc.exitCode !== null || proc.signalCode) throw new Error('Upload browser exited during launch');
          let endpoint;
          try { endpoint = fs.readFileSync(portFile, 'utf8'); } catch (error) { if (!['ENOENT','EBUSY','EACCES'].includes(error.code)) throw error; }
          if (endpoint && endpoint !== oldEndpoint && /^\d+\r?\n\/devtools\/browser\/[\w-]+$/.test(endpoint.trim())) cdpPort = Number(endpoint.split('\n')[0]);
          if (!cdpPort) await new Promise(resolve => setTimeout(resolve, 100));
        }
      } finally { proc.removeListener('error', failed); }
      if (!cdpPort) throw new Error('Upload browser did not provide its CDP endpoint');
    }
    await waitForCdp(cdpPort, 40000, { signal, proc });
    const connection = await connectOverCDP(cdpPort);
    browser = connection.browser;
    signal?.throwIfAborted();
    const { uaMeta, navPlatform, isIosSafari } = buildUaMetadata(resolved);
    const primaryLocale = resolved.locale && resolved.locale !== 'auto' ? resolved.locale : 'en-US';
    const acceptLang = primaryLocale.startsWith('en') ? `${primaryLocale},en` : `${primaryLocale},${primaryLocale.split('-')[0]},en`;
    let deviceMetrics = resolved.mobileDeviceMetrics || null;
    if (!deviceMetrics && resolved.isMobile && resolved.browserPlatform === 'iPhone') {
      const [rw, rh] = String(resolved.screenResolution || '1320_2868').split('_').map(Number);
      const dpr = Number(resolved.dpr || 3);
      if (rw > 0 && rh > 0) {
        deviceMetrics = {
          width: Math.round(rw / dpr),
          height: Math.round(rh / dpr),
          deviceScaleFactor: dpr,
          mobile: true
        };
      }
    }
    const isNativeGuest = !!resolved.nativeGuestMode && !launched.isSunBrowser;
    const emulationPayload = {
      ...(isNativeGuest && !hasProxy ? {} : {
        timezoneId: resolved.timezoneId,
        geolocation: resolved.geolocation,
        locale: resolved.locale
      }),
      ...(deviceMetrics ? { deviceMetrics, touch: true } : {}),
      ...(launched.isSunBrowser || resolved.skipCdpUaOverride ? {} : {
        userAgent: resolved.userAgent,
        acceptLanguage: acceptLang,
        platform: navPlatform,
        ...(isIosSafari ? {} : { userAgentMetadata: uaMeta })
      })
    };
    if (typeof connection.context.setEmulation === 'function') {
      await connection.context.setEmulation(emulationPayload).catch(() => {});
    }
    if (connection.page && typeof connection.page.applyEmulation === 'function') {
      await connection.page.applyEmulation(emulationPayload).catch(() => {});
    }
    if (connection.page && typeof connection.page.forceActive === 'function') {
      await connection.page.forceActive().catch(() => {});
    }
    if (!isNativeGuest) {
      const uaPatchScript = kernelUaDataPatch(resolved, {
        spoofChromeFp: !launched.isSunBrowser,
        hasCdpUaOverride: !launched.isSunBrowser
      });
      await connection.context.addInitScript(uaPatchScript);
      if (connection.page && typeof connection.page.addInitScript === 'function') {
        await connection.page.addInitScript(uaPatchScript).catch(() => {});
      }
    }
    signal?.throwIfAborted();

    if (resolved.importCookie && connection.page) {
      try {
        const { cookiesFromLine } = require('./cookies');
        const lines = Array.isArray(resolved.importCookie) ? resolved.importCookie : [resolved.importCookie];
        const all = [];
        for (const line of lines) {
          if (typeof line === 'string') all.push(...cookiesFromLine(line));
        }
        if (all.length) {
          await connection.page.session.send('Network.enable').catch(() => {});
          for (const c of all) {
            let val = String(c.value);
            if (val.includes(';')) val = val.replace(/;/g, '%3B');
            try {
              await connection.page.session.send('Network.setCookie', {
                name: c.name,
                value: val,
                domain: c.domain || '.facebook.com',
                path: c.path || '/',
                secure: true
              });
            } catch (e) {}
          }
        }
      } catch (err) {
        console.warn('Cookie injection error:', err.message);
      }
    }
    if (connection.page) {
      const targetUrl = resolved.openUrl || 'https://www.facebook.com/';
      await connection.page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
      
      // Smart Fallback Auto-Login:
      // If cookies expired and credentials exist, automatically log in with UID/Phone, Password, and 2FA
      if (resolved.password && targetUrl.includes('facebook.com')) {
        try {
          const { ensureFacebookLogin } = require('./auto-login');
          await ensureFacebookLogin(connection.page, resolved, {
            onLog: (msg) => console.log(`[${resolved.name}]`, msg)
          });
        } catch (e) {
          console.warn(`[auto-login:${resolved.name}]`, e.message);
        }
      }
    }
    return { ...connection, proc, cdpPort, profile: resolved, geo, userDataDir, proxyBridge };
  } catch (err) {
    abort();
    try { proxyBridge?.close(); } catch {}
    browser?.session?.close();
    throw err;
  } finally { signal?.removeEventListener('abort', abort); }
}

async function launchProfile(name, overrides = {}, options = {}) {
  return launchProfileObject(loadProfile(name), overrides, options);
}

module.exports = { launchProfile, launchProfileObject, loadProfile, listProfiles, defaultUserAgent };
