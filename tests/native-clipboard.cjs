const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

async function checkClipboard(page, pid) {
  const setClipboard = text => page.evaluate(value => window.terminal.clipboardWrite(value), text);
  const visible = page.locator('.session-pane:not([hidden])');
  const output = visible.locator('.xterm-rows > div').filter({ hasText: 'DALBEAR_NATIVE_SSH_OK' }).first();
  const row = await output.boundingBox();
  await page.mouse.move(row.x + 2, row.y + row.height / 2);
  await page.mouse.down();
  await page.mouse.move(row.x + Math.min(row.width - 4, 300), row.y + row.height / 2, { steps: 8 });
  await page.mouse.up();
  const waitForCopy = () => page.waitForFunction(async () => (await window.terminal.clipboardRead()).includes('DALBEAR_NATIVE_SSH_OK'));
  await waitForCopy();
  for (const combo of ['Control+c', 'Control+Shift+c', 'Control+Insert']) {
    await setClipboard('DALBEAR_CLIPBOARD_COPY_CHECK');
    await page.keyboard.press(combo);
    await waitForCopy();
  }

  const terminal = visible.locator('.terminal-host');
  const keyboard = terminal.locator('.xterm-helper-textarea');
  await terminal.click({ position: { x: 10, y: 10 } });
  await page.keyboard.press('Control+c');
  await page.waitForFunction(() => window.__received.includes('수신: \x03'));
  for (const [name, paste] of [
    ['MOUSE', () => terminal.click({ button: 'right', position: { x: 10, y: 10 } })],
    ['CTRL_V', () => keyboard.press('Control+v')],
    ['CTRL_SHIFT_V', () => keyboard.press('Control+Shift+v')],
    ['SHIFT_INSERT', () => keyboard.press('Shift+Insert')]
  ]) {
    const text = 'DALBEAR_CLIPBOARD_' + name;
    await setClipboard(text); await paste();
    await page.waitForFunction(token => window.__received.includes('수신: ' + token), text, { timeout: 6000 });
    assert.equal(await page.evaluate(token => window.__received.split('수신: ' + token).length, text), 2);
  }
  await setClipboard('DALBEAR_CLIPBOARD_CANCEL_1\r\nDALBEAR_CLIPBOARD_CANCEL_2');
  const canceled = page.waitForEvent('dialog', { timeout: 8000 }).then(async dialog => {
    const message = dialog.message();
    await dialog.dismiss();
    return message;
  });
  const [message] = await Promise.all([canceled, keyboard.press('Control+v')]);
  assert.match(message, /여러 줄/);
  assert.ok(!(await page.evaluate(() => window.__received)).includes('DALBEAR_CLIPBOARD_CANCEL_1'));

  await setClipboard('DALBEAR_CLIPBOARD_한글');
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', [
    'Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes',
    '$ae=[System.Windows.Automation.AutomationElement]',
    '$scope=[System.Windows.Automation.TreeScope]::Descendants',
    '$window=$ae::FromHandle((Get-Process -Id ' + pid + ').MainWindowHandle)',
    'function ByName($name){[System.Windows.Automation.PropertyCondition]::new($ae::NameProperty,$name)}',
    '$window.FindFirst($scope,(ByName "터미널")).GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()',
    '$owner=[System.Windows.Automation.PropertyCondition]::new($ae::ProcessIdProperty,' + pid + ')',
    '$ae::RootElement.FindFirst($scope,[System.Windows.Automation.AndCondition]::new($owner,(ByName "클립보드…"))).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()'
  ].join('\n')]);
  const editor = page.locator('#clipboard-text');
  await editor.waitFor();
  assert.equal(await editor.inputValue(), 'DALBEAR_CLIPBOARD_한글');
  await editor.fill('DALBEAR_CLIPBOARD_EDITED');
  await page.locator('#clipboard-copy').click();
  await page.waitForFunction(async () => (await window.terminal.clipboardRead()) === 'DALBEAR_CLIPBOARD_EDITED');
  await page.locator('#clipboard-paste').click();
  await page.waitForFunction(() => window.__received.includes('수신: DALBEAR_CLIPBOARD_EDITED'));
}

module.exports = { checkClipboard };
