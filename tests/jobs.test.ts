import test from 'node:test';
import assert from 'node:assert/strict';
import { Job, Jobs } from '../src/jobs';

test('한글과 이모지를 페이지 경계에서 잃지 않고 다시 조회한다', () => {
  const job = new Job('A','tab','build');
  const output = '가'.repeat(6999) + '🐻' + '\t'.repeat(10000);
  job.append(output);
  let offset = 0, combined = '';
  do {
    const page = job.page(offset);
    assert.equal(page.truncated, false);
    assert.equal(page.text, job.page(offset).text);
    assert.ok(JSON.stringify(page).length < 16000);
    assert.ok(page.nextOffset > offset);
    combined += page.text; offset = page.nextOffset;
  } while (offset < output.length);
  assert.equal(combined, output);
  assert.throws(() => job.page(offset + 1));
});

test('오래된 출력 잘림을 알리고 다른 AI의 접근을 거절한다', async () => {
  const jobs = new Jobs();
  const job = new Job('A','tab','build');
  jobs.add(job);
  job.append('🐻' + '가'.repeat(262143));
  assert.equal(job.page().truncated, true);
  assert.equal(job.page().text[0], '가');
  assert.throws(() => jobs.own('B', job.jobId));
  await job.wait(5);
  assert.equal(job.state, 'running');
  job.end('completed', 0);
  await job.wait(500);
  assert.equal(job.status().exitCode, 0);
});
