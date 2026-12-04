const path = require('path');
const http = require('http');
const readline = require('readline');

const { createProxyMiddleware } = require('http-proxy-middleware');
const { create } = require('express-handlebars');
const cookieParser = require('cookie-parser');
const express = require('express');
require('json5/lib/register');

const { listFiles, getLanguageData, getLoadedPOFiles, handlebarsHelpers, proxyFetch } = require('./utils');
const config = require('./config.json5');
const { templateProxy } = require('./templateProxy');

const app = express();
const server = http.createServer(app);
const hbs = create({
  partialsDir: path.join(__dirname, 'views', 'partials')
});

// The canvas is embedded on the PLVTuber site; nobody else may frame it (clickjacking).
// noindex: the canvas is reached through the site, not search results.
app.use((req, res, next) => {
  res.set('Content-Security-Policy', `frame-ancestors 'self' ${config.embedOrigin || ''}`.trim());
  res.set('X-Robots-Tag', 'noindex, nofollow');
  next();
});

// Cloudflare tells browsers to keep static files for hours; the page itself is not
// cached, so versioned URLs make every deploy (a fresh start) reach players at once.
const ASSET_VERSION = Date.now().toString(36);

// PLVTuber: dates on the server-rendered pages in Polish and Polish time (the server runs in UTC).
function formatDate(time) {
  return new Date(time).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw' });
}

app.use(cookieParser());

// PLVTuber: template images from sites without CORS (see templateProxy.js, cors in docker-pxls.conf)
app.get('/template-proxy', templateProxy);
app.engine('handlebars', hbs.engine);
app.set('view engine', 'handlebars');
app.set('views', path.join(__dirname, 'views'));

const filesInDist = listFiles(path.join('dist')).map(file => file.replace('dist/', ''));

const proxy = createProxyMiddleware({
  target: 'http://' + config.proxyTo,
  // Keep the public Host: pac4j derives cookie domains from it (pxls-backend would be rejected)
  changeOrigin: false,
  selfHandleResponse: true,
  logLevel: 'error',
  onProxyRes: async function (proxyRes, req, res) {
    // Terminal tool requests (X-Pixelki-Token) get the backend's own error text, not an HTML page,
    // and so do the page's own requests (fetch, images): only a page load in the browser
    // (Accept: text/html) gets the error page, so a script can show the backend's message.
    const wantsPage = (req.headers.accept || '').includes('text/html');
    if (proxyRes.statusCode >= 400 && req.method === 'GET' && wantsPage && !req.headers['x-pixelki-token']) {
      await sendErrorPage(req, res, proxyRes.statusCode);
      return;
    }
    res.status(proxyRes.statusCode);
    res.set(proxyRes.headers);
    proxyRes.pipe(res);
  }
});

const wsProxy = createProxyMiddleware({
  target: `ws://${config.proxyTo}/ws`,
  // Keep the public Host: pac4j derives cookie domains from it (pxls-backend would be rejected)
  changeOrigin: false,
  ws: true,
  logLevel: 'error'
});

server.on('upgrade', wsProxy.upgrade);

app.use('/', async (req, res, next) => {
  const relativePath = req.path.slice(1);
  const filePath = path.join(__dirname, 'dist', relativePath);
  const { poFile, langCode } = await getLanguageData(req);

  if (req.path === '/') {
    res.render('index', {
      title: config.title,
      gaMeasurementId: config.gaMeasurementId || '',
      assetVersion: ASSET_VERSION,
      lang: langCode,
      scriptLang: langCode === 'en' ? '' : '_' + langCode,

      helpers: handlebarsHelpers(poFile)
    });
  } else if (/^\/profile(?:\/[\w-]+)?$/.test(req.path)) {
    let profileName = relativePath.split('/')[1] || '';
    if (profileName !== '') profileName = '?username=' + profileName;
    /** @type {Response} */
    let dataRes;
    try {
      dataRes = await proxyFetch(req, `http://${config.proxyTo}/api/v1/profile` + profileName);
    } catch (err) {
      const code = err.status || 500;
      await sendErrorPage(req, res, code);
      return;
    }
    const data = await dataRes.json();
    if (data.details && data.details === 'USER_NOT_FOUND') {
      await sendErrorPage(req, res, 404);
      return;
    }
    res.render('profile', {
      title: config.title,
      assetVersion: ASSET_VERSION,
      ...data,
      user: {
        ...data.user,
        signupTimeFormatted: formatDate(data.user.signupTime),
        banExpiryFormatted: formatDate(data.user.banExpiry),
        chatBanExpiryFormatted: formatDate(data.user.chatBanExpiry)
      },
      isSelf: data.user.id === data.self.id,
      routeRoot: req.path,
      canvasReportsOpenCount: (data.canvasReports || []).filter(r => !r.closed).length,
      chatReportsOpenCount: (data.chatReports || []).filter(r => !r.closed).length,

      helpers: {
        displayedFaction: () => data.user.factions.find(f => f.id === data.user.displayedFactionId),

        ...handlebarsHelpers(poFile)
      }
    });
  } else if (req.path === '/stats') {
    await renderStats(req, res);
  } else if (filesInDist.includes(relativePath)) {
    res.sendFile(filePath);
  } else if (req.path === '/ws') {
    wsProxy(req, res, next);
  } else {
    proxy(req, res, next);
  }
});

// PLVTuber: /stats, from the backend's /api/v1/stats (cached there for a minute).
const plNumber = new Intl.NumberFormat('pl-PL');
const plDay = new Intl.DateTimeFormat('pl-PL', { day: 'numeric', month: 'short', timeZone: 'UTC' });

async function whoamiName(req) {
  try {
    const data = await (await proxyFetch(req, `http://${config.proxyTo}/whoami`)).json();
    return data.id > 0 ? data.username : '';
  } catch (err) {
    return '';
  }
}

async function renderStats(req, res) {
  const name = await whoamiName(req);
  let stats = null;
  try {
    stats = await (await proxyFetch(req, `http://${config.proxyTo}/api/v1/stats`)).json();
  } catch (err) {}

  const view = {
    title: config.title,
    gaMeasurementId: config.gaMeasurementId || '',
    assetVersion: ASSET_VERSION,
    self: name ? { name } : null,
    helpers: handlebarsHelpers((await getLanguageData(req)).poFile)
  };
  if (!stats || !stats.totals) {
    res.status(503).render('stats', { ...view, error: true });
    return;
  }

  const hex = (color) => '#' + (color >>> 0 & 0xFFFFFF).toString(16).padStart(6, '0');
  const ranking = (rows) => rows.map((row, i) => ({
    ...row,
    place: i + 1,
    factionHex: row.factionTag ? hex(row.factionColor) : null,
    pixelsFmt: plNumber.format(row.pixels),
    me: name !== '' && row.name === name
  }));
  const placedColors = stats.colors.filter(c => c.placed > 0).sort((a, b) => b.placed - a.placed);
  const maxPlaced = Math.max(1, ...placedColors.map(c => c.placed));
  const maxDay = Math.max(1, ...stats.days.map(d => d.pixels));
  const dayLabel = (iso) => plDay.format(new Date(iso + 'T00:00:00Z'));
  const t = stats.totals;

  res.render('stats', {
    ...view,
    width: stats.width,
    height: stats.height,
    totals: {
      pixelsFmt: plNumber.format(t.pixels),
      playersFmt: plNumber.format(t.players),
      onlineFmt: plNumber.format(t.online),
      // small shares keep two significant digits, so 46 of 250 000 shows as 0,018% rather than 0%
      changedPct: (() => {
        const pct = t.cells ? (100 * t.changedCells / t.cells) : 0;
        if (pct === 0) return '0';
        return pct >= 10
          ? pct.toLocaleString('pl-PL', { maximumFractionDigits: 1 })
          : pct.toLocaleString('pl-PL', { maximumSignificantDigits: 2 });
      })()
    },
    topCanvas: ranking(stats.topCanvas),
    // The all-time ranking is hidden on the page (the user's choice); the API still has it.
    topFactions: (stats.topFactions || []).map((f, i) => ({
      ...f,
      place: i + 1,
      pixelsFmt: plNumber.format(f.pixels),
      membersFmt: plNumber.format(f.members),
      colorHex: hex(f.color)
    })),
    colors: placedColors.map(c => ({
      ...c,
      placedFmt: plNumber.format(c.placed),
      width: Math.max(1, Math.round(100 * c.placed / maxPlaced))
    })),
    days: stats.days.map(d => ({
      label: dayLabel(d.date),
      pixelsFmt: plNumber.format(d.pixels),
      height: Math.max(2, Math.round(100 * d.pixels / maxDay))
    })),
    firstDay: stats.days.length ? dayLabel(stats.days[0].date) : '',
    lastDay: stats.days.length ? dayLabel(stats.days[stats.days.length - 1].date) : '',
    maxDayFmt: plNumber.format(stats.days.length ? maxDay : 0)
  });
}

async function sendErrorPage(req, res, code) {
  const { poFile } = await getLanguageData(req);

  let name = '';
  await proxyFetch(req, `http://${config.proxyTo}/whoami`)
    .then(res => res.json())
    .then(data => {
      // Signed-out visitors get {"username":"unauthed","id":-1}: show no account menu.
      if (data.id > 0) name = data.username;
    })
    .catch(() => {});

  res.status(code).render('error', {
    title: config.title,
    assetVersion: ASSET_VERSION,
    self: name ? { name } : null,
    err: code,

    helpers: handlebarsHelpers(poFile)
  });
}

server.listen(config.port, () => {
  console.info(`Listening at http://localhost:${config.port}/`);

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: '> '
  });
  const exit = () => {
    console.info('Goodbye');
    server.close();
    process.exit();
  };
  process.on('SIGINT', exit);
  rl.on('SIGINT', exit);
  rl.on('line', line => {
    const args = line.split(' ');
    const command = args[0].toLowerCase();
    args.shift();

    if (command === 'reload') {
      const { loadedPOFiles } = getLoadedPOFiles();
      loadedPOFiles.clear();
      console.info('Cleared PO file cache');
    } else if (command === 'exit') {
      exit();
    }
    rl.prompt();
  });
});
