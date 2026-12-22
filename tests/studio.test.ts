import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, diagnostic, Stream } from '../src/ai-events';
import { validate } from '../src/ai-workflow';

test('같은 명령의 반복 경고는 압축하고 다음 명령의 동일 경고는 새로 감지한다', () => {
  const s = new Stream(() => {});
  const line = new TextEncoder().encode('demo.c:2: warning: test\n');
  s.beginCommand();
  s.push(line, defaults);
  s.push(line, defaults);
  assert.equal(s.events().length, 1);
  s.beginCommand();
  s.push(line, defaults);
  assert.equal(s.events().length, 2);
});

test('공유 출력의 UTF-8 분할, 반복 압축, 오류 전후 문맥, AI별 커서', () => {
  const s = new Stream(() => {});
  const bytes = new TextEncoder().encode('시작\n반복 로그\n반복 로그\nmain.c:12:3: error: 실패\n마침\n');
  s.push(bytes.slice(0, 2), defaults);
  s.push(bytes.slice(2), defaults);
  const first = s.context('a');
  assert.deepEqual(first.lines, ['시작', '반복 로그 ×2', 'main.c:12:3: error: 실패', '마침']);
  assert.equal(first.diagnostics[0]?.line, 12);
  assert.deepEqual(first.events[0].before, ['시작','반복 로그']);
  assert.deepEqual(first.events[0].after, ['마침']);
  assert.deepEqual(s.context('a').lines, []);
  assert.deepEqual(s.context('b').lines, first.lines);
  assert.equal(diagnostic('C:\\dev\\x.cpp(9,5): error C101')?.line, 9);
});
test('바이트 경계 HEX와 텍스트 조건, 무출력 중복 방지', () => {
  const s = new Stream(() => {});
  const rules = { ...defaults, hex: '4142', text: 'ABC' };
  s.push(new Uint8Array([65]), rules);
  s.push(new Uint8Array([66,67,10]), rules);
  s.idle(0); s.idle(0);
  assert.deepEqual(s.events().map(e => e.kind), ['HEX 일치', '문자열 일치']);
  assert.deepEqual(s.events(s.events()[1].id), []);
});
test('워크플로우 중첩과 쓰기 재시도 금지, 조회 재시도와 실패 분기 허용', () => {
  for (const tool of ['run_workflow','run_command','upload_file','send_and_receive']) {
    assert.throws(() => validate('작업', [{ tool, args: {}, retries: 1 }]));
  }
  validate('작업', [{ tool: 'wait_for_pattern', args: { pattern: 'OK' }, retries: 2 }, { tool: 'get_context', args: {}, when: 'failure' }]);
});
