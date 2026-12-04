import path from 'node:path';
import { chromium } from 'playwright-core';

const OUT_PATH = path.resolve(process.cwd(), 'public/og-card.png');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    width: 1200px;
    height: 630px;
    background: #F7F9FB;
    color: #0F172A;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 48px;
  }
  .card {
    width: 100%;
    height: 100%;
    background: #FFFFFF;
    border: 1px solid #CBD5E1;
    border-radius: 12px;
    padding: 48px 54px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 14px;
    font-size: 28px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .url {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 18px;
    color: #475569;
  }
  h1 {
    margin: 0 0 16px;
    font-size: 50px;
    line-height: 1.15;
    letter-spacing: -0.025em;
    font-weight: 700;
    max-width: 920px;
  }
  .sub {
    margin: 0;
    font-size: 23px;
    line-height: 1.45;
    color: #475569;
    max-width: 900px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    border: 1px solid #E2E8F0;
    border-radius: 8px;
    overflow: hidden;
    background: #F8FAFC;
  }
  .cell {
    padding: 18px 20px;
    border-right: 1px solid #E2E8F0;
  }
  .cell:last-child { border-right: none; }
  .cell-title {
    font-size: 18px;
    font-weight: 700;
    color: #0F172A;
    margin-bottom: 6px;
  }
  .cell-status {
    font-size: 15px;
    font-weight: 600;
    color: #0284C7;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
</style>
</head>
<body>
  <div class="card">
    <div class="top">
      <div class="brand">
        <svg width="36" height="36" viewBox="0 0 100 100" aria-hidden="true">
          <path d="M 24 10 L 76 10 L 90 24 Q 80 50 90 76 L 76 90 L 24 90 L 10 76 Q 20 50 10 24 Z" fill="#0D9488" />
          <path d="M 36 36 H 40 V 40 H 36 Z M 60 36 H 64 V 40 H 60 Z M 32 40 H 36 V 48 H 32 Z M 64 40 H 68 V 48 H 64 Z M 48 44 H 52 V 48 H 48 Z M 28 48 H 32 V 52 H 28 Z M 44 48 H 48 V 52 H 44 Z M 52 48 H 56 V 52 H 52 Z M 68 48 H 72 V 52 H 68 Z M 32 52 H 36 V 60 H 32 Z M 48 52 H 52 V 56 H 48 Z M 64 52 H 68 V 60 H 64 Z M 36 60 H 40 V 64 H 36 Z M 60 60 H 64 V 64 H 60 Z" fill="#FFFFFF" />
        </svg>
        <span>SchemaGate</span>
      </div>
      <div class="url">rinchan-hoshino.github.io/schemagate</div>
    </div>

    <div>
      <h1>Cross-LLM tool &amp; structured output schema linter</h1>
      <p class="sub">Lint and auto-transpile JSON Schema, Zod, and Pydantic v2 models into production-ready schemas — 100% client-side.</p>
    </div>

    <div class="grid">
      <div class="cell">
        <div class="cell-title">OpenAI Strict</div>
        <div class="cell-status">additionalProperties: false</div>
      </div>
      <div class="cell">
        <div class="cell-title">Claude Strict</div>
        <div class="cell-status">input_schema grammar</div>
      </div>
      <div class="cell">
        <div class="cell-title">Gemini 400 Fixer</div>
        <div class="cell-status">$ref inline &amp; cycles</div>
      </div>
      <div class="cell">
        <div class="cell-title">MCP Safe</div>
        <div class="cell-status">tools/list 2020-12</div>
      </div>
    </div>
  </div>
</body>
</html>`;

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.screenshot({ path: OUT_PATH, type: 'png' });
    console.log('Generated OG card:', OUT_PATH);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
