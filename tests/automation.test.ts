import test from 'node:test';
import assert from 'node:assert/strict';
import { SerialBuffer, serialRead, waitDevice } from '../src/ai-serial';
import { Records } from '../src/ai-records';
import type { Api, AppEvent } from '../src/model';
import type { AiRequest } from '../src/ai-panel';

test('장치 식별과 분할 수신, HEX 응답, 로컬 에코 제외', async () => {
  let receive: (event: AppEvent) => void;
  let removed = false;
  const api = {
    ports: async () => [{ path: 'COM8', serialNumber: 'dev1' }],
    onEvent(fn: typeof receive) { receive = fn; return () => { removed = true; }; },
    async write(id: string, data: Uint8Array) {
      assert.deepEqual([...data], [170, 85]);
      receive({ type: 'data', id, bytes: data, received: false });
      receive({ type: 'data', id, bytes: Uint8Array.of(0, 255) });
      receive({ type: 'data', id, bytes: Uint8Array.of(1, 2) });
    }
  } as Api;
  assert.equal((await waitDevice(api, { serialNumber: 'dev1' }, () => true)).port?.path, 'COM8');
  const result = await serialRead(api, 'x', 'send_and_receive', { format: 'hex', data: 'AA 55', pattern: 'FF01' }, () => true);
  assert.ok('data' in result && result.data === '00 ff 01 02' && result.matched);
  assert.ok(removed);
  await assert.rejects(serialRead(api, 'x', 'capture_serial', {}, () => false));
});

test('구분자 경계와 패킷 빈도 및 주기 계산', () => {
  const buffer = new SerialBuffer(Uint8Array.of(13, 10), true);
  buffer.add(Uint8Array.of(5, 13), 1);
  buffer.add(Uint8Array.of(10, 5), 10);
  buffer.add(Uint8Array.of(13, 10, 9), 30);
  const stats = buffer.stats();
  assert.equal(stats.packets[0].count, 2);
  assert.equal(stats.packets[0].meanIntervalMs, 20);
  assert.equal(stats.partialBytes, 1);
});

test('명령 기록에서 민감한 필드를 제거하고 탭을 구분한다', () => {
  const records = new Records();
  records.record({} as AiRequest, 'one', 'echo token=example', { output: 'example', exitCode: 5, message: '' });
  assert.doesNotMatch(JSON.stringify(records.query('get_last_error', {}, [])), /example/);
  assert.equal(records.query('get_last_error', { sessionId: 'two' }, []), null);
  records.query('save_checkpoint', { name: 'test', note: 'done' }, ['dev']);
  assert.match(JSON.stringify(records.query('load_checkpoint', { name: 'test' }, [])), /done/);
});
