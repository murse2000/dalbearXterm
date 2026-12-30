const { openApp } = require('./native-app.cjs');
const { createFixture } = require('./fixture.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');

// The application's real SSH transport, with deterministic, non-sensitive demo output.
function demo(channel, index) {
  const green = '\x1b[38;5;78m', blue = '\x1b[38;5;75m', amber = '\x1b[38;5;215m', reset = '\x1b[0m';
  const prompt = green + (index ? 'dev@edge' : 'dev@build') + reset + ':' + blue + '~/firmware' + reset + '$ ';
  const rows = index ? [
    prompt + 'tail -f board.log', '',
    blue + '  DEVICE MONITOR' + reset + '     /dev/ttyUSB0   115200 8N1', '',
    '  09:41:03  ' + green + 'BOOT' + reset + '   Initializing board',
    '  09:41:03  INFO   Clock ready         160 MHz',
    '  09:41:03  INFO   I2C bus             400 kHz',
    '  09:41:04  INFO   Sensor              0x48',
    '  09:41:04  ' + green + 'OK  ' + reset + '   Self-test complete', '',
    '  TIME      TEMP       VCC        STATE',
    '  ───────────────────────────────────────',
    ...Array.from({ length: 6 }, (_, i) => '  09:41:1' + i + '  23.' + (i + 1) + ' °C    3.30 V     ' + green + 'ready' + reset),
    '', amber + '  Listening for events…' + reset
  ] : [
    prompt + 'cmake --build build', '',
    blue + '  BUILD' + reset + '    controller / release', '',
    '[ 20%] Building drivers/uart.c',
    '[ 40%] Building drivers/sensor.c',
    '[ 60%] Building src/main.c',
    '[ 80%] Linking controller.elf',
    '[100%] ' + green + 'Built target controller' + reset, '',
    prompt + 'ctest --test-dir build', '',
    '  Test #1: uart_loopback      ' + green + 'Passed' + reset,
    '  Test #2: sensor_read        ' + green + 'Passed' + reset,
    '  Test #3: config_store       ' + green + 'Passed' + reset, '',
    green + '100% tests passed' + reset + ', 0 tests failed out of 3', '', prompt
  ];
  channel.write(rows.join('\r\n'));
  channel.on('data', data => channel.write(data));
}
(async () => {
  const root = path.resolve('test-results/languages');
  await fs.mkdir(root, { recursive: true });
  const settings = await fs.mkdtemp(path.join(root, 'run-'));
  const screens = process.env.DALBEAR_DOCS === '1' ? path.resolve('docs/images') : root;
  await fs.mkdir(screens, { recursive: true });
  const channels = [], errors = [];
  const fixture = await createFixture(settings, { onShell(channel) {
    demo(channel, channels.length);
    channels.push(channel);
  }});
  const knownHosts = { [JSON.stringify(['127.0.0.1', fixture.port])]: fixture.fingerprint };
  await fs.writeFile(path.join(settings, 'settings.json'), JSON.stringify({ version: 1, profiles: [], knownHosts }));
  let app;
  async function stop() {
    if (!app) return;
    await app.browser.close().catch(() => {});
    if (app.child.exitCode === null && app.child.signalCode === null) {
      const exit = once(app.child, 'exit');
      app.child.kill();
      await exit;
    }
    app = null;
  }
  try {
    app = await openApp(settings);
    const page = app.page;
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(7000);
    await page.setViewportSize({ width: 1152, height: 710 });
    await page.waitForFunction(() => document.querySelector('#ports .port, #ports .profile-empty'));
    const click = selector => page.locator(selector).click();
    const language = page.locator('#language-select');
    const shot = async name => {
      await page.mouse.move(4, 6);
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.screenshot({ path: path.join(screens, name + '.png'), animations: 'disabled' });
    };
    assert.equal(await language.inputValue(), 'ko');
    for (const [lang, label] of [['en','New SSH connection'],['ja','新規 SSH 接続'],['zh-CN','新建 SSH 连接'],['ko','새 SSH 연결']]) {
      await language.selectOption(lang);
      assert.equal(await page.locator('html').getAttribute('lang'), lang);
      assert.equal(await page.locator('#empty-ssh').textContent(), label);
      assert.equal(await page.locator('#ai-preset option').nth(1).getAttribute('value'), '기본');
      if (lang === 'ko') {
        await language.blur();
        await shot('home-ko');
      }
      await click('#empty-ssh');
      if (lang !== 'ko') assert.doesNotMatch(await page.locator('#connection-dialog').innerText(), /[가-힣]/);
      if (lang === 'ja') await shot('ssh-ja');
      await click('#dialog-close');
      await click('#desk-open');
      if (lang !== 'ko') assert.doesNotMatch(await page.locator('#desk').innerText(), /[가-힣]/);
      if (lang === 'zh-CN') await shot('workbench-zh');
      await click('#dx-close');
      console.log(lang, label);
    }
    await language.selectOption('en');
    await click('#empty-serial');
    assert.doesNotMatch(await page.locator('#connection-dialog').innerText(), /[가-힣]/);
    await click('#dialog-close');
    for (const label of ['Build', 'Gateway']) {
      await click('#empty-ssh');
      await page.fill('#session-name', label);
      await page.fill('#ssh-host','127.0.0.1');
      await page.fill('#ssh-port', String(fixture.port));
      await page.fill('#ssh-user', 'tester');
      await page.selectOption('#ssh-auth','password');
      await page.fill('#ssh-password','test-fixture-password');
      await click('#connect-button');
      await page.waitForFunction(text => [...document.querySelectorAll('.xterm-rows')].some(el => el.textContent.includes(text)),
        label === 'Build' ? 'uart_loopback' : 'Listening for events');
      if (label === 'Build') await click('#home-tab');
    }
    await click('#tools-toggle');
    await click('#split');
    await click('[data-panes="2"]');
    await page.waitForSelector('#workspace[data-pane-count="2"]');
    await click('#tools-toggle');
    await page.setViewportSize({ width: 1080, height: 460 });
    await page.waitForFunction(() => document.querySelector('.xterm-screen').offsetHeight < 460);
    await shot('terminals-en');
    await page.setViewportSize({ width: 1152, height: 710 });
    channels[0].write('\r\n터미널 설정\r\n');
    await page.waitForFunction(() => document.querySelector('.xterm-rows').textContent.includes('터미널 설정'));
    await click('#home-tab');
    await language.selectOption('ja');
    await page.locator('.tab-name').first().click();
    assert.match(await page.locator('.xterm-rows').first().textContent(), /터미널 설정/);
    assert.equal(channels.length, 2);
    assert.ok(channels.every(channel => !channel.destroyed));
    await click('#tools-toggle');
    assert.doesNotMatch(await page.locator('.session-toolbar').first().innerText(), /[가-힣]/);
    await click('#layout-open');
    assert.doesNotMatch(await page.locator('#dev-layout').innerText(), /[가-힣]/);
    await page.keyboard.press('Escape');
    await click('#open-display-settings');
    assert.doesNotMatch(await page.locator('#terminal-settings-dialog').innerText(), /[가-힣]/);
    await page.keyboard.press('Escape');
    await click('#ai-toggle');
    assert.doesNotMatch(await page.locator('#ai-panel').innerText(), /[가-힣]/);
    await stop();
    app = await openApp(settings);
    await app.page.waitForFunction(() => document.documentElement.lang === 'ja', null, { timeout: 7000 });
    assert.equal(await app.page.locator('#language-select').inputValue(), 'ja');
    assert.deepEqual(errors, []);
    console.log('Live language switch, SSH continuity and persistence passed.');
  } catch (error) {
    console.error(errors);
    throw error;
  } finally {
    await stop();
    await fixture.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
