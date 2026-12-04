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
    const sendId = await card.getAttribute('data-request-id');
    assert.equal(await page.evaluate(id => window.terminal.ai.claim(id, true), sendId), false);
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
    const pending = request('set_theme', { value: before }); await card.waitFor();
    await page.screenshot({ path: path.join(screenshots, 'ai-workspace.png') });
    await card.getByRole('button', { name: '거절' }).click(); await pending;
    await page.locator('#ai-clear').click(); await page.locator('#ai-shared').waitFor({ state: 'hidden' });
    assert.match((await result(call('read_shared_output'))).message, /없습니다/);

    const read = request('read_output', { target: label });
    await card.waitFor();
    assert.match(await card.locator('pre').innerText(), /DALBEAR_MCP_SEND_OK/);
    await card.getByRole('button', { name: '승인하고 공유' }).click();
    assert.match((await result(read)).output, /DALBEAR_MCP_SEND_OK/);
    const deniedRead = request('read_output', { target: label });
    await card.getByRole('button', { name: '거절' }).click();
    const deniedReply = await result(deniedRead);
    assert.equal(deniedReply.accepted, false);
    assert.equal(deniedReply.output, undefined);

    const hexSent = request('send_hex', { target: label, value: '44 41 4c 42 45 41 52 5f 48 45 58' });
    await card.getByRole('button', { name: '승인하고 전송' }).click();
    assert.equal((await result(hexSent)).accepted, true);
    await page.waitForFunction(() => window.__received.includes('수신: DALBEAR_HEX'));
    const keySent = request('send_key', { target: label, value: 'enter' });
    await card.getByRole('button', { name: '승인하고 전송' }).click();
    assert.equal((await result(keySent)).accepted, true);
    await page.waitForFunction(() => window.__received.includes('수신: \r'));

    assert.equal((await result(request('home'))).accepted, true);
    await page.locator('#empty').waitFor();
    assert.equal((await result(request('switch_tab', { target: label }))).accepted, true);
    assert.equal(await page.locator('#empty').isVisible(), false);
    assert.equal((await request('show_local_ipv4', { value: 'unexpected' })).isError, true);
    const ipv4Tab = page.locator('.tab').filter({ hasText: '로컬 IPv4' });
    assert.equal(await ipv4Tab.count(), 0);
    assert.equal((await result(request('show_local_ipv4'))).accepted, true);
    const ipv4Rows = page.locator('.session-pane:not([hidden]) .xterm-rows');
    await ipv4Rows.getByText('Local IPv4', { exact: true }).waitFor();
    await page.waitForFunction(() => {
      const text = document.querySelector('.session-pane:not([hidden]) .xterm-rows')?.innerText ?? '';
      return /\b(?:\d{1,3}\.){3}\d{1,3}\b|No active interface with an IPv4 default gateway/.test(text);
    });
    const tabs = JSON.parse((await result(request('list_tabs'))).output);
    assert.deepEqual(tabs.map(({ name, kind }) => [name, kind]), [[label, 'ssh'], ['로컬 IPv4', 'local']]);
    assert.equal(await card.count(), 0);
    assert.match(await page.locator('#ai-history').innerText(), /즉시 실행 · 로컬 IPv4 확인/);
    await ipv4Tab.getByRole('button', { name: /닫기/ }).click();
    await page.locator('#ai-power').click(); await page.locator('#ai-sharing').waitFor({ state: 'hidden' });
    assert.equal((await request('show_local_ipv4')).isError, true);
    await page.locator('#ai-close').click();
  } finally { await client.close(); }
}
module.exports = { checkMcp };
