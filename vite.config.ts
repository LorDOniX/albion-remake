import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import { defineConfig, type Connect, type Plugin } from 'vite';

const BUILD_ID = `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`;

// The helper pages live in public/ as named HTML files; the old folder addresses (/xld, /xld/, …) still lead there.
const PAGES = ['xld', 'maps', 'story', 'monsters', 'items', 'spells', 'jukebox'];

function directoryRoutes(): Plugin {
  const redirect: Connect.NextHandleFunction = (request, response, next) => {
    const url = request.url ?? '';
    const query = url.indexOf('?');
    const path = query < 0 ? url : url.slice(0, query);
    const page = PAGES.find(name => path === `/${name}` || path === `/${name}/` || path === `/${name}/index.html`);
    if (!page) return next();
    response.writeHead(308, { Location: `/public/${page}.html` + (query < 0 ? '' : url.slice(query)) });
    response.end();
  };
  return {
    name: 'albion-directory-routes',
    configureServer(server) { server.middlewares.use(redirect); },
    configurePreviewServer(server) { server.middlewares.use(redirect); },
  };
}

// Dev only: serves XLDLIBS from ALBION_DATA (default original-game-czech-language) at /__albion and those of the English
// game from ALBION_DATA_EN (default game-en) at /__albion-en, plus optional external ALBION_HD / ALBION_VIDEOS / ALBION_MUSIC
// folders so `npm run dev` from a companion deploy folder sees HD textures and media immediately.
const OVERLAY_MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
};

function serveOverlay(middlewares: Connect.Server, route: string, folder: string | undefined) {
  if (!folder) return;
  const root = resolve(folder);
  try { if (!statSync(root).isDirectory()) return; } catch { return; }
  middlewares.use(route, (request, response, next) => {
    const path = decodeURIComponent((request.url ?? '/').split('?')[0]).replace(/^\/+/, '');
    if (!path) return next();
    const file = resolve(root, path);
    if (!file.startsWith(root + sep)) { response.statusCode = 403; response.end(); return; }
    let stat;
    try { stat = statSync(file); if (!stat.isFile()) return next(); } catch { return next(); }
    const type = OVERLAY_MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
    const range = request.headers.range;
    if (range && stat.size > 0) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
        if (start <= end && start < stat.size) {
          response.writeHead(206, {
            'Content-Type': type,
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
          });
          createReadStream(file, { start, end }).pipe(response);
          return;
        }
      }
    }
    response.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
    createReadStream(file).pipe(response);
  });
}

function gameData(): Plugin {
  return { name: 'albion-game-data', apply: 'serve', configureServer(server) {
    serveData(server.middlewares, '/__albion', process.env.ALBION_DATA ?? 'original-game-czech-language');
    serveData(server.middlewares, '/__albion-en', process.env.ALBION_DATA_EN ?? 'game-en');
    serveOverlay(server.middlewares, '/hd', process.env.ALBION_HD);
    serveOverlay(server.middlewares, '/videos', process.env.ALBION_VIDEOS);
    serveOverlay(server.middlewares, '/music', process.env.ALBION_MUSIC);
  } };
}

function serveData(middlewares: Connect.Server, route: string, folder: string) {
  const root = resolve(folder);
  const libs = [join(root, 'XLDLIBS'), root].find(path => {
    try { return statSync(join(path, 'MAPDATA1.XLD')).isFile(); } catch { return false; }
  });
  if (!libs) return;
  const drivers = join(root, 'DRIVERS');
  const hasDrivers = (() => { try { return statSync(drivers).isDirectory(); } catch { return false; } })();
  middlewares.use(route, (request, response, next) => {
    const path = decodeURIComponent((request.url ?? '/').split('?')[0]).replace(/^\/+/, '');
    if (path === 'manifest.json') {
      const files = readdirSync(libs, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => relative(libs, join(entry.parentPath, entry.name)).split(sep).join('/'));
      if (hasDrivers) {
        for (const name of ['ALBISND.OPL', 'ALBISND.AD']) {
          try { if (statSync(join(drivers, name)).isFile()) files.push(`DRIVERS/${name}`); } catch { /* ignore */ }
        }
      }
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ files }));
      return;
    }
    const base = path.startsWith('DRIVERS/') && hasDrivers ? root : libs;
    const file = resolve(base, path);
    if (!file.startsWith(base + sep)) { response.statusCode = 403; response.end(); return; }
    try {
      if (!statSync(file).isFile()) return next();
    } catch { response.statusCode = 404; response.end(); return; }
    response.setHeader('Content-Type', 'application/octet-stream');
    createReadStream(file).pipe(response);
  });
}

const PWA_STATIC: Record<string, string> = {
  'manifest.webmanifest': 'application/manifest+json; charset=utf-8',
  'icon.svg': 'image/svg+xml',
  'sw.js': 'text/javascript; charset=utf-8',
};

// Dev only: Vite serves .json modules as text/javascript, which browsers reject when dynamic import() keeps
// `{ with: { type: 'json' } }` (needed for Node ESM tests). Strip the import attribute in dev transforms.
function stripJsonImportAttributes(): Plugin {
  return {
    name: 'albion-strip-json-import-attributes',
    apply: 'serve',
    enforce: 'pre',
    transform(code, id) {
      if (!/\.[cm]?[jt]s($|\?)/.test(id)) return;
      if (!code.includes("type: 'json'") && !code.includes('type: "json"')) return;
      return code.replace(/,\s*\{\s*with\s*:\s*\{\s*type\s*:\s*['"]json['"]\s*\}\s*\}/g, '');
    },
  };
}

// Serves PWA static files from public/ at root in dev (publicDir is false because public/ holds helper HTML pages),
// and emits optional server.htaccess, PWA static files, and bundled AI HD portraits into dist/ on build.
function serverHtaccess(): Plugin {
  return {
    name: 'albion-server-htaccess',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = (request.url ?? '').split('?')[0].replace(/^\/+/, '');
        const mime = PWA_STATIC[path];
        if (!mime) return next();
        const file = resolve('public', path);
        if (!existsSync(file)) return next();
        response.setHeader('Content-Type', mime);
        createReadStream(file).pipe(response);
      });
    },
    generateBundle() {
      const htaccess = resolve('server.htaccess');
      if (existsSync(htaccess)) {
        this.emitFile({ type: 'asset', fileName: '.htaccess', source: readFileSync(htaccess, 'utf8') });
      }
      for (const name of Object.keys(PWA_STATIC)) {
        let source = readFileSync(resolve('public', name), 'utf8');
        if (name === 'sw.js') source = source.replace(/__ALBION_BUILD_ID__/g, BUILD_ID);
        this.emitFile({ type: 'asset', fileName: name, source });
      }
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: `${JSON.stringify({ build: BUILD_ID })}\n`,
      });
      const portraitsDir = resolve('hd/portraits');
      if (existsSync(portraitsDir)) {
        for (const entry of readdirSync(portraitsDir, { withFileTypes: true })) {
          if (!entry.isFile() || entry.name.startsWith('.')) continue;
          this.emitFile({
            type: 'asset',
            fileName: `hd/portraits/${entry.name}`,
            source: readFileSync(join(portraitsDir, entry.name)),
          });
        }
      }
    },
  };
}

export default defineConfig({
  base: './',
  define: {
    __ALBION_BUILD_ID__: JSON.stringify(BUILD_ID),
  },
  // public/ holds the helper pages, which Vite has to process, so it is not Vite's static asset folder.
  publicDir: false,
  plugins: [directoryRoutes(), gameData(), stripJsonImportAttributes(), serverHtaccess()],
  build: {
    rolldownOptions: {
      input: {
        game: resolve('index.html'),
        ...Object.fromEntries(PAGES.map(page => [page, resolve(`public/${page}.html`)])),
      },
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-three', test: /node_modules\/three/ },
            { name: 'combat-engine', test: /src\/(combat|combat-spells|combat-ui|combat-art|monster-ai)\.ts$/ },
            { name: 'party-ui', test: /src\/(party|party-ui|places|dialogue|dialogue-ui)\.ts$/ },
            { name: 'audio-synth', test: /src\/(audio|xmi-player)\.ts$/ },
            { name: 'world-render', test: /src\/(scene|scene2d|automap|indexed-gl|upscale-gl|hd|lighting|shade-table)\.ts$/ },
          ],
        },
      },
    },
  },
  server: {
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/original-game-czech-language/**', '**/game-en/**'],
    },
  },
});
