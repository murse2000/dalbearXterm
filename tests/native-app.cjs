const { chromium } = require('playwright');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');

async function freePort() {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
async function openApp(settings) {
  const port = await freePort();
  const child = spawn(process.env.DALBEAR_NATIVE_EXE || path.resolve('release/native-win-x64/dalbearXterm.exe'), [], { env: { ...process.env, DALBEAR_TEST_DATA: settings, DALBEAR_TEST_CDP_PORT: String(port) }, stdio: 'ignore' });
  const endpoint = `http://127.0.0.1:${port}`;
  const deadline = performance.now() + 20000;
  let browser;
  async function retry() {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('Native app exited during startup');
    if (performance.now() > deadline) throw new Error('Timed out opening the native test window');
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  try {
    await once(child, 'spawn');
    while (true) {
      try {
        const response = await fetch(endpoint + '/json/version', { signal: AbortSignal.timeout(1500) });
        if (response.ok) break;
      } catch { /* WebView2 is still starting. */ }
      await retry();
    }
    browser = await chromium.connectOverCDP(endpoint, { timeout: 10000 });
    while (true) {
      const page = browser.contexts().flatMap(context => context.pages())
        .find(candidate => candidate.url().startsWith('https://app.dalbear.invalid/'));
      if (page) return { child, browser, page };
      await retry();
    }
  } catch (error) {
    await browser?.close().catch(() => {});
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
    throw error;
  }
}
module.exports = { openApp };
