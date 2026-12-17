/* Orange Dog private proxy. Needs Node.js 18 or newer, nothing to install.
     Start:  node od-proxy.js        Stop: Ctrl+C
   https://www.example.com/page is shown at http://www.example.com.localhost:8787/page
   - Only this computer can reach it (it listens on 127.0.0.1).
   - Every website keeps its own address, so websites cannot read each other's data or Orange Dog's.
   - Only Orange Dog may show or call it, and it refuses to open devices on your home network.
   Options: PORT=8787  SITES=https://orangedog.pages.dev,https://my-other-site.com */
'use strict';
const http = require('http'), https = require('https'), tls = require('tls'), dns = require('dns'), net = require('net'), zlib = require('zlib');
const PORT = Number(process.env.PORT) || 8787;
const SITES = (process.env.SITES || 'https://orangedog.pages.dev').split(',').map((s) => s.trim()).filter(Boolean);
const SUF = '.localhost:' + PORT;
const NAME = /^(?=.{4,200}$)([a-z0-9_]([a-z0-9_-]*[a-z0-9_])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/i;

/* ---------- safety ---------- */
const priv = new net.BlockList();
[['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]].forEach(([a, n]) => priv.addSubnet(a, n, 'ipv4'));
const isPrivate = (a) => net.isIPv4(a) ? priv.check(a, 'ipv4') : !/^[23]/.test(a);   /* IPv6: only public addresses (2000::/3) */
function lookup(host, opt, cb) {
  dns.lookup(host, { family: opt.family || 0, hints: opt.hints, all: true }, (err, list) => {
    if (err) return cb(err);
    const ok = list.filter((x) => !isPrivate(x.address));
    if (!ok.length) return cb(new Error('That address is on a private network, so it is not opened.'));
    if (opt.all) cb(null, ok); else cb(null, ok[0].address, ok[0].family);
  });
}
const mine = (o) => { try { const u = new URL(o); return u.protocol === 'http:' && (u.host === 'localhost:' + PORT || u.host.endsWith(SUF)); } catch (e) { return false; } };
const allowed = (o) => SITES.includes(o) || mine(o);
function permitted(req) {
  if (req.headers.origin && req.headers.origin !== 'null') return allowed(req.headers.origin);
  const site = req.headers['sec-fetch-site'], dest = req.headers['sec-fetch-dest'];
  if (!site || site === 'same-origin' || site === 'none') return true;
  if (req.headers.origin !== 'null' && req.method === 'GET' && (dest === 'iframe' || dest === 'document')) return true;   /* who may show it is limited by frame-ancestors */
  try { return allowed(new URL(req.headers.referer).origin); } catch (e) { return false; }
}
const hostOf = (req) => { const h = String(req.headers.host || '').toLowerCase(); if (!h.endsWith(SUF)) return null; const n = h.slice(0, -SUF.length); return NAME.test(n) && !/(^|\.)(localhost|local|internal)$/.test(n) ? n : null; };

/* ---------- addresses ---------- */
const toProxy = (url) => { try { const u = new URL(url); if (/^https?:$/.test(u.protocol) && !u.port && NAME.test(u.hostname)) return 'http://' + u.hostname + SUF + u.pathname + u.search + u.hash; } catch (e) {} return url; };
const toReal = (url) => { try { const u = new URL(url); if (mine(u.origin)) return 'https://' + u.host.slice(0, -SUF.length) + u.pathname + u.search; } catch (e) {} return ''; };
/* changes full web addresses inside a page or stylesheet; names such as http://www.w3.org/2000/svg must stay as they are */
function rewriteText(t) {
  return t.replace(/(https?:|(?<=["'(=]\s?))(\\?\/\\?\/)([a-z0-9_-]+(?:\.[a-z0-9_-]+)+)(?![\w.:@-]*[:@]\d*)/gi, (m, p, sl, h) =>
    (!NAME.test(h) || /(^|\.)w3\.org$/i.test(h) || /\.localhost$/i.test(h)) ? m : (p ? 'http:' : '') + sl + h + SUF);
}

/* runs first inside every page: sends addresses made by the page's own scripts through the proxy too */
function pageScript(SUF) {
  const bare = /(^|\.)localhost$/;
  const map = (v) => {
    try {
      const u = new URL(v, document.baseURI), ws = /^wss?:$/.test(u.protocol);
      if ((ws || /^https?:$/.test(u.protocol)) && !u.port && !bare.test(u.hostname) && u.hostname.indexOf('.') > 0 && !/^[\d.]+$/.test(u.hostname)) return (ws ? 'ws://' : 'http://') + u.hostname + SUF + u.pathname + u.search + u.hash;
    } catch (e) {}
    return v;
  };
  const F = window.fetch; window.fetch = function (i, o) { try { i = i instanceof Request ? (map(i.url) === i.url ? i : new Request(map(i.url), i)) : map(String(i)); } catch (e) {} return F.call(this, i, o); };
  const O = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function (m, u) { const a = [].slice.call(arguments); a[1] = map(String(u)); return O.apply(this, a); };
  const B = navigator.sendBeacon; if (B) navigator.sendBeacon = function (u, d) { return B.call(navigator, map(String(u)), d); };
  ['WebSocket', 'EventSource', 'Worker'].forEach((n) => { const C = window[n]; if (C) window[n] = new Proxy(C, { construct: (t, a) => { a[0] = map(String(a[0])); return Reflect.construct(t, a); } }); });
  const W = window.open; window.open = function (u) { const a = [].slice.call(arguments); if (u) a[0] = map(String(u)); return W.apply(window, a); };
  [['HTMLImageElement', 'src'], ['HTMLScriptElement', 'src'], ['HTMLIFrameElement', 'src'], ['HTMLMediaElement', 'src'], ['HTMLSourceElement', 'src'], ['HTMLLinkElement', 'href'], ['HTMLAnchorElement', 'href'], ['HTMLFormElement', 'action']].forEach((x) => {
    const P = window[x[0]] && window[x[0]].prototype, d = P && Object.getOwnPropertyDescriptor(P, x[1]);
    if (d && d.set) Object.defineProperty(P, x[1], { configurable: true, enumerable: true, get: d.get, set: function (v) { d.set.call(this, typeof v === 'string' ? map(v) : v); } });
  });
  const A = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (n, v) { const k = String(n).toLowerCase(); if (k === 'integrity') return; return A.call(this, n, (k === 'src' || k === 'href' || k === 'action') && typeof v === 'string' && v.charAt(0) !== '#' ? map(v) : v); };
  const ck = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
  if (ck) Object.defineProperty(document, 'cookie', { configurable: true, get: () => ck.get.call(document), set: (v) => ck.set.call(document, String(v).replace(/;\s*(samesite|secure|partitioned)[^;]*/gi, '').replace(/(;\s*domain=)\.?([^;\s]+)/i, (m, a, h) => bare.test(h) ? m : a + h + '.localhost') + '; SameSite=None; Secure; Partitioned') });
  document.addEventListener('click', (e) => { const a = e.target && e.target.closest && e.target.closest('a[href]'); if (!a) return; const m = map(a.href); if (m !== a.href) a.href = m; if (/^_(top|parent)$/i.test(a.target)) a.target = '_self'; }, true);
  if (window.navigation) navigation.addEventListener('navigate', (e) => { const u = e.destination.url, m = map(u); if (m !== u && e.cancelable) { e.preventDefault(); setTimeout(() => location.assign(m), 0); } });
  /* tell the Orange Dog address bar where we are */
  let last = ''; const tell = () => { if (parent === window || parent !== top || location.href === last) return; last = location.href; parent.postMessage({ odProxy: 1, url: 'https://' + location.host.slice(0, -SUF.length) + location.pathname + location.search + location.hash }, '*'); };
  tell(); setInterval(tell, 700);
}
const INJECT = '<script>(' + pageScript.toString() + ')(' + JSON.stringify(SUF) + ');document.currentScript.remove()</script>';

function html(t) {
  t = rewriteText(t.replace(/<meta[^>]+http-equiv\s*=\s*["']?content-security-policy[^>]*>/gi, '').replace(/<meta[^>]+name\s*=\s*["']?referrer[^>]*>/gi, '').replace(/(<(?:script|link)\b[^>]*?)\sintegrity\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '$1'));
  if (/<head[^>]*>/i.test(t)) return t.replace(/<head[^>]*>/i, (m) => m + INJECT);
  const d = /^\s*<!doctype[^>]*>/i.exec(t); return d ? d[0] + INJECT + t.slice(d[0].length) : INJECT + t;
}

/* ---------- requests ---------- */
function outHeaders(req, host) {
  const h = {};
  Object.keys(req.headers).forEach((k) => { if (!/^(host|connection|proxy-.*|keep-alive|te|upgrade|accept-encoding|sec-fetch-.*|origin|referer)$/.test(k)) h[k] = req.headers[k]; });
  h.host = host; h['accept-encoding'] = 'gzip, deflate, br';
  const ref = toReal(req.headers.referer || ''); if (ref) h.referer = ref;
  if (req.headers.origin) h.origin = mine(req.headers.origin) ? 'https://' + new URL(req.headers.origin).host.slice(0, -SUF.length) : 'https://' + host;
  return h;
}
const FRAME = "frame-ancestors 'self' http://*" + SUF + ' ' + SITES.join(' ');
function say(res, code, text) {
  if (res.headersSent) return res.destroy();
  const safe = String(text).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': FRAME });
  res.end('<!doctype html><title>Orange Dog proxy</title><body style="font:18px system-ui;text-align:center;padding:15vh 20px"><h2>Orange Dog proxy</h2><p>' + safe + '</p>');
}
const server = http.createServer((req, res) => {
  const self = String(req.headers.host || '') === 'localhost:' + PORT;
  if (self) {
    const o = req.headers.origin; if (o && allowed(o)) { res.setHeader('access-control-allow-origin', o); res.setHeader('vary', 'origin'); res.setHeader('access-control-allow-private-network', 'true'); }
    if (req.url === '/ping') { res.writeHead(req.method === 'OPTIONS' ? 204 : 200, { 'content-type': 'text/plain' }); return res.end(req.method === 'OPTIONS' ? undefined : 'od-proxy'); }
    return say(res, 200, 'The proxy is running. Open Orange Dog, press SEARCH and turn Proxy on.');
  }
  const host = hostOf(req);
  if (!host) return say(res, 400, 'That is not a website address.');
  if (!permitted(req)) return say(res, 403, 'Only Orange Dog can use this proxy.');
  if (req.headers['service-worker']) return say(res, 404, 'Not available.');
  const up = https.request({ host, port: 443, servername: host, method: req.method, path: req.url, headers: outHeaders(req, host), lookup, timeout: 30000 }, (r) => {
    const h = {};
    Object.keys(r.headers).forEach((k) => { if (!/^(connection|keep-alive|transfer-encoding|x-frame-options|content-security-policy.*|strict-transport-security|cross-origin-.*|referrer-policy|alt-svc|report-to|nel|reporting-endpoints|link|permissions-policy|clear-site-data)$/.test(k)) h[k] = r.headers[k]; });
    h['content-security-policy'] = FRAME; h['referrer-policy'] = 'strict-origin-when-cross-origin';
    if (h.location) { try { h.location = toProxy(new URL(h.location, 'https://' + host + req.url).href); } catch (e) {} }
    if (h['set-cookie']) h['set-cookie'] = h['set-cookie'].map((c) => c.replace(/;\s*(samesite|secure|partitioned)[^;]*/gi, '').replace(/(;\s*domain=)\.?([^;\s]+)/i, '$1$2.localhost') + '; SameSite=None; Secure; Partitioned');
    if (h['access-control-allow-origin'] && req.headers.origin) h['access-control-allow-origin'] = h['access-control-allow-origin'] === '*' && !h['access-control-allow-credentials'] ? '*' : req.headers.origin;
    const type = String(h['content-type'] || ''), isHtml = /text\/html|application\/xhtml/i.test(type), isCss = /text\/css/i.test(type);
    r.on('error', () => res.destroy());
    if ((!isHtml && !isCss) || req.method === 'HEAD' || r.statusCode === 204 || r.statusCode === 304 || r.statusCode === 206) { res.writeHead(r.statusCode, h); return r.pipe(res); }
    const enc = String(h['content-encoding'] || '').toLowerCase();
    const un = enc === 'br' ? zlib.createBrotliDecompress() : enc === 'gzip' || enc === 'x-gzip' ? zlib.createGunzip() : enc === 'deflate' ? zlib.createInflate() : null;
    delete h['content-encoding']; delete h['content-length']; delete h.etag;
    const src = un ? r.pipe(un) : r, parts = []; let size = 0;
    src.on('data', (d) => { size += d.length; if (size > 4e7) { r.destroy(); say(res, 502, 'That page is too big.'); } else parts.push(d); });
    src.on('error', () => say(res, 502, 'The website sent a broken page.'));
    src.on('end', () => { if (res.headersSent) return; const t = Buffer.concat(parts).toString('latin1'); res.writeHead(r.statusCode, h); res.end(isHtml ? html(t) : rewriteText(t), 'latin1'); });   /* latin1 keeps every byte, so any language survives */
  });
  up.on('timeout', () => up.destroy(new Error('The website took too long.')));
  up.on('error', (e) => say(res, 502, 'Could not open ' + host + '. ' + (e.message || '')));
  res.on('close', () => up.destroy());
  req.pipe(up);
});
/* live connections (chats, live scores) */
server.on('upgrade', (req, sock, head) => {
  const host = hostOf(req); sock.on('error', () => {});
  if (!host || !req.headers.origin || !allowed(req.headers.origin)) return sock.destroy();
  const up = tls.connect({ host, port: 443, servername: host, lookup, ALPNProtocols: ['http/1.1'] }, () => {
    const h = outHeaders(req, host); delete h['accept-encoding']; h.connection = 'Upgrade'; h.upgrade = 'websocket';
    up.write(req.method + ' ' + req.url + ' HTTP/1.1\r\n' + Object.keys(h).map((k) => k + ': ' + h[k]).join('\r\n') + '\r\n\r\n'); if (head.length) up.write(head);
    up.pipe(sock); sock.pipe(up);
  });
  up.on('error', () => sock.destroy()); sock.on('close', () => up.destroy()); up.on('close', () => sock.destroy());
});
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? 'Port ' + PORT + ' is already in use. Is the proxy already running?' : e.message); process.exit(1); });
server.listen(PORT, '127.0.0.1', () => console.log('Orange Dog proxy is running. Keep this window open, then turn Proxy on in Orange Dog Search.\nTest page: http://localhost:' + PORT));
