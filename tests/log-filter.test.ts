import test from 'node:test';
import assert from 'node:assert/strict';
import { Terminal } from '@xterm/xterm';
import { filterLog } from '../src/log-filter';

async function fixture(text: string, cols = 10) {
  const term = new Terminal({ cols, rows: 5 });
  await new Promise<void>(resolve => term.write(text, resolve));
  return term;
}

test('두 칸짜리 한글 앞의 빈 화면 셀을 검색어에 넣지 않는다', async () => {
  const term = await fixture('123456789한글');
  assert.equal(filterLog(term.buffer.active, 'all', '89한글').matches, 1);
  term.dispose();
});

test('자동 줄바꿈 경계의 오류와 검색어를 찾아 원본 범위를 반환한다', async () => {
  const term = await fixture('1234567 ERROR uart timeout\r\nER\r\nROR');
  const result = filterLog(term.buffer.active, 'error', 'Error UART');
  assert.deepEqual(result, { matches: 1, rows: [
    { row: 0, end: 2, text: '1234567 ERROR uart timeout', kind: 'error' }
  ] });
  assert.equal(filterLog(term.buffer.active, 'events', '').matches, 1);
  term.dispose();
});

test('rst 뒤 공백과 한글 검색, 자동 줄바꿈의 공백을 보존한다', async () => {
  const term = await fixture('rst: 0x1  한글');
  assert.equal(filterLog(term.buffer.active, 'boot', '0x1  한글').matches, 1);
  term.dispose();
});
