const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const { parseProxy } = require('./geo');

function normalizeProxyConfig(proxy) {
  const u = parseProxy(proxy);
  if (!u) return null;
  const scheme = u.protocol.replace(':', '').toLowerCase();
  const defaultPort = scheme === 'https' ? 443 : (scheme === 'socks5' ? 1080 : 80);
  return {
    scheme,
    host: u.hostname,
    port: Number(u.port || defaultPort),
    username: u.username ? decodeURIComponent(u.username) : '',
    password: u.password ? decodeURIComponent(u.password) : ''
  };
}

function connectSocks5Tunnel(cfg, targetHost, targetPort, clientSocket, head, trackSocket) {
  const upstream = net.connect({ host: cfg.host, port: cfg.port });
  trackSocket(upstream);

  let stage = 'greeting';
  let buffer = Buffer.alloc(0);
  let settled = false;

  const fail = (statusLine = 'HTTP/1.1 502 Bad Gateway') => {
    if (settled) return;
    settled = true;
    try {
      if (!clientSocket.destroyed) clientSocket.end(`${statusLine}\r\n\r\n`);
    } catch {}
    try { upstream.destroy(); } catch {}
    try { clientSocket.destroy(); } catch {}
  };

  upstream.setTimeout(25000, () => fail('HTTP/1.1 504 Gateway Timeout'));
  clientSocket.on('error', () => { try { upstream.destroy(); } catch {} });
  upstream.on('error', () => fail('HTTP/1.1 502 Bad Gateway'));
  clientSocket.on('close', () => { try { upstream.destroy(); } catch {} });
  upstream.on('close', () => { if (settled && !clientSocket.destroyed) try { clientSocket.destroy(); } catch {} });

  const hasAuth = !!(cfg.username || cfg.password);
  upstream.on('connect', () => {
    const methods = hasAuth ? [0x00, 0x02] : [0x00];
    upstream.write(Buffer.from([0x05, methods.length, ...methods]));
  });

  const sendConnectReq = () => {
    stage = 'connect';
    const hostBuf = Buffer.from(targetHost, 'utf8');
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);
    upstream.write(Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]),
      hostBuf,
      portBuf
    ]));
  };

  const onData = (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);

    if (stage === 'greeting') {
      if (buffer.length < 2) return;
      const ver = buffer[0];
      const method = buffer[1];
      buffer = buffer.slice(2);
      if (ver !== 0x05 || method === 0xff) return fail('HTTP/1.1 502 Bad Gateway');
      if (method === 0x02) {
        stage = 'auth';
        const uBuf = Buffer.from(cfg.username || '', 'utf8');
        const pBuf = Buffer.from(cfg.password || '', 'utf8');
        upstream.write(Buffer.concat([
          Buffer.from([0x01, uBuf.length]),
          uBuf,
          Buffer.from([pBuf.length]),
          pBuf
        ]));
      } else {
        sendConnectReq();
      }
    }

    if (stage === 'auth') {
      if (buffer.length < 2) return;
      const status = buffer[1];
      buffer = buffer.slice(2);
      if (status !== 0x00) return fail('HTTP/1.1 407 Proxy Authentication Failed');
      sendConnectReq();
    }

    if (stage === 'connect') {
      if (buffer.length < 4) return;
      const atyp = buffer[3];
      let needed = 4;
      if (atyp === 0x01) needed += 4 + 2;
      else if (atyp === 0x03) {
        if (buffer.length < 5) return;
        needed += 1 + buffer[4] + 2;
      } else if (atyp === 0x04) needed += 16 + 2;
      else return fail();

      if (buffer.length < needed) return;
      const rep = buffer[1];
      const rest = buffer.slice(needed);
      if (rep !== 0x00) return fail('HTTP/1.1 502 Bad Gateway');

      settled = true;
      upstream.setTimeout(0);
      upstream.setNoDelay(true);
      clientSocket.setNoDelay(true);
      upstream.removeListener('data', onData);

      if (clientSocket.destroyed) {
        upstream.destroy();
        return;
      }
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) upstream.write(head);
      if (rest.length) clientSocket.write(rest);
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
    }
  };

  upstream.on('data', onData);
}

function connectHttpTunnel(cfg, target, clientSocket, head, trackSocket, attempt = 1) {
  if (clientSocket.destroyed) return;
  const connectFn = cfg.scheme === 'https' ? tls.connect : net.connect;
  const connectOpts = cfg.scheme === 'https'
    ? { host: cfg.host, port: cfg.port, servername: cfg.host }
    : { host: cfg.host, port: cfg.port };

  const upstream = connectFn(connectOpts);
  trackSocket(upstream);

  let headerBuf = Buffer.alloc(0);
  let settled = false;

  const failOrRetry = (statusLine = 'HTTP/1.1 502 Bad Gateway', allowRetry = true) => {
    if (settled) return;
    settled = true;
    try { upstream.destroy(); } catch {}
    if (allowRetry && attempt < 2 && !clientSocket.destroyed) {
      setTimeout(() => connectHttpTunnel(cfg, target, clientSocket, head, trackSocket, attempt + 1), 150);
      return;
    }
    try {
      if (!clientSocket.destroyed) clientSocket.end(`${statusLine}\r\n\r\n`);
    } catch {}
    try { clientSocket.destroy(); } catch {}
  };

  upstream.setTimeout(8000, () => failOrRetry('HTTP/1.1 504 Gateway Timeout', true));
  clientSocket.on('error', () => { settled = true; try { upstream.destroy(); } catch {} });
  upstream.on('error', () => failOrRetry('HTTP/1.1 502 Bad Gateway', true));
  clientSocket.on('close', () => { settled = true; try { upstream.destroy(); } catch {} });
  upstream.on('close', () => {
    if (!settled) {
      failOrRetry('HTTP/1.1 502 Bad Gateway', true);
    } else if (!clientSocket.destroyed) {
      try { clientSocket.destroy(); } catch {}
    }
  });

  const onReady = () => {
    let reqStr = `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Connection: Keep-Alive\r\n`;
    if (cfg.username || cfg.password) {
      const token = Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64');
      reqStr += `Proxy-Authorization: Basic ${token}\r\n`;
    }
    reqStr += '\r\n';
    upstream.write(reqStr);
  };

  upstream.once(cfg.scheme === 'https' ? 'secureConnect' : 'connect', onReady);

  const onData = (chunk) => {
    headerBuf = Buffer.concat([headerBuf, chunk]);
    const idx = headerBuf.indexOf('\r\n\r\n');
    if (idx === -1) {
      if (headerBuf.length > 16384) failOrRetry('HTTP/1.1 502 Bad Gateway', false);
      return;
    }

    const headerText = headerBuf.slice(0, idx).toString('latin1');
    const statusLine = headerText.split('\r\n')[0] || '';
    const ok = /^HTTP\/\d\.\d\s+200\b/i.test(statusLine);
    if (!ok) {
      const isAuthErr = /\b407\b/.test(statusLine);
      return failOrRetry(statusLine || 'HTTP/1.1 502 Bad Gateway', !isAuthErr);
    }

    settled = true;
    upstream.setTimeout(0);
    upstream.setNoDelay(true);
    clientSocket.setNoDelay(true);
    upstream.removeListener('data', onData);

    if (clientSocket.destroyed) {
      upstream.destroy();
      return;
    }

    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) upstream.write(head);
    const rest = headerBuf.slice(idx + 4);
    if (rest.length) clientSocket.write(rest);

    clientSocket.pipe(upstream);
    upstream.pipe(clientSocket);
  };

  upstream.on('data', onData);
}

/**
 * Creates a lightweight unauthenticated local HTTP proxy server on 127.0.0.1
 * that handles upstream proxy authentication (HTTP / HTTPS / SOCKS5) seamlessly
 * so Chromium never throws ERR_NO_SUPPORTED_PROXIES or prompts for credentials.
 */
function createProxyBridge(proxyConfig) {
  const cfg = normalizeProxyConfig(proxyConfig);
  if (!cfg) return Promise.resolve(null);

  const sockets = new Set();
  const trackSocket = (sock) => {
    sockets.add(sock);
    sock.once('close', () => sockets.delete(sock));
  };

  const server = http.createServer((req, res) => {
    const reqHeaders = { ...req.headers };
    delete reqHeaders['proxy-connection'];
    if (cfg.username || cfg.password) {
      const token = Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64');
      reqHeaders['proxy-authorization'] = `Basic ${token}`;
    }

    const mod = cfg.scheme === 'https' ? https : http;
    const proxyReq = mod.request({
      host: cfg.host,
      port: cfg.port,
      method: req.method,
      path: req.url,
      headers: reqHeaders,
      timeout: 10000
    }, (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    });

    proxyReq.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end('Bad Gateway');
    });

    req.on('error', () => proxyReq.destroy());
    req.pipe(proxyReq);
  });

  server.on('connect', (req, clientSocket, head) => {
    trackSocket(clientSocket);
    const target = req.url || '';
    const colon = target.lastIndexOf(':');
    const targetHost = colon === -1 ? target : target.slice(0, colon);
    const targetPort = colon === -1 ? 443 : (Number(target.slice(colon + 1)) || 443);

    if (cfg.scheme === 'socks5') {
      connectSocks5Tunnel(cfg, targetHost, targetPort, clientSocket, head, trackSocket);
    } else {
      connectHttpTunnel(cfg, target, clientSocket, head, trackSocket);
    }
  });

  server.on('error', (err) => {
    console.warn('[proxy-bridge]', err.message);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const { port } = server.address();
      let closed = false;
      resolve({
        port,
        close: () => {
          if (closed) return;
          closed = true;
          for (const sock of sockets) {
            try { sock.destroy(); } catch {}
          }
          sockets.clear();
          try { server.close(); } catch {}
        }
      });
    });
  });
}

module.exports = { createProxyBridge, normalizeProxyConfig };
