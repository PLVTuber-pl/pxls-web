// PLVTuber: our own template image proxy.
//
// Players paste links to images on sites that do not send CORS headers (X, catbox, Discord
// attachments, ...). The canvas cannot read those in the browser, so it asks this proxy:
//   GET /template-proxy?url=<address>
// Pxls points the client here through cors.proxyBase / cors.proxyParam (docker-pxls.conf).
//
// Safety: only http(s) on the default ports, every resolved address must be public (checked
// at connect time, so DNS rebinding and redirects to internal hosts fail too), at most
// MAX_REDIRECTS redirects, MAX_BYTES per image, only PNG / JPEG / GIF / WebP by their first
// bytes (the upstream Content-Type is not trusted), no cookies or headers from the player are
// forwarded, per-IP and global limits, and a short in-memory cache so a faction sharing one
// link does not make the upstream site serve it hundreds of times.

const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 10000;
const MAX_CONCURRENT = 8;
const PER_IP_PER_MINUTE = 20;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 40;
const CACHE_MAX_BYTES = 80 * 1024 * 1024;
const USER_AGENT = 'Mozilla/5.0 (compatible; PixelkiTemplateFetcher/1.0; +https://pixelki.plvtuber.pl)';

class ProxyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---- addresses ---------------------------------------------------------------------------

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, part) => (acc * 256) + Number(part), 0);
}

const BLOCKED_V4 = [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local (cloud metadata)
  ['172.16.0.0', 12], // private (docker networks)
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4] // reserved, broadcast
].map(([base, bits]) => ({ base: ipv4ToInt(base), mask: bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0 }));

function isPublicV4(ip) {
  const value = ipv4ToInt(ip);
  return !BLOCKED_V4.some(({ base, mask }) => ((value & mask) >>> 0) === ((base & mask) >>> 0));
}

function expandV6(ip) {
  // returns the 8 groups as numbers, or null when it cannot be read
  let address = ip.toLowerCase().split('%')[0];
  const dotted = address.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    if (!net.isIPv4(dotted[2])) return null;
    const n = ipv4ToInt(dotted[2]);
    address = `${dotted[1]}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...rest].map(g => /^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN);
  if (groups.length !== 8 || groups.some(isNaN)) return null;
  return groups;
}

function isPublicV6(ip) {
  const g = expandV6(ip);
  if (!g) return false;
  if (g.every(x => x === 0)) return false; // ::
  if (g.slice(0, 7).every(x => x === 0) && g[7] === 1) return false; // ::1
  // IPv4-mapped / -compatible (::ffff:a.b.c.d, ::a.b.c.d): judge the IPv4 address
  if (g.slice(0, 5).every(x => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    return isPublicV4(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  }
  if (g[0] === 0x64 && g[1] === 0xff9b) return false; // NAT64
  if ((g[0] & 0xfe00) === 0xfc00) return false; // unique local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return false; // link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfec0) return false; // site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return false; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation
  if (g[0] === 0x2002) return false; // 6to4 (embeds any IPv4)
  if (g[0] === 0x2001 && g[1] === 0) return false; // Teredo (embeds any IPv4)
  return true;
}

function isPublicAddress(ip) {
  const family = net.isIP(ip);
  if (family === 4) return isPublicV4(ip);
  if (family === 6) return isPublicV6(ip);
  return false;
}

// Used as the socket's lookup: every address the name resolves to must be public, and the
// connection goes to exactly the address checked here.
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some(a => !isPublicAddress(a.address))) {
      return callback(new ProxyError(403, 'Ten adres prowadzi do sieci wewnętrznej.'));
    }
    const first = addresses[0];
    if (options && options.all) return callback(null, [first]);
    callback(null, first.address, first.family);
  });
}

// ---- image check -------------------------------------------------------------------------

function sniffImage(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 6 && /^GIF8[79]a$/.test(buffer.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

// ---- fetching ----------------------------------------------------------------------------

function parseTarget(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch (e) {
    throw new ProxyError(400, 'To nie jest poprawny link.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ProxyError(400, 'Link musi zaczynać się od http:// albo https://.');
  }
  if (url.port && !((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443'))) {
    throw new ProxyError(400, 'Link nie może wskazywać innego portu.');
  }
  if (url.username || url.password) {
    throw new ProxyError(400, 'Link nie może zawierać loginu ani hasła.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !isPublicAddress(host)) {
    throw new ProxyError(403, 'Ten adres prowadzi do sieci wewnętrznej.');
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')) {
    throw new ProxyError(403, 'Ten adres prowadzi do sieci wewnętrznej.');
  }
  url.hash = '';
  return url;
}

function fetchOnce(url) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(url, {
      lookup: safeLookup,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'image/png,image/jpeg,image/gif,image/webp,image/*;q=0.8',
        'Accept-Encoding': 'identity'
      },
      timeout: TIMEOUT_MS
    }, res => resolve({ req, res }));
    req.on('timeout', () => req.destroy(new ProxyError(504, 'Serwer z obrazkiem nie odpowiedział na czas.')));
    req.on('error', reject);
  });
}

async function fetchImage(rawUrl) {
  let url = parseTarget(rawUrl);
  const deadline = Date.now() + TIMEOUT_MS;

  for (let hop = 0; ; hop++) {
    const { req, res } = await fetchOnce(url);

    if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
      res.resume();
      if (hop >= MAX_REDIRECTS || !res.headers.location) {
        throw new ProxyError(502, 'Za dużo przekierowań.');
      }
      url = parseTarget(new URL(res.headers.location, url).href);
      continue;
    }

    if (res.statusCode !== 200) {
      res.resume();
      throw new ProxyError(502, `Serwer z obrazkiem odpowiedział błędem ${res.statusCode}.`);
    }

    const declared = parseInt(res.headers['content-length'], 10);
    if (declared > MAX_BYTES) {
      res.destroy();
      throw new ProxyError(413, 'Obrazek jest za duży (najwyżej 10 MB).');
    }

    return await new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      const timer = setTimeout(() => req.destroy(new ProxyError(504, 'Pobieranie obrazka trwało za długo.')), Math.max(0, deadline - Date.now()));
      res.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          req.destroy(new ProxyError(413, 'Obrazek jest za duży (najwyżej 10 MB).'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        clearTimeout(timer);
        const body = Buffer.concat(chunks);
        const type = sniffImage(body);
        if (!type) {
          reject(new ProxyError(415, 'Pod tym linkiem nie ma obrazka PNG, JPG, GIF ani WebP. Użyj bezpośredniego linku do pliku z obrazkiem.'));
          return;
        }
        resolve({ body, type });
      });
      res.on('error', err => { clearTimeout(timer); reject(err); });
      req.on('error', err => { clearTimeout(timer); reject(err); });
    });
  }
}

// ---- limits and cache --------------------------------------------------------------------

const cache = new Map(); // url -> { body, type, expires }
let cacheBytes = 0;

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expires < Date.now()) {
    cache.delete(key);
    cacheBytes -= hit.body.length;
    return null;
  }
  // refresh its place (Map keeps insertion order: oldest first)
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function cachePut(key, value) {
  if (value.body.length > CACHE_MAX_BYTES / 4) return;
  cache.set(key, { ...value, expires: Date.now() + CACHE_TTL_MS });
  cacheBytes += value.body.length;
  for (const [oldKey, old] of cache) {
    if (cache.size <= CACHE_MAX_ENTRIES && cacheBytes <= CACHE_MAX_BYTES) break;
    cache.delete(oldKey);
    cacheBytes -= old.body.length;
  }
}

const recentByIp = new Map(); // ip -> timestamps of the last minute
let active = 0;
const inFlight = new Map(); // url -> Promise, so a burst of players shares one download

function clientIp(req) {
  return req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || req.socket.remoteAddress || '';
}

function allowRequest(ip) {
  const now = Date.now();
  const recent = (recentByIp.get(ip) || []).filter(t => t > now - 60000);
  if (recent.length >= PER_IP_PER_MINUTE) {
    recentByIp.set(ip, recent);
    return false;
  }
  recent.push(now);
  recentByIp.set(ip, recent);
  return true;
}

setInterval(() => {
  const cutoff = Date.now() - 60000;
  for (const [ip, times] of recentByIp) {
    if (!times.some(t => t > cutoff)) recentByIp.delete(ip);
  }
}, 60000).unref();

// ---- route -------------------------------------------------------------------------------

function sendError(res, status, message) {
  res.status(status)
    .set('Content-Type', 'text/plain; charset=utf-8')
    .set('Cache-Control', 'no-store')
    .send(message);
}

async function templateProxy(req, res) {
  const raw = typeof req.query.url === 'string' ? req.query.url : '';
  if (!raw) return sendError(res, 400, 'Brak linku do obrazka.');

  let key;
  try {
    key = parseTarget(raw).href;
  } catch (err) {
    return sendError(res, err.status || 400, err.message);
  }

  let image = cacheGet(key);
  if (!image) {
    if (!allowRequest(clientIp(req))) {
      return sendError(res, 429, 'Za dużo szablonów naraz. Spróbuj za minutę.');
    }
    let pending = inFlight.get(key);
    if (!pending) {
      if (active >= MAX_CONCURRENT) {
        return sendError(res, 503, 'Serwer szablonów jest teraz zajęty. Spróbuj za chwilę.');
      }
      active++;
      pending = fetchImage(key).finally(() => {
        active--;
        inFlight.delete(key);
      });
      inFlight.set(key, pending);
    }
    try {
      image = await pending;
      cachePut(key, image);
    } catch (err) {
      if (err instanceof ProxyError) return sendError(res, err.status, err.message);
      return sendError(res, 502, 'Nie udało się pobrać obrazka z tego linku.');
    }
  }

  res.status(200)
    .set('Content-Type', image.type)
    .set('Content-Length', String(image.body.length))
    .set('Cache-Control', 'public, max-age=600')
    .set('X-Content-Type-Options', 'nosniff')
    .set('Content-Security-Policy', "default-src 'none'; sandbox")
    .set('Access-Control-Allow-Origin', '*')
    .send(image.body);
}

module.exports = { templateProxy, isPublicAddress, sniffImage, parseTarget };
