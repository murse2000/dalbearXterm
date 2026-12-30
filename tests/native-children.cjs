const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const root = process.env.DALBEAR_NATIVE_EXE ? path.dirname(process.env.DALBEAR_NATIVE_EXE) : path.resolve('release/native-win-x64');
const child = spawn(path.join(root, 'dalbear-backend.exe'), [], { cwd: root, env: { ...process.env, DALBEAR_TEST_DATA: path.resolve('test-results/native-children') }, stdio: ['pipe', 'pipe', 'inherit'] });
let sequence = 0; const pending = new Map();
function invoke(action, body) { return new Promise((resolve, reject) => { const requestId = ++sequence; pending.set(requestId, { resolve, reject }); child.stdin.write(JSON.stringify({ kind: 'invoke', requestId, action, body }) + '\n'); }); }
createInterface({ input: child.stdout }).on('line', line => {
  const message = JSON.parse(line);
  if (message.event?.type === 'data') {
    const text = Buffer.from(message.event.base64, 'base64').toString();
    if (text.includes('\x1b[6n')) void invoke('write', { id: message.event.id, bytes: [...Buffer.from('\x1b[1;1R')] });
  }
  if (message.kind === 'reply') { const request = pending.get(message.requestId); pending.delete(message.requestId); message.ok ? request.resolve(message.value) : request.reject(new Error(message.error)); }
  if (message.event?.type === 'data') child.stdin.write(JSON.stringify({ kind: 'invoke', action: 'ack', body: { id: message.event.id, count: Buffer.from(message.event.base64, 'base64').length } }) + '\n');
});
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

async function openTab(dir) {
  const id = randomUUID();
  const file = path.join(dir, id);
  const environment = 'CHILD_FILE=' + file;
  await invoke('connect', { id, profile: { id, name: 'child test', kind: 'local', environment }, credentials: {}, cols: 200, rows: 24 });
  await delay(1200);
  const command = "(Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile -Command Start-Sleep 20' -PassThru).Id | Set-Content -Encoding ascii $env:CHILD_FILE\r";
  await invoke('write', { id, bytes: [...Buffer.from(command)] });
  for (let i = 0; i < 100; i++) {
    const pid = Number(await fs.readFile(file, 'ascii').catch(() => ''));
    if (pid > 0) return { id, pid };
    await delay(100);
  }
  throw new Error('Test child did not start');
}
function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}
(async () => {
  const dir = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'dalbear-child-'));
  const first = await openTab(dir);
  const second = await openTab(dir);
  for (const tab of [first, second]) {
    assert.ok(alive(tab.pid));
    await invoke('disconnect', { id: tab.id });
    for (let i = 0; i < 30 && alive(tab.pid); i++) await delay(100);
    assert.ok(!alive(tab.pid), 'Child still running after disconnect: ' + tab.pid);
  }
  const isolated = await openTab(dir);
  const other = await openTab(dir);
  const entry = (await invoke('process-snapshot',{})).rows.find(r=>r.pid===isolated.pid);
  assert.equal(entry.tab,isolated.id);
  const target={id:isolated.id,pid:entry.pid,start:entry.start};
  await assert.rejects(invoke('child-stop',{...target,id:other.id}));
  await assert.rejects(invoke('child-stop',{...target,start:'1'}));
  assert.ok(alive(entry.pid));
  await invoke('child-stop',target);
  for(let i=0;i<30&&alive(entry.pid);i++)await delay(100);
  assert.ok(!alive(entry.pid)&&alive(other.pid));
  for(const t of [isolated,other])await invoke('disconnect',{id:t.id});
  const cycles = Number(process.env.DALBEAR_CHILD_CYCLES ?? 0);
  for (let i = 0; i < cycles; i++) {
    const tab = await openTab(dir);
    await invoke('disconnect', { id: tab.id });
    for (let j = 0; j < 30 && alive(tab.pid); j++) await delay(100);
    assert.ok(!alive(tab.pid), 'Child remained after cycle ' + i);
  }
  console.log('Extra child cleanup cycles passed:', cycles);
  await invoke('shutdown');
  child.stdin.end();
  console.log('Both tab children exited independently');
})().catch(error => { console.error(error); child.kill(); process.exitCode = 1; });
