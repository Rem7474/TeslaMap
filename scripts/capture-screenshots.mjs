import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const BASE_URL = process.env.BASE_URL || 'http://localhost:8080';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const OUTPUT_DIR = path.resolve('docs/screenshots');

async function main() {
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }

  console.log(`Connecting to TeslaMap at ${BASE_URL}...`);

  // 1. Authenticate to get session cookie
  const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ADMIN_PASSWORD }),
  });

  if (!loginRes.ok) {
    throw new Error(`Failed to login: ${loginRes.status} ${loginRes.statusText}`);
  }

  const setCookieHeader = loginRes.headers.get('set-cookie');
  const sessionMatch = setCookieHeader ? setCookieHeader.match(/teslamap_session=([^;]+)/) : null;
  const sessionCookie = sessionMatch ? sessionMatch[1] : '';

  const authHeaders = {
    'Content-Type': 'application/json',
    Cookie: `teslamap_session=${sessionCookie}`,
  };

  // 2. Always create a fresh active share link for the documentation screenshots
  let token = '';
  console.log('Creating fresh active share link for screenshots...');
  const createRes = await fetch(`${BASE_URL}/api/admin/links`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      label: 'Live Trip to Fontainebleau',
      duration_minutes: 240,
      expire_on_arrival: false,
      show_speed: true,
      show_battery: true,
    }),
  });
  if (createRes.ok) {
    const newLink = await createRes.json();
    token = newLink.token;
  }

  // 3. Ensure a sample safe zone exists
  const zonesRes = await fetch(`${BASE_URL}/api/admin/zones`, { headers: authHeaders });
  if (zonesRes.ok) {
    const rawZones = await zonesRes.json();
    const zones = Array.isArray(rawZones) ? rawZones : [];
    if (zones.length === 0) {
      console.log('Creating sample safe zone...');
      await fetch(`${BASE_URL}/api/admin/zones`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'Home (Paris)',
          latitude: 48.8566,
          longitude: 2.3522,
          radius_meters: 500,
        }),
      });
    }
  }

  console.log(`Using share link token: ${token}`);

  // The live map needs WebGL, which headless Chromium provides through SwiftShader
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });

  const urlObj = new URL(BASE_URL);
  const cookieDomain = urlObj.hostname;

  // A screenshot waits for the frames still being drawn, well over Playwright's default
  // 30 s on a CI runner while the camera finishes turning.
  const SHOT_TIMEOUT = 240000;

  // Software rendering draws about one frame a second, so the lines trail behind a moving
  // car. Each page stops listening after a few seconds to let the map catch up.
  async function freezeTelemetry(context) {
    await context.addInitScript(() => {
      const Live = window.EventSource;
      window.EventSource = class extends Live {
        constructor(url) {
          super(url);
          setTimeout(() => this.close(), 6000);
        }
      };
    });
  }

  // Helper for waiting until map tiles and telemetry are loaded
  async function waitForMap(page) {
    // Wait for the car to be placed on the map
    try {
      await page.waitForFunction(() => window.__tm && window.__tm.heading() !== null, null, { timeout: 15000 });
    } catch {
      // fallback
    }
    // Give tiles, buildings and the interpolation time to render
    await page.waitForTimeout(16000);
  }

  // The dashboard preview is a map of its own, in an iframe
  async function waitForPreview(page) {
    const preview = page.frames().find(frame => frame.url().includes('/admin/map'));
    if (preview) await waitForMap(preview);
  }

  // A. Tracking Desktop
  if (token) {
    console.log('Capturing live tracking (desktop)...');
    const contextDesktop = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    });
    await freezeTelemetry(contextDesktop);
    const pageDesktop = await contextDesktop.newPage();
    await pageDesktop.goto(`${BASE_URL}/share/${token}`, { waitUntil: 'load' });
    await waitForMap(pageDesktop);
    await pageDesktop.screenshot({
      path: path.join(OUTPUT_DIR, 'tracking-desktop.png'),
      fullPage: false,
      timeout: SHOT_TIMEOUT,
    });
    await contextDesktop.close();

    // B. Tracking Mobile
    console.log('Capturing live tracking (mobile)...');
    const contextMobile = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await freezeTelemetry(contextMobile);
    const pageMobile = await contextMobile.newPage();
    await pageMobile.goto(`${BASE_URL}/share/${token}`, { waitUntil: 'load' });
    await waitForMap(pageMobile);
    await pageMobile.screenshot({
      path: path.join(OUTPUT_DIR, 'tracking-mobile.png'),
      fullPage: false,
      timeout: SHOT_TIMEOUT,
    });
    await contextMobile.close();
  }

  // C. Admin Desktop
  console.log('Capturing admin dashboard (desktop)...');
  const contextAdminDesktop = await browser.newContext({
    viewport: { width: 1280, height: 950 },
    deviceScaleFactor: 2,
  });
  await contextAdminDesktop.addCookies([
    {
      name: 'teslamap_session',
      value: sessionCookie,
      domain: cookieDomain,
      path: '/',
    },
  ]);
  await freezeTelemetry(contextAdminDesktop);
  const pageAdminDesktop = await contextAdminDesktop.newPage();
  await pageAdminDesktop.goto(`${BASE_URL}/admin`, { waitUntil: 'load' });
  await waitForPreview(pageAdminDesktop);
  await pageAdminDesktop.screenshot({
    path: path.join(OUTPUT_DIR, 'admin-desktop.png'),
    fullPage: false,
    timeout: SHOT_TIMEOUT,
  });
  await contextAdminDesktop.close();

  // D. Admin Mobile
  console.log('Capturing admin dashboard (mobile)...');
  const contextAdminMobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  await contextAdminMobile.addCookies([
    {
      name: 'teslamap_session',
      value: sessionCookie,
      domain: cookieDomain,
      path: '/',
    },
  ]);
  await freezeTelemetry(contextAdminMobile);
  const pageAdminMobile = await contextAdminMobile.newPage();
  await pageAdminMobile.goto(`${BASE_URL}/admin`, { waitUntil: 'load' });
  await waitForPreview(pageAdminMobile);
  await pageAdminMobile.screenshot({
    path: path.join(OUTPUT_DIR, 'admin-mobile.png'),
    fullPage: false,
    timeout: SHOT_TIMEOUT,
  });
  await contextAdminMobile.close();

  await browser.close();
  console.log('All screenshots captured successfully in docs/screenshots/!');
}

main().catch((err) => {
  console.error('Screenshot capture failed:', err);
  process.exit(1);
});
