import { runPowerShell } from '../src/powershell';
import { Job } from '../src/jobs';
import type { AiRequest } from '../src/ai-panel';
import type { Terminal } from '@xterm/xterm';
import assert from 'node:assert/strict';
import test from 'node:test';
import { RepeatGuard, TemporaryTabs, scrollbackLines } from '../src/runtime-guards';
import { Stream, defaults } from '../src/ai-events';

test('동일 AI의 같은 탭에서만 반복을 차단하고 대기 후 해제한다', () => {
  const guard = new RepeatGuard();
  for (let i=0; i<5; i++) guard.check('agent','one',[' ping ', 'pong'],i);
  assert.throws(() => guard.check('agent','one',['ping'],6), /반복 차단/);
  guard.check('other','one',['ping'],6);
  guard.check('agent','two',['ping'],6);
  guard.check('agent','one',['ping'],30000);
  guard.forget('one');
  guard.check('agent','one',['ping'],30001);
  assert.throws(() => guard.check('agent','one',Array(6).fill('test'),30002));
  guard.check('agent','one',Array(5).fill('test'),30003);
});

test('임시 탭 정리는 재등록과 실행 중인 작업을 기다리며 직접 사용한 탭을 보존한다', () => {
  const tabs = new TemporaryTabs();
  tabs.add('a','bot'); tabs.add('b','bot'); tabs.add('c','other');
  const check = (time:number, ids:string[] = []) => tabs.expired(new Set(ids), id => id === 'b', time);
  assert.deepEqual(check(0), []);
  assert.deepEqual(check(89999,['bot']), []);
  tabs.keep('c');
  assert.deepEqual(check(90000), []);
  assert.deepEqual(check(179999), []);
  assert.deepEqual(check(180000), ['a']);
  tabs.reassign('a','new-owner');
  assert.deepEqual(check(180001,['new-owner']), []);
  tabs.keep('a');
  assert.deepEqual(check(300000), []);
});

test('탭별 스크롤백은 너비와 메모리 예산 및 사용자 줄 수의 영향을 받는다', () => {
  assert.equal(scrollbackLines(100,100,32),100);
  assert.ok(scrollbackLines(200000,400,16) < scrollbackLines(200000,80,16));
  assert.ok(scrollbackLines(200000,400,16) * (400*16+256) <= 16*1048576);
});

test('반복 오류의 횟수를 요약하고 다음 명령은 별도로 기록한다', () => {
  const events:string[] = [];
  const stream = new Stream(kind => events.push(kind));
  const push = () => stream.push(new TextEncoder().encode('error: fixture\n'),defaults);
  push(); push(); push();
  assert.equal(stream.latest().length,1);
  assert.equal(stream.latest()[0].count,3);
  assert.match(events.at(-1)!, /×3/);
  assert.match(stream.context('a').lines[0], /×3/);
  stream.beginCommand(); push();
  assert.equal(stream.latest().length,2);
});

test('ConPTY가 줄바꿈 이벤트 없이 한 번에 그려도 한 번만 실행하고 명령 구간만 반환한다', async () => {
  const id = crypto.randomUUID();
  const tag = 'DALBEAR_' + id.replaceAll('-', '');
  const lines = ['이전 출력', tag + ':start', 'Path', 'D:\\Board', tag + ':exit:0', 'PS D:\\Board>'];
  let parsed = () => {};
  let writes = 0;
  const term = {
    rows: 24,
    buffer: { active: {
      baseY: 0, cursorY: lines.length - 1, type: 'normal',
      getLine(index: number) { return { isWrapped: false, translateToString: () => lines[index] }; }
    } },
    onLineFeed: () => ({ dispose() {} }),
    onWriteParsed(listener: () => void) { parsed = listener; return { dispose() { parsed = () => {}; } }; }
  } as unknown as Terminal;
  const old = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    setTimeout, terminal: { async write() { writes++; parsed(); } }
  } });
  try {
    const job = new Job('bot', 'one', 'Get-Location');
    const result = await runPowerShell({id:'one',pane:{hidden:false} as HTMLElement,term},
      {id, value:'Get-Location', expires:Date.now()+2000} as AiRequest,
      {current:job,started:false,background:false}, undefined, () => {});
    assert.equal(writes, 1);
    assert.equal(result.exitCode, 0);
    assert.equal(result.output, 'Path\nD:\\Board');
  } finally {
    if (old) Object.defineProperty(globalThis, 'window', old);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('한 번에 화면보다 많은 출력이 도착해도 전송 전 마커부터 완료 코드를 찾는다', async () => {
  const id = crypto.randomUUID();
  const tag = 'DALBEAR_' + id.replaceAll('-', '');
  const lines = ['이전 출력',tag+':start',...Array.from({length:80},(_,i)=>'line '+i),tag+':exit:3','PS C:\\>'];
  let parsed = () => {};
  let disposed = false;
  const term = {
    rows: 10, buffer: { active: { baseY: lines.length-10, cursorY:9, type:'normal',
      getLine(i:number){return {isWrapped:false, translateToString:()=>lines[i]};} } },
    registerMarker:()=>({line:0, isDisposed:false, dispose(){disposed=true;}}),
    onLineFeed:()=>({dispose(){}}),
    onWriteParsed(cb:()=>void){parsed=cb;return {dispose(){}};}
  } as unknown as Terminal;
  const old=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{configurable:true,value:{setTimeout,terminal:{async write(){parsed();}}}});
  try {
    const result=await runPowerShell({id:'tab',pane:{hidden:false} as HTMLElement,term},
      {id,value:'1..80',expires:Date.now()+2000,resultWaitMs:500} as AiRequest,
      {current:new Job('bot','tab','1..80'),started:false,background:false},undefined,()=>{});
    assert.equal(result.exitCode,3);
    assert.equal(result.output,lines.slice(2,-2).join('\n'));
    assert.equal(disposed,true);
  } finally {
    if(old)Object.defineProperty(globalThis,'window',old);
    else Reflect.deleteProperty(globalThis,'window');
  }
});
