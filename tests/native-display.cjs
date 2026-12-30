const { chromium } = require('playwright');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createFixture } = require('./fixture.cjs');

// 네이티브 배포본에서 글꼴·하이라이트 설정이 실제로 동작하고 저장되는지 확인한다.
async function freePort() {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
async function openApp(settings) {
  const port = await freePort();
  const child = spawn(process.env.DALBEAR_NATIVE_EXE || path.resolve('release/native-win-x64/dalbearXterm.exe'), [], { env: { ...process.env, DALBEAR_TEST_DATA: settings, DALBEAR_TEST_CDP_PORT: String(port) }, stdio: 'ignore' });
  const endpoint = `http://127.0.0.1:${port}`;
  const start = performance.now();
  while (true) {
    if (child.exitCode !== null) throw new Error(`앱 조기 종료: ${child.exitCode}`);
    try { const response = await fetch(`${endpoint}/json/version`); if (response.ok) break; } catch {}
    if (performance.now() - start > 20000) throw new Error('네이티브 앱 시작 시간 초과');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  const browser = await chromium.connectOverCDP(endpoint);
  let page;
  while (!page) {
    page = browser.contexts().flatMap(context => context.pages()).find(candidate => candidate.url().includes('app.dalbear.invalid'));
    if (!page) await new Promise(resolve => setTimeout(resolve, 25));
  }
  return { child, browser, page };
}
(async () => {
  const root = path.resolve('test-results/native-display'); await fs.mkdir(root, { recursive: true });
  const run = await fs.mkdtemp(path.join(root, 'run-'));
  const settings = path.join(run, 'settings'); await fs.mkdir(settings);
  const fixture = await createFixture(run);
  await fs.writeFile(path.join(settings, 'settings.json'), JSON.stringify({ version: 1, profiles: [], knownHosts: { [JSON.stringify(['127.0.0.1', fixture.port])]: fixture.fingerprint } }));
  const errors = [];
  let app;
  try {
    // 1회차: 연결 후 글꼴·하이라이트를 저장한다.
    app = await openApp(settings);
    const page = app.page;
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('.home-brand');
    await page.waitForFunction(() => document.querySelector('#ports .port, #ports .profile-empty'));
    assert.equal(await page.locator('.app-header').isVisible(), false);
    const drag = (x,y,capture) => {
      if (process.env.DALBEAR_TEST_DRAG !== '1') return;
      execFileSync('powershell.exe', ['-NoProfile','-File','tests/window-drag.ps1','-AppId',String(app.child.pid),
        '-X',String(x),'-Y',String(y),...(capture ? ['-Capture',path.join(root,capture)] : [])], { windowsHide:true, stdio:'inherit' });
    };
    const height = await page.evaluate(() => innerHeight);
    drag(420,15,'frame-minimal.png');
    assert.equal(await page.locator('.workspace-bar').evaluate(node => node.offsetHeight), 30);
    await page.locator('#window-max').waitFor();
    const startWidth = await page.evaluate(() => innerWidth);
    await page.locator('#window-max').click();
    await page.waitForFunction(w => innerWidth !== w, startWidth, { timeout: 5000 });
    await page.locator('#window-max').click();
    await page.waitForFunction(w => innerWidth === w, startWidth, { timeout: 5000 });
    await page.screenshot({ path: path.join(root, 'minimal-home.png') });
    const captureSheet = async (page,selector,name)=>{
      const sheet=page.locator(selector);
      await sheet.waitFor();
      const info=await sheet.evaluate(el=>{
        const close=el.querySelector('.dialog-heading > .icon-button,#dx-close');
        return {radius:getComputedStyle(el).borderRadius,left:close.getBoundingClientRect().left-el.getBoundingClientRect().left,overflow:el.scrollWidth-el.clientWidth};
      });
      assert.equal(info.radius,'16px');assert.ok(info.left<25 && info.overflow<=1,JSON.stringify(info));
      await sheet.screenshot({path:path.join(root,name+'.png')});
    };
    await page.locator('#tab-add').click();
    await captureSheet(page,'#new-session-dialog','new-session');
    await page.locator('#new-session-dialog .icon-button').click();
    await page.locator('#empty-palette').click();
    await page.locator('#command-palette-filter').fill('>사이드바');
    await page.locator('#command-palette-filter').press('Enter');
    assert.ok(await page.locator('#profiles').isVisible());
    await page.locator('#side-toggle').click();
    await page.locator('#tools-toggle').click();
    await page.waitForFunction(h => innerHeight < h, height, { timeout: 5000 });
    console.log('Native menu height (px):', height - await page.evaluate(() => innerHeight));
    const menuHeight = height - await page.evaluate(() => innerHeight);
    drag(490,Math.floor(menuHeight / 2),'frame-menu.png');
    drag(730,menuHeight + 17);
    drag(420,menuHeight + 53);
    await page.locator('#new-ssh').click();
    await captureSheet(page,'#connection-dialog','connection');
    await page.locator('#session-name').fill('네이티브 표시 검증');
    await page.locator('#ssh-host').fill('127.0.0.1'); await page.locator('#ssh-port').fill(String(fixture.port)); await page.locator('#ssh-user').fill('tester');
    await page.locator('#ssh-auth').selectOption('password'); await page.locator('#ssh-password').fill('test-fixture-password');
    await page.locator('#connect-button').click();
    await page.waitForFunction(() => document.querySelector('.session-message')?.textContent === '연결됨');
    await page.locator('.session-toolbar').getByRole('button', { name: '송신', exact: true }).click();
    await page.locator('.sendbar select').nth(1).selectOption('lf');
    await page.locator('.sendbar input').fill('ERROR_CODE_1');
    await page.locator('.sendbar button[type=submit]').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.xterm-rows')].some(row => row.textContent.includes('ERROR_CODE_1')));
    await page.locator('#open-display-settings').click();
    await page.waitForSelector('#terminal-settings-dialog[open]');
    await captureSheet(page,'#terminal-settings-dialog','settings');
    await page.waitForFunction(() => document.getElementById('display-size').value !== '');
    await page.locator('#display-size').fill('20');
    await page.locator('#display-padding').fill('9');
    await page.locator('#display-budget').selectOption('16');
    await page.locator('#highlight-pattern').fill('ERROR');
    await page.locator('#highlight-color').fill('#ff6b6b');
    await page.locator('#highlight-apply').click();
    await page.locator('#terminal-settings-save').click();
    await page.waitForFunction(() => !document.getElementById('terminal-settings-dialog').open);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.xterm-rows')).fontSize === '20px');
    await page.waitForFunction(() => [...document.querySelectorAll('.xterm-rows span')].some(span => getComputedStyle(span).color === 'rgb(255, 107, 107)'), null, { timeout: 10000 });
    await page.screenshot({ path: path.join(root, 'native-highlight.png') });
    const message = 'ERROR ' + 'x'.repeat(350) + ' 한글끝';
    await page.locator('.sendbar input').fill('ERROR_C');
    await page.locator('.sendbar input').press('ArrowRight');
    assert.equal(await page.locator('.sendbar input').inputValue(),'ERROR_CODE_1');
    await page.locator('.sendbar input').fill(message);
    await page.locator('.sendbar button[type=submit]').click();
    await page.getByRole('button', { name: '실시간 로그 필터' }).click();
    await page.getByLabel('로그 필터 검색').fill('한글끝');
    const hit = page.locator('.log-filter-results button[data-kind="error"]').filter({ hasText: '한글끝' });
    await hit.waitFor({ timeout: 10000 });
    assert.ok((await hit.textContent()).includes(message));
    await hit.click();
    await page.waitForSelector('.xterm-selection div');
    assert.deepEqual(errors, []);
    app.browser.close(); app.child.kill(); await once(app.child, 'exit').catch(() => undefined);

    // 2회차: 저장된 설정이 복원된다.
    app = await openApp(settings);
    const restarted = app.page;
    const restartedErrors = []; restarted.on('pageerror', error => restartedErrors.push(error.message));
    await restarted.waitForSelector('.home-brand');
    await restarted.waitForFunction(() => document.documentElement.style.getPropertyValue('--terminal-padding') !== '');
    assert.equal(await restarted.evaluate(() => window.terminal.display().then(display => display.fontSize)), 20);
    assert.equal(await restarted.evaluate(() => localStorage.getItem('terminal.budget')), '16');
    assert.equal(await restarted.evaluate(() => document.documentElement.style.getPropertyValue('--terminal-padding')), '9px');
    const stored = await restarted.evaluate(() => window.terminal.highlights());
    assert.equal(stored.length, 1);
    assert.equal(stored[0].pattern, 'ERROR');
    assert.deepEqual(restartedErrors, []);
    await restarted.screenshot({ path: path.join(root, 'native-restored.png') });
    assert.equal(await restarted.locator('#tools-toggle').getAttribute('aria-expanded'), 'true');
    await restarted.locator('#tools-toggle').click();
    await restarted.locator('#empty-local').click();
    await restarted.waitForFunction(() => [...document.querySelectorAll('.session-pane:not([hidden]) .xterm-rows')]
      .some(row => row.textContent.includes('PS ')), null, { timeout: 15000 });
    assert.deepEqual(restartedErrors, []);
    assert.equal(await restarted.locator('.session-toolbar').isVisible(), false);
    await restarted.screenshot({ path: path.join(root, 'minimal-terminal.png') });
    await restarted.locator('#ai-toggle').click();
    await restarted.locator('#ai-pages [data-page=monitor]').click();
    await restarted.locator('#ai-remember').waitFor();
    await restarted.locator('#ai-panel').screenshot({path:path.join(root,'monitor.png')});
    await restarted.locator('#ai-startup-open').click();
    await captureSheet(restarted,'#ai-startup-dialog','startup');
    await restarted.locator('#ai-startup-close').click();
    assert.ok(await restarted.locator('#ai-remember').evaluate(box => {
      const label = box.closest('label');
      const range = document.createRange();
      range.selectNodeContents(label.lastChild);
      const text = range.getBoundingClientRect(), rect = box.getBoundingClientRect();
      return rect.width < 24 && rect.right < text.left && Math.abs(rect.top - text.top) < 6;
    }));
    await restarted.locator('#ai-autohide').check();
    await restarted.locator('.terminal-wrap').click();
    await restarted.locator('#ai-panel').waitFor({state:'hidden', timeout:3000});
    await restarted.keyboard.type('Write-Output DX_SUGGEST');
    await restarted.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent.includes('DX_SUGGEST'));
    await restarted.keyboard.press('Enter');
    await restarted.waitForTimeout(600);
    await restarted.keyboard.type('Write-Ou');
    await restarted.locator('.dx-shell-suggestion').filter({hasText:'tput DX_SUGGEST'}).waitFor({timeout:4000});
    await restarted.keyboard.press('ArrowRight');
    await restarted.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent.split('DX_SUGGEST').length>=4,null,{timeout:4000});
    await restarted.keyboard.press('Enter');
    await restarted.locator('#desk-open').click();
    await restarted.getByLabel('목표',{exact:true}).fill('작업실 테스트');
    await restarted.getByText('초안 만들기',{exact:true}).click();
    assert.match(await restarted.locator('#dx-draft').inputValue(),/작업실 테스트/);
    await restarted.screenshot({path:path.join(root,'desk.png')});
    await restarted.locator('#desk nav').getByText('통합 검색').click();
    await restarted.locator('#desk details summary').filter({hasText:'DX_SUGGEST'}).first().waitFor({timeout:4000});
    await restarted.locator('#desk nav').getByText('탭·환경').click();
    await restarted.getByLabel('현재 탭 그룹').fill('DEV');
    await restarted.locator('#desk').getByText('적용',{exact:true}).click();
    assert.match(await restarted.locator('.tab-name').first().textContent(),/DEV/);
    await restarted.locator('#desk nav').getByText('프로세스').click();
    await restarted.getByText('프로세스 새로고침',{exact:true}).click();
    await restarted.locator('#desk section:visible span').filter({hasText:'MB'}).first().waitFor({timeout:5000});
    await restarted.locator('#dx-close').click();
    await restarted.keyboard.press('F11');
    await restarted.locator('.workspace-bar').waitFor({ state: 'hidden' });
    await restarted.keyboard.press('Escape');
    await restarted.locator('.workspace-bar').waitFor();
    await restarted.waitForFunction(h => innerHeight === h, height, { timeout: 5000 });
    assert.equal(await restarted.locator('.terminal-wrap').evaluate(node => node.getBoundingClientRect().top), 30);
    await restarted.locator('#tools-toggle').click();
    await restarted.locator('.session-toolbar').waitFor();
    await restarted.locator('#theme-select').selectOption('dark');
    await restarted.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await restarted.locator('#tools-toggle').click();
    await restarted.screenshot({ path: path.join(root, 'minimal-dark.png') });
    await restarted.locator('#desk-open').click();
    await restarted.locator('#desk nav').getByText('탭·환경').click();
    await captureSheet(restarted,'#desk','desk-dark');
    await restarted.locator('#dx-close').click();
    await restarted.evaluate(()=>{window.backendTest=new Promise(resolve=>window.addEventListener('backend-reset',e=>{if(e.detail)resolve(true);}));});
    const findBackend=()=>Number(execFileSync('powershell.exe',['-NoProfile','-Command',
      "Get-CimInstance Win32_Process -Filter \"ParentProcessId="+app.child.pid+" AND Name='dalbear-backend.exe'\" | Select-Object -ExpandProperty ProcessId"],{encoding:'utf8',windowsHide:true}).trim());
    const old=findBackend();assert.ok(old>0);process.kill(old);
    await restarted.locator('.session-message').filter({hasText:'출력 보존'}).waitFor({timeout:6000});
    await restarted.evaluate(()=>Promise.race([window.backendTest,new Promise((_,reject)=>setTimeout(()=>reject(Error('restart timeout')),6000))]));
    const replacement=findBackend();assert.ok(replacement>0 && replacement!==old);
    assert.match(await restarted.locator('.xterm-rows').first().textContent(),/DX_SUGGEST/);
    await restarted.locator('#new-local').evaluate(el=>el.click());
    await restarted.locator('.session-pane:not([hidden]) .session-message').filter({hasText:'연결됨'}).waitFor({state:'attached',timeout:8000});
    assert.deepEqual(restartedErrors, []);
    console.log(JSON.stringify({ passed: true, checks: ['미니멀 홈·사이드바', '도구 표시 복원', '글꼴·하이라이트', '긴 로그 검색', '집중 모드', '다크 테마', '페이지 오류 없음'], screenshots: root }, null, 2));
  } finally {
    if (app) { try { await app.browser.close(); } catch {} try { app.child.kill(); } catch {} }
    await fixture.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
