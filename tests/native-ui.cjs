const { chromium } = require('playwright');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const net = require('node:net');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createFixture } = require('./fixture.cjs');
const { configureHome, assertRestoredHome, checkEditingAndReset } = require('./home-appearance.cjs');
const { checkMcp } = require('./mcp-native.cjs');
const { checkClipboard } = require('./native-clipboard.cjs');

async function freePort() {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
(async () => {
  const root = path.resolve('test-results/native'); await fs.mkdir(root, { recursive: true });
  const run = await fs.mkdtemp(path.join(root, 'run-'));
  const settings = path.join(run, 'settings'); await fs.mkdir(settings);
  await fs.writeFile(path.join(run, 'remote.txt'), 'SFTP 네이티브 UI 검증');
  const fixture = await createFixture(run);
  const line = Buffer.from('load 0123456789abcdef 0123456789abcdef 0123456789abcdef 0123456789abcdef\r\n');
  const payload = Buffer.concat(Array.from({ length: Math.ceil(2 * 1024 * 1024 / line.length) }, () => line));
  const load = await createFixture(run, { onShell(channel) {
    channel.on('data', async () => {
      for (let offset = 0; offset < payload.length; offset += 1024) if (!channel.write(payload.subarray(offset, offset + 1024))) await once(channel, 'drain');
      channel.write('\r\nPERFORMANCE_OUTPUT_COMPLETE\r\n');
    });
  } });
  const knownHosts = Object.fromEntries([fixture, load].map(server => [JSON.stringify(['127.0.0.1', server.port]), server.fingerprint]));
  await fs.writeFile(path.join(settings, 'settings.json'), JSON.stringify({ version: 1, profiles: [], knownHosts, 'ai-startup': { enabled: false, approveAllSends: false, shareAllOutput: false } }));
  const report = { startupMs: [], shutdownMs: [], uiClickMs: [], output: {}, checks: [] };
  try {
    for (let index = 0; index < 3; index++) {
      const port = await freePort(); const started = performance.now();
      const appExe = process.env.DALBEAR_NATIVE_EXE || path.resolve('release/native-win-x64/dalbearXterm.exe');
      const child = spawn(appExe, [], { env: { ...process.env, DALBEAR_TEST_DATA: settings, DALBEAR_TEST_CDP_PORT: String(port) }, stdio: 'ignore' });
      const exited = once(child, 'exit'); let browser; let page;
      try {
        const endpoint = `http://127.0.0.1:${port}`;
        while (true) {
          if (child.exitCode !== null) throw new Error(`앱 조기 종료: ${child.exitCode}`);
          try { const response = await fetch(`${endpoint}/json/version`); if (response.ok) break; } catch {}
          if (performance.now() - started > 20000) throw new Error('네이티브 앱 시작 시간 초과');
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        browser = await chromium.connectOverCDP(endpoint);
        while (!page) {
          page = browser.contexts().flatMap(context => context.pages()).find(page => page.url().includes('app.dalbear.invalid'));
          if (performance.now() - started > 20000) throw new Error('앱 화면 로드 시간 초과');
          if (!page) await new Promise(resolve => setTimeout(resolve, 25));
        }
        const errors = []; page.on('pageerror', error => errors.push(error.message));
        await page.waitForSelector('.home-brand', { state: index === 1 ? 'attached' : 'visible' });
        await page.waitForFunction(() => document.querySelector('#profiles .profile-empty'));
        await page.waitForFunction(() => document.querySelector('#ports .port, #ports .profile-empty'));
        if (await page.locator('#tools-toggle').getAttribute('aria-expanded') === 'false') await page.locator('#tools-toggle').click();
        report.startupMs.push(performance.now() - started);
        console.log(JSON.stringify({ launch: index + 1, startupMs: report.startupMs.at(-1) }));
        if (index === 0) await configureHome(page, run, root); else await assertRestoredHome(page);
        assert.equal(await page.locator('#theme-select').inputValue(), index === 1 ? 'dark' : 'light', '재실행한 앱은 저장된 테마를 복원해야 합니다.');
        async function selectTheme(theme) {
          await page.locator('#theme-select').selectOption(theme);
          await page.waitForFunction(theme => document.documentElement.dataset.theme === theme && !document.querySelector('#theme-select').disabled, theme);
          assert.equal(await page.evaluate(() => window.terminal.theme()), theme);
          assert.equal(JSON.parse(await fs.readFile(path.join(settings, 'settings.json'), 'utf8')).theme, theme);
        }
        if (index === 0) {
          await selectTheme('dark'); await page.screenshot({ path: path.join(root, 'theme-dark-home.png') });
          const addTab = page.locator('#tab-add');
          await addTab.click();
          await page.locator('#new-session-dialog').waitFor({ state: 'visible' });
          await page.keyboard.press('Escape');
          await page.locator('#new-session-dialog').waitFor({ state: 'hidden' });
          assert.equal(await page.locator('.tab').count(), 0);
          for (const kind of ['serial', 'ssh']) {
            await addTab.click();
            await page.locator(`#new-session-${kind}`).click();
            await page.locator('#connection-dialog').waitFor({ state: 'visible' });
            assert.equal(await page.locator('#connection-kind').inputValue(), kind);
            if (kind === 'ssh') await page.screenshot({ path: path.join(root, 'theme-dark-connection.png') });
            await page.locator('#dialog-close').click();
          }
          await addTab.click();
          await page.locator('#new-session-local').click();
          await page.waitForFunction(() => document.querySelector('#session-count').textContent.includes('1'));
          assert.deepEqual(await page.locator('.tab-name').allTextContents(), ['로컬 PowerShell']);
          assert.equal(await page.locator('.xterm-rows').evaluate(node => getComputedStyle(node).color), 'rgb(220, 229, 239)', '다크 테마에서 새로 연 터미널도 같은 팔레트를 사용해야 합니다.');
          await page.locator('.tab').first().press('F2');
          await page.locator('.tab-rename').fill('작업 공간 첫 탭');
          await page.locator('.tab-rename').press('Enter');
          await page.locator('#new-local').click();
          await page.waitForFunction(() => document.querySelectorAll('.tab').length === 2);
          const visiblePanes = page.locator('.session-pane:not([hidden])');
          const chooseSplit = async count => {
            await page.locator('#split').click();
            await page.locator(`#split-menu [data-panes="${count}"]`).click();
            await page.locator(`#workspace[data-pane-count="${count}"]`).waitFor();
            assert.equal(await visiblePanes.count(), count);
            const positions = await visiblePanes.evaluateAll(panes => panes.map(pane => { const { x, y } = pane.getBoundingClientRect(); return x + ':' + y; }));
            assert.equal(new Set(positions).size, count);
          };
          await chooseSplit(2);
          const grip = page.locator('.grip-x');
          const bounds = await grip.boundingBox();
          await page.mouse.move(bounds.x + 3, bounds.y + 80);
          await page.mouse.down(); await page.mouse.move(bounds.x + 100, bounds.y + 80); await page.mouse.up();
          assert.ok((await grip.boundingBox()).x > bounds.x + 60);
          await grip.dblclick();
          await page.locator('#zen').click();
          assert.equal(await page.locator('.app-header').isVisible(), false);
          const caption = await page.locator('.zen-drag').boundingBox();
          assert.ok(caption && (await grip.boundingBox()).y >= caption.y + caption.height);
          assert.equal(await page.evaluate(() => document.elementFromPoint(innerWidth / 2, 6)?.className), 'zen-drag');
          await page.keyboard.press('Escape');
          await page.locator('#notifications').click();
          await page.locator('#update-state').waitFor();
          await page.keyboard.press('Escape');
          const popId = await page.locator('.tab.active').getAttribute('data-session-id');
          const popPane = await page.locator('.session-pane[data-session-id="' + popId + '"]').elementHandle();
          await page.locator('#pop-terminal').click();
          await page.waitForFunction(() => document.querySelector('#pop-terminal').textContent === '↙', null, { timeout: 5000 });
          assert.equal(await visiblePanes.count(), 1);
          const popState = await popPane.evaluate(n => ({ visible: n.clientWidth, url: n.ownerDocument.URL, title: n.ownerDocument.title, display: getComputedStyle(n).display }));
          await page.waitForFunction(n=>n.ownerDocument.querySelectorAll('.pop-caption .window-actions button').length===3,popPane,{timeout:5000});
          assert.equal(await popPane.evaluate(n=>n.ownerDocument.querySelector('.pop-caption').offsetHeight),30);
          const widthBefore=await popPane.evaluate(n=>n.ownerDocument.documentElement.clientWidth);
          await popPane.evaluate(n=>n.ownerDocument.getElementById('window-max').click());
          await page.waitForFunction(({n,w})=>n.ownerDocument.documentElement.clientWidth!==w,{n:popPane,w:widthBefore},{timeout:5000});
          await popPane.evaluate(n=>n.ownerDocument.getElementById('window-max').click());
          await page.waitForFunction(({n,w})=>n.ownerDocument.documentElement.clientWidth===w,{n:popPane,w:widthBefore},{timeout:5000});
          assert.ok(popState.visible > 100 && popState.display === 'flex', JSON.stringify(popState));
          await popPane.evaluate(n => {
            n.querySelector('.session-toolbar button[title*="송신"]')?.click();
            n.querySelector('.sendbar input').value = "Write-Output ('POP' + 'UP_OK')";
            n.querySelector('.sendbar button').click();
          });
          await page.waitForFunction(n => n.querySelector('.xterm-rows').textContent.includes('POPUP_OK'), popPane, { timeout: 5000 });
          await page.locator('#pop-terminal').click();
          await page.waitForFunction(() => document.querySelector('#pop-terminal').textContent === '↗', null, { timeout: 5000 });
          assert.equal(await visiblePanes.count(), 2);
          for (const count of [3, 4]) {
            await page.locator('#new-local').click();
            await page.waitForFunction(count => document.querySelectorAll('.tab').length === count, count);
            await chooseSplit(count);
          }
          const paneIds = async () => visiblePanes.evaluateAll(panes => panes.sort((a, b) => a.style.gridArea.localeCompare(b.style.gridArea)).map(pane => pane.dataset.sessionId));
          const before = await paneIds();
          await visiblePanes.locator('.details').first().dragTo(visiblePanes.locator('.terminal-wrap').last());
          const after = await paneIds();
          assert.notDeepEqual(after, before);
          assert.deepEqual([...after].sort(), [...before].sort());
          const tabOrder = await page.locator('.tab').evaluateAll(tabs => tabs.map(tab => tab.dataset.sessionId));
          report.splitOrder = after.map(id => tabOrder.indexOf(id));
          await page.locator('#show-sessions').click();
          await page.locator('#workspaces-open').click();
          await page.locator('#auto-resume').check();
          await page.locator('#workspace-name').fill('재실행 배치 검증');
          await page.locator('#workspace-save').click();
          await page.locator('#workspaces-list option').filter({ hasText: '재실행 배치 검증' }).waitFor({ state: 'attached' });
          await page.locator('#workspaces-close').click();
          await page.locator('#ai-toggle').click();
          await page.locator('#ai-startup-open').click();
          await page.locator('#ai-startup-dialog').waitFor({ state: 'visible' });
          assert.equal(await page.locator('#ai-startup-enable').isChecked(), false);
          assert.equal(await page.locator('#ai-startup-actions').count(), 1);
          assert.equal(await page.locator('#ai-startup-actions').isChecked(), false);
          assert.equal(await page.locator('#ai-startup-actions').isDisabled(), true);
          await page.locator('#ai-startup-enable').check();
          await page.locator('#ai-startup-actions').check();
          await page.locator('#ai-startup-sends').check();
          await page.locator('#ai-startup-output').check();
          await page.locator('#ai-startup-save').click();
          await page.locator('#ai-startup-dialog').waitFor({ state: 'hidden' });
          assert.equal(await page.locator('#ai-power').textContent(), 'MCP 켜기');
          report.legacySplitOrder = await page.evaluate(async () => {
            const saved = (await window.terminal.workspaces()).find(workspace => workspace.name === '재실행 배치 검증');
            const { panes, ...legacy } = saved;
            await window.terminal.saveWorkspace({ ...legacy, id: crypto.randomUUID(), name: '이전 분할 배치' });
            return legacy.secondaryFirst ? [legacy.secondary, legacy.active] : [legacy.active, legacy.secondary];
          });
        } else if (index === 1) {
          await page.locator('#workspace[data-pane-count="4"]').waitFor({ timeout: 10000 });
          assert.equal(await page.locator('.tab').count(), 4);
          await selectTheme('light');
          if (await page.locator('#show-sessions').getAttribute('aria-expanded') === 'false') await page.locator('#show-sessions').click();
          await page.locator('#workspaces-open').click();
          await page.locator('#auto-resume').uncheck();
          await page.locator('#workspaces-list').selectOption({ label: '재실행 배치 검증' });
          await page.locator('#workspace-open-saved').click();
          await page.locator('#workspace[data-pane-count="4"]').waitFor();
          assert.deepEqual(await page.locator('.tab-name').allTextContents(), ['작업 공간 첫 탭', '로컬 PowerShell', '로컬 PowerShell', '로컬 PowerShell']);
          const order = await page.evaluate(() => {
            const tabs = [...document.querySelectorAll('.tab')].map(tab => tab.dataset.sessionId);
            return [...document.querySelectorAll('.session-pane:not([hidden])')]
              .sort((a, b) => a.style.gridArea.localeCompare(b.style.gridArea))
              .map(pane => tabs.indexOf(pane.dataset.sessionId));
          });
          assert.deepEqual(order, report.splitOrder);
          assert.equal(await page.locator('.tab.active .tab-name').textContent(), '로컬 PowerShell');
          await page.locator('.tab.active').getByRole('button', { name: '세션 닫기' }).click();
          await page.locator('#workspace[data-pane-count="3"]').waitFor();
          if (await page.locator('#show-sessions').getAttribute('aria-expanded') === 'false') await page.locator('#show-sessions').click();
          await page.locator('#workspaces-open').click();
          await page.locator('#workspaces-list').selectOption({ label: '이전 분할 배치' });
          await page.locator('#workspace-open-saved').click();
          await page.locator('#workspace[data-pane-count="2"]').waitFor();
          const legacyOrder = await page.evaluate(() => {
            const tabs = [...document.querySelectorAll('.tab')].map(tab => tab.dataset.sessionId);
            return [...document.querySelectorAll('.session-pane:not([hidden])')]
              .sort((a, b) => a.style.gridArea.localeCompare(b.style.gridArea))
              .map(pane => tabs.indexOf(pane.dataset.sessionId));
          });
          assert.deepEqual(legacyOrder, report.legacySplitOrder);
          await page.locator('#ai-toggle').click();
          await page.locator('#ai-approve-all[aria-pressed="true"]').waitFor();
          await page.locator('#ai-approve-actions[aria-pressed="true"]').waitFor();
          await page.locator('#ai-watch-all[aria-pressed="true"]').waitFor();
          await page.locator('#ai-startup-open').click();
          await page.locator('#ai-startup-dialog').waitFor({ state: 'visible' });
          assert.equal(await page.locator('#ai-startup-enable').isChecked(), true);
          assert.equal(await page.locator('#ai-startup-actions').isChecked(), true);
          await page.locator('#ai-startup-enable').uncheck();
          assert.equal(await page.locator('#ai-startup-actions').isDisabled(), true);
          await page.locator('#ai-startup-save').click();
          await page.locator('#ai-startup-dialog').waitFor({ state: 'hidden' });
        }
        for (let click = 0; click < 3; click++) {
          const start = performance.now(); await page.locator('#new-ssh').click(); await page.waitForFunction(() => document.querySelector('#connection-dialog').open);
          report.uiClickMs.push(performance.now() - start); await page.locator('#dialog-close').click();
        }
        if (index < 2) continue;
        await checkEditingAndReset(page);
        assert.equal(await page.evaluate(() => typeof require), 'undefined'); assert.equal(await page.evaluate(() => typeof process), 'undefined');
        await page.screenshot({ path: path.join(root, '01-workspace.png') });
        await page.locator('#new-serial').click(); await page.locator('#session-name').fill('네이티브 시리얼 저장');
        // This checks profile storage only, without opening a physical port.
        await page.locator('#serial-port').evaluate(select => {
          if (!select.querySelector('option[value="COM3"]')) select.add(new Option('COM3 (test)', 'COM3'));
        });
        await page.locator('#serial-port').selectOption('COM3');
        await page.locator('#save-only').click();
        await page.waitForSelector('#connection-dialog:not([open])', { state: 'attached' });
        assert.ok((await page.evaluate(() => window.terminal.profiles())).some(profile => profile.name === '네이티브 시리얼 저장'));
        await page.evaluate(() => { window.__received = ''; window.terminal.onEvent(event => { if (event.type === 'data') window.__received += new TextDecoder().decode(event.bytes); }); });
        async function connect(server, name) {
          await page.locator('#new-ssh').click(); await page.locator('#session-name').fill(name); await page.locator('#ssh-host').fill('127.0.0.1'); await page.locator('#ssh-port').fill(String(server.port)); await page.locator('#ssh-user').fill('tester'); await page.locator('#ssh-auth').selectOption('password'); await page.locator('#ssh-password').fill('test-fixture-password'); await page.locator('#connect-button').click();
          await page.waitForSelector('#connection-dialog:not([open])', { state: 'attached' });
          await page.waitForFunction(() => [...document.querySelectorAll('.session-pane:not([hidden]) .session-message')].some(message => message.textContent === '연결됨'));
        }
        await connect(fixture, '네이티브 SSH 검증');
        const densityDirectory = path.resolve('test-results/density'); await fs.mkdir(densityDirectory, { recursive: true });
        const label = process.env.DALBEAR_DENSITY_LABEL || 'after';
        const density = await page.evaluate(() => {
          const rect = selector => { const box = document.querySelector(selector).getBoundingClientRect(); return { width: box.width, height: box.height }; };
          const terminal = rect('.terminal-wrap');
          return { viewport: { width: innerWidth, height: innerHeight }, header: rect('.app-header'), sidebar: rect('.sidebar'), terminal, terminalArea: terminal.width * terminal.height, rows: document.querySelector('.xterm-rows').childElementCount, fontSize: getComputedStyle(document.querySelector('.xterm-rows')).fontSize };
        });
        await fs.writeFile(path.join(densityDirectory, `${label}.json`), JSON.stringify(density, null, 2));
        await page.screenshot({ path: path.join(densityDirectory, `${label}.png`) });
        assert.equal(await page.locator('.sendbar').isVisible(), false);
        assert.equal(await page.locator('#show-sessions').getAttribute('aria-expanded'), 'false');
        await page.locator('#show-sessions').click(); assert.equal(await page.locator('#show-sessions').getAttribute('aria-expanded'), 'true');
        assert.ok(await page.locator('#profiles').isVisible()); await page.locator('#show-sessions').click();
        await page.locator('.session-toolbar').getByRole('button', { name: '송신', exact: true }).click();
        await page.locator('.sendbar input').fill('DALBEAR_NATIVE_SSH_OK'); await page.locator('.sendbar button').click();
        await page.waitForFunction(() => window.__received.includes('수신: DALBEAR_NATIVE_SSH_OK'));
        if (process.env.DALBEAR_TEST_CLIPBOARD === '1') await checkClipboard(page, child.pid);
        await checkMcp(page, appExe, settings, root, fixture.port);
        const terminalBackground = await page.locator('.terminal-wrap').evaluate(node => getComputedStyle(node).backgroundColor);
        await page.locator('#home-tab').click(); await configureHome(page, run, root);
        assert.ok((await page.locator('#session-count').innerText()).includes('1')); await page.locator('.tab').click();
        assert.equal(await page.locator('.terminal-wrap').evaluate(node => getComputedStyle(node).backgroundColor), terminalBackground);
        await page.locator('.sendbar input').fill('DALBEAR_HOME_SSH_OK'); await page.locator('.sendbar button').click(); await page.waitForFunction(() => window.__received.includes('수신: DALBEAR_HOME_SSH_OK'));
        await page.locator('.session-toolbar').getByRole('button', { name: 'SFTP', exact: true }).click(); await page.waitForSelector('.file-name');
        assert.ok((await page.locator('#file-list').innerText()).includes('remote.txt'));
        await selectTheme('dark'); assert.equal(await page.locator('#files-panel').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(50, 50, 55)');
        await page.screenshot({ path: path.join(root, 'theme-dark-sftp.png') }); await selectTheme('light'); await page.locator('#files-close').click();
        await page.getByRole('button', { name: 'HEX', exact: true }).click(); await page.waitForFunction(() => /^00000000  /.test(document.querySelector('.hex-view').textContent)); await page.getByRole('button', { name: 'HEX', exact: true }).click();
        await page.locator('#new-local').click(); await page.waitForFunction(() => document.querySelector('#session-count').textContent.includes('2'));
        await page.locator('.session-pane:not([hidden]) .session-toolbar').getByRole('button', { name: '송신', exact: true }).click();
        await page.locator('.session-pane:not([hidden]) .sendbar input').fill('Write-Output DALBEAR_NATIVE_PTY_OK'); await page.locator('.session-pane:not([hidden]) .sendbar button').click();
        await page.waitForFunction(() => [...document.querySelectorAll('.xterm-rows')].some(rows => rows.textContent.includes('DALBEAR_NATIVE_PTY_OK')));
        await page.locator('#split').click(); await page.locator('#split-menu [data-panes="2"]').click();
        assert.equal(await page.locator('.session-pane:not([hidden])').count(), 2);
        await page.evaluate(() => { window.__themeTerminals = [...document.querySelectorAll('.xterm')]; });
        for (const theme of ['dark', 'light']) {
          await selectTheme(theme);
          assert.ok(await page.evaluate(theme => {
            const terminals = [...document.querySelectorAll('.xterm')];
            const foreground = theme === 'dark' ? 'rgb(220, 229, 239)' : 'rgb(222, 222, 222)';
            const background = theme === 'dark' ? 'rgb(17, 21, 28)' : 'rgb(25, 26, 28)';
            return terminals.every((terminal, index) => terminal === window.__themeTerminals[index] && getComputedStyle(terminal.querySelector('.xterm-rows')).color === foreground)
              && [...document.querySelectorAll('.terminal-wrap, .hex-view')].every(node => getComputedStyle(node).backgroundColor === background)
              && document.querySelector('#session-count').textContent.includes('2')
              && document.querySelector('#workspace').textContent.includes('DALBEAR_NATIVE_PTY_OK');
          }, theme), '기존·분할 터미널의 색상이 함께 바뀌고 연결·출력 이력을 유지해야 합니다.');
          await page.screenshot({ path: path.join(root, `theme-${theme}-split.png`) });
        }
        await page.locator('.session-pane:not([hidden]) .sendbar input').first().fill('DALBEAR_THEME_SSH_OK'); await page.locator('.session-pane:not([hidden]) .sendbar button').first().click();
        await page.waitForFunction(() => window.__received.includes('수신: DALBEAR_THEME_SSH_OK'));
        const openToggles = page.locator('.session-pane:not([hidden]) .session-toolbar button[aria-pressed="true"]');
        while (await openToggles.count()) await openToggles.first().click();
        await page.setViewportSize({ width: 1024, height: 640 });
        const addTab = page.locator('#tab-add');
        assert.ok(await addTab.evaluate(button => {
          const bar = button.parentElement.getBoundingClientRect();
          const bounds = button.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(button);
          const glyph = text.getBoundingClientRect();
          return bounds.left >= bar.left && bounds.right <= bar.right && bounds.top >= bar.top && bounds.bottom <= bar.bottom
            && glyph.top >= bounds.top && glyph.bottom <= bounds.bottom;
        }), '새 연결 버튼과 + 기호가 탭 바 안에 표시되어야 합니다.');
        assert.ok(await page.evaluate(() => [...document.querySelectorAll('.session-pane:not([hidden])')].every(pane => {
          const bounds = pane.getBoundingClientRect(); const toolbar = pane.querySelector('.session-toolbar');
          return toolbar.getBoundingClientRect().height <= 28 && [...toolbar.querySelectorAll('button')].every(button => button.getBoundingClientRect().right <= bounds.right);
        })), '작은 분할 화면에서도 도구가 잘리거나 두 줄을 차지하면 안 됩니다.');
        await page.screenshot({ path: path.join(root, '03-compact-small.png') });
        await page.setViewportSize(density.viewport);
        await page.screenshot({ path: path.join(root, '02-connected-split.png') }); await page.locator('#split').click();
        await page.locator('#split-menu [data-panes="1"]').click();
        await connect(load, '연속 출력 측정');
        await page.locator('.session-pane:not([hidden]) .session-toolbar').getByRole('button', { name: '송신', exact: true }).click();
        await page.evaluate(() => {
          window.__perf = { bytes: 0, chunks: [], maxTimerDelayMs: 0, last: performance.now() };
          window.__perf.timer = setInterval(() => { const now = performance.now(); window.__perf.maxTimerDelayMs = Math.max(window.__perf.maxTimerDelayMs, now - window.__perf.last - 16); window.__perf.last = now; }, 16);
          window.terminal.onEvent(event => { if (event.type === 'data') { window.__perf.bytes += event.bytes.length; window.__perf.chunks.push(event.bytes); } });
        });
        const outputStart = performance.now();
        await page.locator('.session-pane:not([hidden]) .sendbar input').fill('BENCH'); await page.locator('.session-pane:not([hidden]) .sendbar button').click();
        await page.waitForFunction(() => [...document.querySelectorAll('.xterm-rows')].some(rows => rows.textContent.includes('PERFORMANCE_OUTPUT_COMPLETE')), null, { timeout: 60000 });
        const ms = performance.now() - outputStart;
        report.output = { ms, ...await page.evaluate(async () => {
          clearInterval(window.__perf.timer); const bytes = new Uint8Array(window.__perf.bytes); let offset = 0;
          for (const chunk of window.__perf.chunks) { bytes.set(chunk, offset); offset += chunk.length; }
          const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
          return { bytes: window.__perf.bytes, maxTimerDelayMs: window.__perf.maxTimerDelayMs, hash };
        }) };
        assert.equal(report.output.hash, createHash('sha256').update(payload).update('\r\nPERFORMANCE_OUTPUT_COMPLETE\r\n').digest('hex'));
        await page.locator('#new-serial').click(); await page.locator('#session-name').fill('시리얼 도구 검증');
        await page.locator('#serial-port').evaluate(select => select.add(new Option('시험용 미존재 포트', 'DALBEAR_MISSING_TEST_PORT')));
        await page.locator('#serial-port').selectOption('DALBEAR_MISSING_TEST_PORT'); await page.locator('#save-session').uncheck();
        await page.locator('#connect-button').click(); await page.waitForSelector('.session-pane:not([hidden]) .session-message.error');
        assert.ok(await page.locator('.session-pane:not([hidden]) .sendbar').isVisible());
        assert.equal(await page.locator('.session-pane:not([hidden]) .signals').isVisible(), false);
        await page.locator('.session-pane:not([hidden])').getByRole('button', { name: '신호', exact: true }).click();
        assert.ok(await page.locator('.session-pane:not([hidden]) .signals').isVisible());
        await page.locator('.session-pane:not([hidden])').getByRole('button', { name: '신호', exact: true }).click();
        assert.equal(await page.locator('.session-pane:not([hidden]) .signals').isVisible(), false);
        const startupScript = path.resolve(root, "로컬 테스트 & '환경'.ps1");
        await fs.writeFile(startupScript, "$env:DALBEAR_LOCAL_TEST = 'profile'\r\nif ([Console]::OutputEncoding.CodePage -eq 65001 -and $env:DX_BOARD -eq 'esp32' -and (Split-Path -Leaf $PWD) -eq 'native') { Write-Output 'DALBEAR_STARTUP_PROFILE_OK' }\r\n");
        if (await page.locator('#show-sessions').getAttribute('aria-expanded') === 'false') await page.locator('#show-sessions').click();
        await page.locator('#new-local-profile').click();
        await page.locator('#session-name').fill('로컬 시작 스크립트 검증');
        await page.locator('#local-startup-script').fill(startupScript);
        await page.locator('#local-cwd').fill(root);
        await page.locator('#local-env').fill('DX_BOARD=esp32');
        await page.locator('#save-only').click();
        await page.waitForSelector('#connection-dialog:not([open])', { state: 'attached' });
        await page.locator('#home-tab').click();
        await page.locator('#home-sessions button').filter({ hasText: '로컬 시작 스크립트 검증' }).click();
        await page.locator('.session-pane:not([hidden]) .xterm-rows').getByText('DALBEAR_STARTUP_PROFILE_OK', { exact: true }).waitFor();
        await page.locator('#new-local').click();
        const plain = page.locator('.session-pane:not([hidden])');
        await plain.locator('.xterm-rows').filter({hasText: /PS [A-Z]:.*>/i}).waitFor();
        await plain.getByRole('button', { name: '송신', exact: true }).click();
        await plain.locator('.sendbar input').fill("if (!$env:DALBEAR_LOCAL_TEST) { Write-Output 'DALBEAR_PLAIN_PROFILE_OK' }");
        await plain.locator('.sendbar button').click();
        await plain.locator('.xterm-rows').getByText('DALBEAR_PLAIN_PROFILE_OK', { exact: true }).waitFor();
        const stored = await fs.readFile(path.join(settings, 'settings.json'), 'utf8'); assert.ok(!stored.includes('test-fixture-password'));
        assert.ok(!stored.includes('DX_BOARD=esp32'));
        assert.ok(JSON.parse(stored).profiles.some(profile => profile.protectedEnvironment));
        assert.equal(JSON.parse(stored).profiles.find(profile => profile.name === '로컬 시작 스크립트 검증').startupScript, startupScript);
        assert.deepEqual(errors, []);
        report.checks = ['화면·포트 준비', '렌더러 격리', '세션 저장', 'SSH 송수신', 'SFTP 목록', 'HEX 이력', '로컬 PowerShell', '분할 화면', '패널·송신줄 접기', '작은 창 도구 배치', '시리얼 신호 접기·오류 표시', '2MiB 연속 출력', '비밀번호 미저장'];
        report.checks.push('일반·다크 저장/재실행 복원', '기존·분할 터미널 동시 테마 전환', '테마 전환 후 연결·출력 유지');
        report.checks.push('홈 배경·로고 미리보기/저장/취소/기본값', '원본 이미지 제거 후 재실행 복원', 'PNG/JPG/WebP·손상/용량 검증', '홈 꾸미기 후 SSH·터미널 색상 유지');
        report.checks.push('MCP 탭 목록·IPv4·출력 공유·문자/키/HEX 전송 승인', 'MCP 전체 전송 승인·승인 내역 지우기·재연결 초기화', '저장된 로컬 시작 스크립트 실행과 일반 탭 격리');
        report.checks.push('MCP 고유 ID로 이름이 같은 로컬 탭 전환 및 정확한 대상에 전송');
        report.checks.push('MCP 명령 묶음 순서·한 번 승인·승인 대기 중 새 출력 조회');
        report.checks.push('MCP 현재·새 탭 출력 자동 공유와 개별 선택 복원');
        report.checks.push('앱 조작 전체 승인·전송 및 출력 공유 분리·시작 설정 복원');
        report.checks.push('+ 버튼에서 시리얼·SSH·로컬 PowerShell 선택 및 취소');
        if (process.env.DALBEAR_TEST_CLIPBOARD === '1') report.checks.push('드래그 복사·Windows 클립보드·우클릭/단축키 붙여넣기·여러 줄 취소');
        await fs.writeFile(path.join(root, 'performance.json'), JSON.stringify(report, null, 2));
      } catch (error) { console.error(error); if (page) { await page.screenshot({ path: path.join(root, 'failure.png') }); console.error(await page.locator('body').innerText()); } throw error; }
      finally {
        const shutdownStart = performance.now();
        if (child.exitCode === null) await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${child.pid}).CloseMainWindow()`]);
        await browser?.close();
        let timeout;
        const stopped = await Promise.race([exited.then(() => true), new Promise(resolve => { timeout = setTimeout(() => resolve(false), 5000); })]); clearTimeout(timeout);
        if (!stopped) { child.kill(); throw new Error('정상 종료 시간 초과'); }
        report.shutdownMs.push(performance.now() - shutdownStart);
      }
    }
  } finally { await fixture.close(); await load.close(); }
  await fs.writeFile(path.join(root, 'performance.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
