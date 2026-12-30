const limit = 4 * 1024 * 1024;
const encoder = new TextEncoder();
type Pending = { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };

export class NativeRequests {
  private sequence = 0;
  private pending = new Map<number, Pending>();
  constructor(private post: (message: unknown) => void, private timeout = 120000) {}

  invoke<T>(action: string, body?: unknown, host = false): Promise<T> {
    return new Promise((resolve, reject) => {
      const requestId = ++this.sequence;
      const request = { kind: 'invoke', requestId, action, body };
      const message = host ? JSON.stringify(request) : request;
      if (encoder.encode(JSON.stringify(message)).length > limit) {
        throw new Error('요청이 4 MiB를 초과했습니다. 입력 크기를 줄여 주세요.');
      }
      // Dialogs and user-initiated file transfers may stay open for a long time.
      const ms = ['upload','download','file-operation','choose-key','log-start'].includes(action) ? 3600000 : this.timeout;
      const timer = setTimeout(() => this.fail(requestId, new Error(action + ' 응답 시간 초과. 재시도 전 실행 상태를 확인하세요.')), ms);
      this.pending.set(requestId, { resolve: resolve as (value: unknown) => void, reject, timer });
      try { this.post(message); }
      catch (error) { this.fail(requestId, error instanceof Error ? error : new Error(String(error))); }
    });
  }

  private take(id: number) {
    const request = this.pending.get(id);
    if (request) {
      clearTimeout(request.timer);
      this.pending.delete(id);
    }
    return request;
  }
  private fail(id: number, error: Error) { this.take(id)?.reject(error); }
  reply(data: { requestId: number; ok: boolean; value?: unknown; error?: string }) {
    if (data.ok) this.take(data.requestId)?.resolve(data.value);
    else this.fail(data.requestId, new Error(data.error));
  }
  close(message = "터미널 창이 종료되었습니다.") {
    for (const id of this.pending.keys()) this.fail(id, new Error(message));
  }
}
