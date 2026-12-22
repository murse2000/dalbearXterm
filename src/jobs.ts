// 실행 결과는 요청한 AI만 조회하며, 터미널 스크롤백과 별도로 최근 출력만 보관한다.
export class Job {
  readonly jobId = crypto.randomUUID();
  readonly since = Date.now();
  state = 'running';
  exitCode?: number;
  private text = '';
  private base = 0;
  private finish!: () => void;
  private done = new Promise<void>(resolve => { this.finish = resolve; });
  constructor(readonly client: string, readonly tabId: string, readonly command: string, readonly key?: string) {}
  append(block: string) {
    this.text += block;
    let excess = this.text.length - 262144;
    if (excess <= 0) return;
    if (/[\uDC00-\uDFFF]/.test(this.text[excess])) excess++;
    this.text = this.text.slice(excess);
    this.base += excess;
  }
  end(state: string, code?: number) {
    this.state = state;
    this.exitCode = code;
    this.finish();
  }
  async wait(ms: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.done, new Promise<void>(resolve => { timer = setTimeout(resolve, ms); })]);
    clearTimeout(timer);
  }
  status() {
    const { jobId, tabId, state, since, exitCode } = this;
    return { jobId, tabId, state, since, exitCode, size: this.base + this.text.length };
  }
  tail() {
    const text = this.text.trimEnd();
    return { output: text.slice(-12000).replace(/^[\uDC00-\uDFFF]/, ''), truncated: this.base > 0 || text.length > 12000 };
  }
  page(offset = 0) {
    const start = Math.max(0, offset - this.base);
    if (start > this.text.length) throw new Error('출력 위치가 범위를 벗어났습니다.');
    let text = this.text.slice(start, start + 7000);
    while (JSON.stringify(text).length > 14500) text = text.slice(0, Math.floor(text.length / 2));
    if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
    const nextOffset = this.base + start + text.length;
    return { ...this.status(), text, nextOffset, more: nextOffset < this.base + this.text.length, truncated: offset < this.base };
  }
}
export class Jobs {
  items: Job[] = [];
  add(job: Job) {
    this.items.unshift(job);
    let count = 0;
    this.items = this.items.filter(item => item.state === 'running' || ++count <= 32);
  }
  own(client: string | undefined, id: string) {
    const job = this.items.find(item => item.jobId === id && item.client === client);
    if (!job) throw new Error('이 AI의 작업을 찾지 못했습니다.');
    return job;
  }
}
