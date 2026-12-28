import { NativeRequests } from '../src/native-requests';
import { encodeResume, decodeResume, WorkspaceTabs, listPage } from '../src/workspace-state';
import { Records } from '../src/ai-records';
import type { AiRequest } from '../src/ai-panel';
import type { Workspace } from '../src/model';
import { Store } from '../src/store';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Stream, defaults } from '../src/ai-events';
import { processQuery } from '../src/monitor';

test('512자 뒤의 오류와 사용자 키워드를 감지하고 요약 잘림을 알린다', () => {
  const stream = new Stream(() => {});
  const rules = { ...defaults, text: '전원 꺼짐' };
  stream.push(Buffer.from('가'.repeat(530) + ' ERR'), rules);
  stream.push(Buffer.from('OR 전원 꺼짐\n'), rules);
  const data = stream.context('a');
  assert.equal(data.truncated, true);
  assert.equal(data.events.length, 2);
  assert.match(data.events[0].line, /ERROR/);
  assert.match(data.lines[0], /전원 꺼짐/);
  assert.equal(stream.context('a').truncated, false);
});

test('역순 프로세스 트리에서 고아와 무관한 항목 제외', async () => {
  const rows = [4,3,2,1,9].map(pid => ({ pid, parent: pid - 1, orphan: pid === 4 }));
  const api = { snapshot: async () => ({ rows }) } as unknown as Parameters<typeof processQuery>[0];
  const page = await processQuery(api, 'get_process_tree', { pid: 1 }, () => true);
  assert.deepEqual(page.entries?.map(e => e.pid), [3,2,1]);
  assert.deepEqual(page.entries?.map(e => 'children' in e ? e.children : null), [[],[3],[2]]);
});

test('IPC 전송 전 바이트 제한, 만료, 지연 응답 무시, 창 닫기', async () => {
  const sent: unknown[] = [];
  const requests = new NativeRequests(message => sent.push(message), 15);
  await assert.rejects(requests.invoke('save', '한'.repeat(1500000)), /4 MiB/);
  assert.equal(sent.length, 0);
  await assert.rejects(requests.invoke('read'), /시간 초과/);
  requests.reply({requestId:2, ok:true});
  const next = requests.invoke('read');
  requests.close();
  await assert.rejects(next, /종료/);
  const broken = new NativeRequests(() => { throw new Error('closed'); });
  await assert.rejects(broken.invoke('save'), /closed/);
});

test('삭제한 작업 공간과 닫은 탭의 참조를 제거한다', () => {
  const tabs = new WorkspaceTabs([['a',['1','2']],['b',['2']]]);
  tabs.removeTab('2');
  assert.deepEqual([...tabs], [['a',['1']]]);
  tabs.delete('a');
  assert.equal(tabs.size,0);
});

test('MCP 목록은 작은 응답 호환성을 유지하고 큰 목록을 누락 없이 조회한다', () => {
  const entries = Array.from({length:1000}, (_, i) => ({name:'한'.repeat(92) + i, kind:'local'}));
  assert.ok(Array.isArray(listPage(entries.slice(0,2))));
  const output = [];
  let offset = 0;
  do {
    const page = listPage(entries, offset || undefined);
    assert.ok(!Array.isArray(page));
    assert.ok(JSON.stringify(page).length <= 16000);
    assert.ok(page.nextOffset > offset);
    output.push(...page.entries);
    offset = page.nextOffset;
    if (!page.more) break;
  } while (true);
  assert.deepEqual(output, entries);
});

test('저장된 프로필과 자동 복구 데이터에 환경 변수를 평문으로 남기지 않는다', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dalbear-settings-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const profile = {id:crypto.randomUUID(), name:'test', kind:'local' as const, environment:'BOARD=fixture'};
  const workspace: Workspace = {id:crypto.randomUUID(), name:'test', tabs:[profile], active:0, secondary:null};
  const protection = {seal: () => 'sealed', open: () => profile.environment};
  const store = new Store(directory, protection);
  await store.save(profile);
  await store.saveWorkspace(workspace);
  assert.doesNotMatch(await readFile(join(directory,'settings.json'),'utf8'), /BOARD/);
  const reopened = new Store(directory, protection);
  await reopened.load();
  assert.deepEqual(reopened.profiles(), [profile]);
  assert.deepEqual(reopened.workspaces(), [workspace]);
  const resume = encodeResume(workspace, ['sealed']);
  assert.doesNotMatch(resume, /BOARD/);
  assert.throws(() => encodeResume(workspace, []));
  assert.deepEqual(await decodeResume(resume, {openEnvironment:async () => profile.environment}), workspace);
});

test('AI 기록에서 인증 헤더와 자격 증명을 가린다', () => {
  const records = new Records();
  for (const command of ['pwd=fixture', 'Cookie: fixture', 'Bearer fixture', 'api_key=fixture']) {
    records.record({} as AiRequest, 'x', command, {message:'test', output:'fixture'});
  }
  assert.doesNotMatch(JSON.stringify(records.query('get_command_history', {}, [])), /fixture/);
});
