import test from 'node:test';
import assert from 'node:assert/strict';
import { Assignments, Samples } from '../src/monitor';
import { temporaryProfile } from '../src/model';

test('선점과 진행률은 소유자에게만 허용하고 수동 탭은 AI가 반환할 수 없다', () => {
  const pins = new Assignments();
  pins.claim('A', 'one', 'agent');
  assert.throws(() => pins.claim('B', 'one', 'other'));
  assert.throws(() => pins.release('B', 'one'));
  assert.throws(() => pins.task('B', 'one', '빌드', 42));
  assert.throws(() => pins.task('A', 'one', '빌드', 101));
  pins.task('A', 'one', '빌드', 42);
  assert.equal(pins.get('A')?.task?.progress, 42);
  pins.release('A', 'one');
  pins.set('B', 'one');
  assert.throws(() => pins.release('B', 'one'));
});

test('임시 연결은 지정된 필드만 허용하고 비밀번호와 시작 스크립트를 받지 않는다', () => {
  const serial = temporaryProfile('{"kind":"serial","name":"보드","path":"com3"}');
  assert.ok(serial.kind === 'serial' && serial.path === 'COM3' && serial.baudRate === 115200);
  const ssh = temporaryProfile('{"kind":"ssh","name":"서버","host":"localhost","username":"user"}');
  assert.ok(ssh.kind === 'ssh' && ssh.port === 22 && ssh.auth === 'password');
  assert.throws(() => temporaryProfile('{"kind":"local","name":"A","startupScript":"x"}'));
  assert.throws(() => temporaryProfile('{"kind":"ssh","name":"A","host":"localhost","username":"test","password":"x"}'));
  assert.throws(() => temporaryProfile('{"kind":"serial","name":"A","path":"file"}'));
});

test('클라이언트별 탭을 보호하고 승인 중 재지정하면 이전 참조가 무효화된다', () => {
  const pins = new Assignments();
  pins.set('A', 'first');
  const original = pins.get('A');
  pins.set('B', 'second');
  assert.throws(() => pins.set('B', 'first'));
  assert.throws(() => pins.check('A', 'second'));
  assert.throws(() => pins.check('C', 'first'));
  pins.check('B', 'second');
  pins.set('A', '');
  pins.set('A', 'first');
  assert.notEqual(pins.get('A'), original);
});

test('30초 이상 부모 부재와 지속 증가만 경고하고 PID 재사용 시 기록을 초기화한다', () => {
  const samples = new Samples();
  function read(i: number, start = '1') {
    return samples.update({ cores: 2, rows: [{ pid: 7, parent: 1, name: 'test.exe', start, tab: null,
      cpu: i * 1000, ram: i * 12 * 1048576, threads: i * 2, handles: i * 20, orphan: true }] }, i * 10000)[0];
  }
  for (let i = 0; i < 3; i++) assert.equal(read(i).warnings.length, 0);
  for (let i = 3; i < 6; i++) assert.equal(read(i).warnings.length, 1);
  const rising = read(6);
  assert.equal(rising.cpu, '5.0');
  assert.equal(rising.warnings.length, 4);
  assert.equal(read(7, '2').warnings.length, 0);
});
