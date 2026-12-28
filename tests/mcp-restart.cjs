const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dalbear-restart-'));
  const current = path.join(root, 'current');
  const env = { ...process.env, DALBEAR_TEST_DATA: path.join(root, 'data') };
  const client = new Client({ name: 'restart-test', version: '1' });
  let app, exited, replies, sequence = 0;
  async function start() {
    await fs.mkdir(current);
    const exe = path.join(current, 'dalbear-backend.exe');
    await fs.copyFile(process.env.DALBEAR_NATIVE_EXE ? path.join(path.dirname(process.env.DALBEAR_NATIVE_EXE), 'dalbear-backend.exe') : 'release/native-win-x64/dalbear-backend.exe', exe);
    app = spawn(exe, [], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
    exited = once(app, 'exit');
    replies = createInterface({ input: app.stdout })[Symbol.asyncIterator]();
    return invoke('mcp-enable');
  }
  async function invoke(action, body = {}) {
    app.stdin.write(JSON.stringify({ kind: 'invoke', action, requestId: ++sequence, body }) + '\n');
    for (;;) {
      const msg = JSON.parse((await replies.next()).value);
      if (msg.kind !== 'reply') continue;
      assert.equal(msg.ok, true, msg.error);
      return msg.value;
    }
  }
  async function stop() {
    app.stdin.end();
    assert.equal((await exited)[0], 0);
    app = null;
  }
  async function registered() {
    for (let i = 0; i < 50; i++) {
      const { clients } = await invoke('mcp-clients');
      if (clients.length) return clients[0].id;
      await delay(100);
    }
    assert.fail('브리지 자동 등록 시간 초과');
  }
  const read = () => client.callTool({ name: 'read_shared_output', arguments: {} });
  try {
    const { command } = await start();
    assert.equal(command, path.join(env.DALBEAR_TEST_DATA, 'mcp', 'dalbear-mcp.exe'));
    const transport = new StdioClientTransport({ command, args: ['--mcp'], env });
    await client.connect(transport);
    const id = await registered();
    await invoke('mcp-share', { title: '첫 앱', text: '교체 전' });
    assert.match((await read()).content[0].text, /교체 전/);
    const cycles = Number(process.env.DALBEAR_MCP_CYCLES ?? 0);
    const duration = Number(process.env.DALBEAR_SOAK_MS ?? 0);
    if (duration && (!Number.isSafeInteger(duration) || duration < 1000)) throw new Error('Invalid soak duration');
    if (cycles || duration) {
      const sample = () => JSON.parse(execFileSync('powershell.exe', ['-NoProfile','-Command',
        'Get-Process -Id ' + app.pid + ',' + transport.pid + ' | Select-Object Name,Id,Handles,PrivateMemorySize64 | ConvertTo-Json -Compress'],
        { windowsHide: true, encoding: 'utf8' }));
      for (let i = 0; i < 50; i++) await read();
      const baseline = sample();
      console.log('MCP warmup', baseline);
      if (duration) {
        const startTime = performance.now();
        let next = 0, requests = 0;
        do {
          assert.match((await read()).content[0].text, /교체 전/);
          const elapsed = performance.now() - startTime;
          requests++;
          if (elapsed >= next || elapsed >= duration) {
            const stats = sample();
            const state = await invoke('mcp-clients');
            console.log(JSON.stringify({ at: new Date(), elapsed, requests, pending: state.pending, stats }));
            assert.equal(state.pending, 0);
            for (const row of stats) {
              const initial = baseline.find(r => r.Id === row.Id);
              assert.ok(initial && row.Handles <= initial.Handles + 100 && row.PrivateMemorySize64 <= initial.PrivateMemorySize64 + 64 * 1048576, 'MCP resource budget exceeded');
            }
            next = elapsed + 60000;
          }
          if (elapsed >= duration) break;
          await delay(1000);
        } while (true);
      }
      for (let i = 1; i <= cycles; i++) {
        assert.match((await read()).content[0].text, /교체 전/);
        if (i % 500 === 0 || i === cycles) console.log('MCP requests', i, sample());
      }
      assert.equal((await invoke('mcp-clients')).pending, 0);
    }
    await stop();
    // Windows에서 프로세스 종료 직후 실행 파일 잠금이 풀릴 때까지 기다린다.
    await fs.rm(current, { recursive: true, maxRetries: 5 });
    assert.equal((await read()).isError, true);
    assert.ok((await client.listTools()).tools.length);
    assert.equal((await start()).command, command);
    assert.equal(await registered(), id);
    await invoke('mcp-share', { title: '새 앱', text: '교체 후' });
    assert.match((await read()).content[0].text, /교체 후/);
    console.log('MCP 브리지 유지, 자동 재등록, 한글 출력 확인 완료');
  } finally {
    await client.close();
    if (app) await stop();
    await fs.rm(root, { recursive: true, maxRetries: 5 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
