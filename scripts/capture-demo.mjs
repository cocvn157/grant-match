import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';

const ROOT = process.cwd();
const DIST_DIR = path.join(ROOT, 'dist');
const DEMO_DIR = path.join(ROOT, 'demo');
const FRAMES_DIR = path.join(DEMO_DIR, 'frames');
const BASE_PREFIX = '/grant-match';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      let rel = urlPath.startsWith(BASE_PREFIX)
        ? urlPath.slice(BASE_PREFIX.length)
        : urlPath;
      if (!rel || rel === '/') rel = '/index.html';
      const filePath = path.join(DIST_DIR, rel.replace(/^\/+/, ''));
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function main() {
  fs.mkdirSync(FRAMES_DIR, { recursive: true });
  const { server, port } = await startStaticServer();
  const baseUrl = `http://127.0.0.1:${port}${BASE_PREFIX}/`;

  const chromePath = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].find((p) => fs.existsSync(p));

  if (!chromePath) {
    server.close();
    throw new Error('No system Chrome/Edge executable found');
  }

  const consoleErrors = [];
  const pageErrors = [];
  const frames = [];

  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
    });

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);

    const capture = async (name, durationSec) => {
      const outPath = path.join(FRAMES_DIR, `${name}.png`);
      await page.screenshot({ path: outPath });
      frames.push({ path: outPath, duration: durationSec });
    };

    // Frame 01: Hero view + copy to demo/screenshot.png
    await capture('01_hero_sybil_defeated', 2.8);
    fs.copyFileSync(
      path.join(FRAMES_DIR, '01_hero_sybil_defeated.png'),
      path.join(DEMO_DIR, 'screenshot.png'),
    );

    // Frame 02: Inject 4-wallet collusion cluster
    await page.getByRole('button', { name: /Simulate 4-wallet collusion cluster/i }).click();
    await page.waitForTimeout(180);
    await capture('02_collusion_damped', 2.2);

    // Frame 03: Attempt self-funding wash attack (Blocked)
    await page.getByRole('button', { name: /Attempt self-funding wash attack/i }).click();
    await page.waitForTimeout(180);
    await capture('03_self_funding_blocked', 2.2);

    // Frame 04: Grassroots support + Fund matching pool
    await page.locator('#target-project-select').selectOption('1');
    await page.getByRole('button', { name: /Contribute as grassroots donor/i }).click();
    await page.getByRole('button', { name: /Contribute as grassroots donor/i }).click();
    await page.getByRole('button', { name: /Fund matching pool/i }).click();
    await page.waitForTimeout(180);
    await capture('04_grassroots_topup', 2.2);

    // Frame 05: Tune Pairwise M to 0.10 GNOT and apply
    await page.getByRole('button', { name: '0.10', exact: true }).click();
    await page.waitForTimeout(150);
    await page.getByRole('button', { name: /Apply M = 0\.10 GNOT/i }).click();
    await page.waitForTimeout(180);
    await capture('05_tune_pairwise_m', 2.2);

    // Frame 06: Advance block, finalize, and claim zero-dust grants
    await page.getByRole('button', { name: /Advance block & finalize round/i }).click();
    await page.waitForTimeout(150);
    await page.getByRole('button', { name: /Claim project grants \(zero-dust\)/i }).click();
    await page.waitForTimeout(180);
    await capture('06_finalized_zero_dust_claimed', 2.2);

    // Frame 07: Withdraw all CEI claims and view CEI ledger
    await page.getByRole('button', { name: /Withdraw pending claims \(CEI\)/i }).click();
    await page.getByRole('tab', { name: /CEI pull-claims/i }).click();
    await page.evaluate(() => window.scrollTo(0, 420));
    await page.waitForTimeout(180);
    await capture('07_cei_withdrawn_solvency', 2.2);

    // Frame 08: Strict Cross-Project Ceiling + Pairwise Coordination Matrix
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByRole('button', { name: /Strict Cross-Project Ceiling/i }).click();
    await page.getByRole('tab', { name: /Pairwise coordination/i }).click();
    await page.evaluate(() => window.scrollTo(0, 480));
    await page.waitForTimeout(180);
    await capture('08_pairwise_matrix_ceiling', 2.0);

    // Frame 09: Zero-Quorum Sponsor Refund end-to-end
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByRole('button', { name: /Zero-Quorum Sponsor Refund/i }).click();
    await page.getByRole('button', { name: /Advance block & finalize round/i }).click();
    await page.getByRole('button', { name: /Claim direct & sponsor refunds/i }).click();
    await page.getByRole('button', { name: /Withdraw pending claims \(CEI\)/i }).click();
    await page.waitForTimeout(180);
    await capture('09_zero_quorum_refund_settled', 2.0);

    // Frame 10: gnoweb Render("safety") & gnokey onyx-1 CLI
    await page.getByRole('tab', { name: /gnoweb Render/i }).click();
    await page.getByRole('button', { name: 'Render("safety")' }).click();
    await page.evaluate(() => window.scrollTo(0, 560));
    await page.waitForTimeout(180);
    await capture('10_gnoweb_render_gnokey', 2.0);

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(
        `Browser errors detected! console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)}`,
      );
    }

    // Build ffmpeg concat list (repeat last frame briefly so concat duration is exact)
    const concatPath = path.join(FRAMES_DIR, 'concat.txt');
    const lines = [];
    for (const f of frames) {
      lines.push(`file '${f.path.replace(/\\/g, '/')}'`);
      lines.push(`duration ${f.duration.toFixed(2)}`);
    }
    lines.push(`file '${frames[frames.length - 1].path.replace(/\\/g, '/')}'`);
    fs.writeFileSync(concatPath, lines.join('\n') + '\n', 'utf8');

    const mp4Path = path.join(DEMO_DIR, 'grant-match-demo.mp4');
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatPath,
        '-vf',
        'scale=1280:720,format=yuv420p',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-threads',
        '2',
        '-r',
        '24',
        '-movflags',
        '+faststart',
        mp4Path,
      ],
      { stdio: 'pipe' },
    );

    const mp4Stats = fs.statSync(mp4Path);
    const pngStats = fs.statSync(path.join(DEMO_DIR, 'screenshot.png'));
    console.log(
      JSON.stringify({
        consoleErrors: consoleErrors.length,
        pageErrors: pageErrors.length,
        frameCount: frames.length,
        screenshotBytes: pngStats.size,
        videoBytes: mp4Stats.size,
        expectedDurationSec: frames.reduce((s, f) => s + f.duration, 0),
      }),
    );
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
