const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { utils } = require('ssh2');
const { createFixture } = require('./fixture.cjs');

(async () => {
  const root = path.resolve('test-results');
  await fs.mkdir(root, { recursive: true });
  const run = await fs.mkdtemp(path.join(root, 'rust-backend-'));
  const remote = path.join(run, 'remote'); await fs.mkdir(remote);
  const passphrase = 'rust-backend-fixture-passphrase';
  const keys = utils.generateKeyPairSync('ed25519', { passphrase, cipher: 'aes256-ctr' });
  const privateKeyPath = path.join(run, 'fixture-key'); await fs.writeFile(privateKeyPath, keys.private);
  const fixture = await createFixture(remote, { reverse:true,posixRename:!process.env.NO_POSIX_RENAME, clientKey: utils.parseKey(keys.public) });
  const executable = process.env.DALBEAR_NATIVE_EXE ? path.join(path.dirname(process.env.DALBEAR_NATIVE_EXE), 'dalbear-backend.exe') : path.resolve('release/native-win-x64/dalbear-backend.exe');
  const child = spawn(executable, [], { env: { ...process.env, DALBEAR_TEST_DATA: path.join(run, 'settings') }, stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(child, 'exit');
  const pending = new Map(); let sequence = 0; let choice; let trust = 0;
  const events = [];
  const write = msg => child.stdin.write(JSON.stringify(msg) + '\n');
  createInterface({ input: child.stdout }).on('line', line => {
    const msg = JSON.parse(line);
    if (msg.kind === 'reply') {
      const request = pending.get(msg.requestId); pending.delete(msg.requestId);
      if (request) { clearTimeout(request.timer); msg.ok ? request.resolve(msg.value) : request.reject(new Error(msg.error)); }
    } else if (msg.kind === 'dialog') {
      if (msg.method === 'confirm') trust++;
      write({ kind: 'dialog-reply', dialogId: msg.dialogId, result: msg.method === 'confirm' ? true : choice });
    } else if (msg.kind === 'event') {
      events.push(msg.event);
      if (msg.event.type === 'data') write({ kind: 'invoke', action: 'ack', body: { id: msg.event.id, count: Buffer.from(msg.event.base64, 'base64').length } });
    }
  });
  function invoke(action, body) {
    const requestId = ++sequence;
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => { pending.delete(requestId); reject(new Error('백엔드 응답 시간 초과: ' + action)); }, 12000);
      pending.set(requestId, { resolve, reject, timer }); write({ kind:'invoke', action, requestId, body });
    });
  }
  try {
    // Exercise the actual UTF-8 transport, including an explicit error above the cap.
    const large = { id: randomUUID(), name: '큰 작업 공간', active: 0, secondary: null,
      tabs: Array.from({length: 50}, () => ({id: randomUUID(), name:'로컬', kind:'local',
        environment: 'TEST=' + '가'.repeat(4080), cwd: 'C:/' + '나'.repeat(4080)})) };
    assert.ok(Buffer.byteLength(JSON.stringify(large)) > 1024 * 1024);
    const layouts = await invoke('workspace-save', large);
    assert.equal(layouts[0].tabs[0].environment, large.tabs[0].environment);
    const json = await fs.readFile(path.join(run,'settings','settings.json'),'utf8');
    assert.ok(json.includes('protectedEnvironment') && !json.includes('TEST='));
    await invoke('workspace-delete', { id: large.id });
    await assert.rejects(invoke('workspace-save', { ...large, name: 'x'.repeat(4 * 1024 * 1024) }), /4 MiB/);
    assert.deepEqual(await invoke('workspaces'), []);
    const id = randomUUID();
    const profile = { id, name:'개인키 검증', kind:'ssh', host:'127.0.0.1', port:fixture.port, username:'tester', auth:'key', privateKeyPath };
    await assert.rejects(invoke('connect', { id:randomUUID(), profile, credentials:{ passphrase:'incorrect' }, cols:80, rows:24 }));
    await invoke('connect', { id, profile, credentials:{ passphrase }, cols:80, rows:24 });
    assert.equal(trust, 1, '첫 연결만 호스트 키 확인');
    const net=require('node:net');
    const probe=net.createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
    const port=probe.address().port;probe.close();await once(probe,'close');
    const route={id,port,remote:false,dest:12345};
    assert.equal((await invoke('tunnel',{...route,op:'start'})).length,1);
    const socket=net.connect(port,'127.0.0.1');socket.setTimeout(4000,()=>socket.destroy(Error('tunnel timeout')));
    socket.write('forward');assert.equal(String((await once(socket,'data'))[0]),'forward');socket.destroy();
    assert.deepEqual(await invoke('tunnel',{...route,op:'stop'}),[]);
    const echo=net.createServer(s=>{s.on('error',()=>{});s.pipe(s);});
    echo.listen(0,'127.0.0.1');await once(echo,'listening');
    try {
      const reverse={id,port:23456,remote:true,dest:echo.address().port};
      assert.equal((await invoke('tunnel',{...reverse,op:'start'})).length,1);
      const ch=await fixture.reverse();ch.on('error',()=>{});
      ch.write('reverse');assert.equal(String((await once(ch,'data',{signal:AbortSignal.timeout(5000)}))[0]),'reverse');
      ch.end();assert.deepEqual(await invoke('tunnel',{...reverse,op:'stop'}),[]);
    } finally { echo.close(); }
    const edit={id,path:'/sample.txt'},sample=path.join(remote,'sample.txt');
    await fs.writeFile(sample,'시작');
    assert.equal(await invoke('remote-editor',{...edit,op:'read'}),'시작');
    await assert.rejects(invoke('remote-editor',{...edit,op:'save',original:'old',text:'bad'}));
    const save = invoke('remote-editor',{...edit,op:'save',original:'시작',text:'끝'});
    if(process.env.NO_POSIX_RENAME)await assert.rejects(save,/원자적/);else await save;
    assert.equal(await fs.readFile(sample,'utf8'),process.env.NO_POSIX_RENAME?'시작':'끝');
    await invoke('profile-save', { ...profile, password:'exclude-from-settings', passphrase });
    const stored = await fs.readFile(path.join(run, 'settings', 'settings.json'), 'utf8');
    assert.ok(!stored.includes(passphrase) && !stored.includes('exclude-from-settings'));
    const bytes = Buffer.from('Rust SFTP 왕복 검증\r\n'.repeat(5000));
    choice = path.join(run,'transfer.bin'); await fs.writeFile(choice, bytes);
    await invoke('upload', { id, path:'/' });
    assert.equal(events.at(-1).state, 'completed', events.at(-1).message);
    assert.deepEqual(await fs.readFile(path.join(remote,'transfer.bin')), bytes);
    assert.ok((await invoke('files', { id, path:'/' })).entries.some(file => file.name === 'transfer.bin'));
    choice = path.join(run,'download.bin'); await invoke('download', { id, path:'/transfer.bin' });
    assert.equal(events.at(-1).state, 'completed', events.at(-1).message);
    assert.deepEqual(await fs.readFile(choice), bytes);
    assert.equal(events.filter(event => event.state === 'completed').length, 2);
    choice = path.join(run,'missing.bin');
    await assert.rejects(invoke('download', { id, path:'/missing.bin' }));
    assert.equal(events.at(-1).state, 'error');
    choice = path.join(run,'ssh.bin'); await invoke('log-start', { id });
    const expected = Buffer.from('수신: Rust 로그 확인\r\n');
    await invoke('write', { id, bytes:[...Buffer.from('Rust 로그 확인\r\n')] });
    const deadline = Date.now() + 5000;
    while (!Buffer.concat(events.filter(event => event.type === 'data' && event.id === id).map(event => Buffer.from(event.base64,'base64'))).includes(expected)) {
      assert.ok(Date.now() < deadline, 'SSH 수신 대기 중 시간 초과'); await new Promise(resolve => setTimeout(resolve,10));
    }
    await invoke('log-stop', { id });
    assert.ok((await fs.readFile(choice)).includes(expected));
    assert.match(await fs.readFile(choice+'.txt','utf8'), /\[\d{4}-.*?\] 수신: Rust 로그 확인/);
    await invoke('shutdown'); child.stdin.end(); assert.equal((await exited)[0],0);
    console.log('Rust 백엔드: 암호화된 개인키·호스트 키 승인·SFTP 왕복·로그·정상 종료 통과');
  } finally { if (child.exitCode === null) child.kill(); await fixture.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
