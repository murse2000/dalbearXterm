const assert = require('node:assert/strict');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

async function checkMcp(page, appExe, settings, screenshots) {
  const transport = new StdioClientTransport({ command: path.join(path.dirname(appExe), 'dalbear-backend.exe'), args: ['--mcp'], env: { DALBEAR_TEST_DATA: settings } });
  const client = new Client({ name: 'dalbear-mcp-test', version: '1.0.0' });
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const request = (action, args) => call('request_app_action', { action, ...args });
  const result = async promise => JSON.parse((await promise).content[0].text);
  const card = page.locator('#ai-requests .ai-request');
  await client.connect(transport);
  try {
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['read_shared_output', 'request_app_action']);
    assert.equal((await call('read_shared_output')).isError, true);
    await page.locator('#ai-toggle').click(); await page.locator('#ai-power').click();
    await page.locator('#ai-sharing').waitFor();
    assert.match((await result(call('read_shared_output'))).message, /없습니다/);
    const before = await page.locator('#theme-select').inputValue();
    const denied = request('set_theme', { value: before === 'light' ? 'dark' : 'light' });
    await card.getByRole('button', { name: '거절' }).click();
    assert.equal((await result(denied)).accepted, false);
    assert.equal(await page.locator('#theme-select').inputValue(), before);
    const approved = request('set_theme', { value: before === 'light' ? 'dark' : 'light' });
    await card.getByRole('button', { name: '승인' }).click();
    assert.equal((await result(approved)).accepted, true);
    assert.notEqual(await page.locator('#theme-select').inputValue(), before);
    await page.locator('#theme-select').selectOption(before);
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, before);

    const label = '네이티브 SSH 검증';
    const rejectedSend = request('send_text', { target: label, value: 'DALBEAR_MCP_DENIED', eol: 'cr' });
    await card.getByRole('button', { name: '거절' }).click();
    assert.equal((await result(rejectedSend)).accepted, false);
    assert.ok(!(await page.evaluate(() => window.__received)).includes('DALBEAR_MCP_DENIED'));
    const sent = request('send_text', { target: label, value: 'DALBEAR_MCP_SEND_OK', eol: 'cr' });
    await card.getByRole('button', { name: '승인하고 전송' }).click();
    assert.equal((await result(sent)).accepted, true);
    await page.waitForFunction(() => window.__received.includes('수신: DALBEAR_MCP_SEND_OK\r'));
    assert.match(await page.locator('#ai-history').innerText(), /전송 완료[\s\S]+DALBEAR_MCP_SEND_OK/);
    const terminal = page.locator('.session-pane:not([hidden]) .xterm-rows > div').filter({ hasText: 'DALBEAR_MCP_SEND_OK' }).first();
    const row = await terminal.boundingBox();
    await page.mouse.move(row.x + 2, row.y + row.height / 2); await page.mouse.down();
    await page.mouse.move(row.x + Math.min(420, row.width - 4), row.y + row.height / 2, { steps: 8 }); await page.mouse.up();
    await page.locator('#ai-capture').click();
    assert.match(await page.locator('#ai-selection').inputValue(), /DALBEAR_MCP_SEND_OK/);
    await page.locator('#ai-share').click(); await page.locator('#ai-shared').waitFor();
    assert.match((await result(call('read_shared_output'))).text, /DALBEAR_MCP_SEND_OK/);
    const pending = request('show_settings'); await card.waitFor();
    await page.screenshot({ path: path.join(screenshots, 'ai-workspace.png') });
    await card.getByRole('button', { name: '거절' }).click(); await pending;
    await page.locator('#ai-clear').click(); await page.locator('#ai-shared').waitFor({ state: 'hidden' });
    assert.match((await result(call('read_shared_output'))).message, /없습니다/);
    await page.locator('#ai-power').click(); await page.locator('#ai-sharing').waitFor({ state: 'hidden' });
    assert.equal((await call('read_shared_output')).isError, true);
    await page.locator('#ai-close').click();
  } finally { await client.close(); }
}
module.exports = { checkMcp };
