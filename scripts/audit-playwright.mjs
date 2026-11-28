import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { chromium } from 'playwright-core';

const DIST_DIR = path.resolve(process.cwd(), 'dist');
const BASE_PATH = '/schemagate';
const LIVE_ORIGIN = process.env.AUDIT_ORIGIN || '';
const OUT_DIR = process.env.AUDIT_DIR || '/tmp/schemagate-preview';

const ROUTES = [
  `${BASE_PATH}/`,
  `${BASE_PATH}/openai-strict-schema/`,
  `${BASE_PATH}/gemini-schema-400-fixer/`,
  `${BASE_PATH}/pydantic-zod-to-mcp/`,
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (!urlPath.startsWith(BASE_PATH)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const rel = urlPath.slice(BASE_PATH.length) || '/';
      let filePath = path.join(DIST_DIR, rel);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, 'index.html');
      }
      if (!fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function measureGzippedJs() {
  let totalRaw = 0;
  let totalGzip = 0;
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) {
        const buf = fs.readFileSync(full);
        const gz = zlib.gzipSync(buf);
        totalRaw += buf.length;
        totalGzip += gz.length;
        files.push({ name: path.relative(DIST_DIR, full), raw: buf.length, gz: gz.length });
      }
    }
  };
  walk(DIST_DIR);
  return { totalRaw, totalGzip, files };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  if (!LIVE_ORIGIN) {
    const jsStats = measureGzippedJs();
    console.log(
      `JS Bundle Check: ${jsStats.files.length} files, total ${(jsStats.totalGzip / 1024).toFixed(2)} KB gzipped (${(jsStats.totalRaw / 1024).toFixed(2)} KB raw)`
    );
  }

  let server = null;
  let origin = LIVE_ORIGIN;
  if (!origin) {
    const started = await startStaticServer();
    server = started.server;
    origin = `http://127.0.0.1:${started.port}`;
  }

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  const externalRequests = [];

  try {
    for (const metaPath of [`${BASE_PATH}/sitemap.xml`, `${BASE_PATH}/robots.txt`, `${BASE_PATH}/og-card.png`]) {
      const resp = await fetch(`${origin}${metaPath}`);
      if (resp.status !== 200) errors.push(`${metaPath} returned HTTP ${resp.status}`);
    }

    const desktopCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const page = await desktopCtx.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`[console.error] ${page.url()}: ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      errors.push(`[pageerror] ${page.url()}: ${err.message}`);
    });
    page.on('request', (req) => {
      const u = req.url();
      if (!u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:')) {
        externalRequests.push(`${page.url()} -> ${u}`);
      }
    });

    const internalLinks = new Set();

    for (const route of ROUTES) {
      const resp = await page.goto(`${origin}${route}`, { waitUntil: 'networkidle' });
      if (!resp || resp.status() !== 200) {
        errors.push(`Route ${route} returned status ${resp?.status()}`);
        continue;
      }

      const overflow = await page.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
      }));
      if (overflow.scrollW > overflow.clientW) {
        errors.push(`Desktop overflow on ${route}: scrollWidth=${overflow.scrollW} > clientWidth=${overflow.clientW}`);
      }

      const hrefs = await page.evaluate(() =>
        Array.from(document.querySelectorAll('a[href]')).map((a) => a.getAttribute('href'))
      );
      for (const h of hrefs) {
        if (h && h.startsWith('/')) {
          if (!h.startsWith(BASE_PATH)) {
            errors.push(`Root-relative link missing ${BASE_PATH} prefix on ${route}: ${h}`);
          }
          internalLinks.add(h);
        }
      }

      if (route === `${BASE_PATH}/`) {
        // Default state desktop screenshot
        await page.screenshot({ path: path.join(OUT_DIR, 'home-default-desktop.png'), fullPage: false });

        // Interactive state: switch to Cyclic Tree preset + Gemini tab + expand diagnostics
        await page.locator('[data-preset-id="cyclic-tree-defs"]').click();
        await page.locator('[data-target="gemini"]').click();
        await page.locator('#diagnosticsToggle').click();
        const diagVisible = await page.locator('#diagnosticsList').isVisible();
        const diagText = await page.locator('#diagnosticsList').innerText();
        if (!diagVisible || !diagText.includes('GEMINI_CYCLIC_REF_BLOCKED')) {
          errors.push(`Diagnostics did not expand or show cyclic ref blocker: visible=${diagVisible}`);
        }
        await page.screenshot({ path: path.join(OUT_DIR, 'home-expanded-desktop.png'), fullPage: false });

        // Test Copy Markdown Audit
        await page.locator('#copyMdBtn').click();
        const copiedMd = await page.evaluate(() => navigator.clipboard.readText());
        if (!copiedMd.includes('| Provider | Status |') || !copiedMd.includes('Validated with [SchemaGate]')) {
          errors.push(`Copy Markdown Audit failed: ${copiedMd.slice(0, 140)}`);
        }
      } else if (route === `${BASE_PATH}/gemini-schema-400-fixer/`) {
        await page.screenshot({ path: path.join(OUT_DIR, 'gemini-fixer-desktop.png'), fullPage: false });
      }
    }

    for (const link of internalLinks) {
      const resp = await fetch(`${origin}${link}`);
      if (resp.status !== 200) errors.push(`Broken internal link ${link}: HTTP ${resp.status}`);
    }

    await desktopCtx.close();

    // Mobile 390x844@2x audit
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
    });
    const mPage = await mobileCtx.newPage();
    mPage.on('pageerror', (err) => errors.push(`[mobile pageerror] ${mPage.url()}: ${err.message}`));

    for (const route of ROUTES) {
      await mPage.goto(`${origin}${route}`, { waitUntil: 'networkidle' });
      const check = await mPage.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        navHidden: getComputedStyle(document.querySelector('.site-nav')).display === 'none',
        selVisible: getComputedStyle(document.querySelector('.mobile-nav-wrap')).display !== 'none',
      }));
      if (check.scrollW > check.clientW) {
        errors.push(`Mobile overflow on ${route}: scrollWidth=${check.scrollW} > clientWidth=${check.clientW}`);
      }
      if (!check.navHidden || !check.selVisible) {
        errors.push(`Mobile nav select not active on ${route}`);
      }
      if (route === `${BASE_PATH}/`) {
        await mPage.screenshot({ path: path.join(OUT_DIR, 'home-default-mobile.png'), fullPage: false });
        await mPage.locator('[data-preset-id="pydantic-agent-tool"]').click();
        await mPage.locator('#diagnosticsToggle').click();
        await mPage.screenshot({ path: path.join(OUT_DIR, 'home-expanded-mobile.png'), fullPage: false });
      } else if (route === `${BASE_PATH}/gemini-schema-400-fixer/`) {
        await mPage.screenshot({ path: path.join(OUT_DIR, 'gemini-fixer-mobile.png'), fullPage: false });
      }
    }
    await mobileCtx.close();

    if (externalRequests.length > 0) {
      errors.push(`External network requests detected: ${externalRequests.join('; ')}`);
    }

    if (errors.length > 0) {
      console.error('AUDIT FAILED:\n' + errors.map((e) => '  - ' + e).join('\n'));
      process.exitCode = 1;
    } else {
      console.log(`ALL 4 ROUTES PASSED PLAYWRIGHT AUDIT (${origin}${BASE_PATH}/): 0 console/page errors, 0 external requests, 0 broken links, 0 overflow, screenshots saved to ${OUT_DIR}`);
    }
  } finally {
    await browser.close();
    if (server) server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
