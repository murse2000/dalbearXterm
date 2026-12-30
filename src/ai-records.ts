import type { AiRequest, AiResult } from './ai-panel';

interface Item {
  recordId: string; time: string; sessionId: string; agent?: string; command: string; output: string;
  exitCode?: number; failed: boolean; truncated: boolean;
}
interface Checkpoint { name: string; time: string; note: string; tabs: string[]; lastRecordId?: string }
const key = 'dalbear.ai.records.v1';
export const clean = (text: string) => /password|passwd|passphrase|secret|token|api[_-]?key|access[_-]?key|authorization\s*:|bearer\s+\S|cookie\s*:|private key|비밀번호|암호|(?:pwd|credential|auth|connectionstring)\s*[:=]|(?:gh[pousr]_|github_pat_|sk-)[\w-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+|(?:https?|ssh):\/\/[^/\s]+@/i.test(text)
  ? '[민감 정보 생략]' : text;

export class Records {
  list() { return this.entries.slice(); }
  checkpoints() { return this.points.slice(); }
  private entries: Item[] = [];
  private points: Checkpoint[] = [];
  private persist = false;
  mount() {
    const checkbox = document.querySelector<HTMLInputElement>('#ai-remember')!;
    const stored = localStorage.getItem(key);
    if (stored) {
      try {
        const data = JSON.parse(stored);
        if (Array.isArray(data.entries) && Array.isArray(data.points)) {
          this.entries = data.entries.map((item: Item) => {
            const command = clean(item.command);
            return { ...item, command, output: command === item.command ? clean(item.output) : '[민감 정보 생략]' };
          });
          this.points = data.points.map((p: Checkpoint) => ({ ...p, name: clean(p.name), note: clean(p.note), tabs: p.tabs.map(clean) }));
          this.persist = checkbox.checked = true;
          this.save();
        }
      } catch { localStorage.removeItem(key); }
    }
    checkbox.onchange = () => { this.persist = checkbox.checked; this.save(); };
    document.getElementById('ai-erase')!.onclick = () => {
      this.entries = []; this.points = []; this.save();
      document.getElementById('ai-status')!.textContent = '명령 기록과 체크포인트를 삭제했습니다.';
    };
  }
  private save() {
    if (typeof localStorage === 'undefined') return;
    try {
      if (this.persist) localStorage.setItem(key, JSON.stringify({ entries: this.entries, points: this.points }));
      else localStorage.removeItem(key);
    } catch { document.getElementById('ai-status')!.textContent = '기록 저장 실패 · 현재 실행 중에만 보관합니다.'; }
  }
  record(request: AiRequest, sessionId: string, command: string, result: Exclude<AiResult, string>, failed = false) {
    const safe = clean(command);
    this.entries.unshift({ recordId: crypto.randomUUID(), sessionId, time: new Date().toISOString(), agent: request.clientLabel,
      command: safe.slice(0, 1024), output: safe !== command ? '[민감 정보 생략]' : clean(result.output).slice(-2048),
      failed: failed || !!result.exitCode, exitCode: result.exitCode, truncated: !!result.truncated || result.output.length > 2048 || safe.length > 1024 });
    this.entries.splice(100);
    this.save();
  }
  query(action: string, args: { sessionId?: string; recordId?: string; name?: string; note?: string; offset?: number }, tabs: string[]) {
    const entries = this.entries.filter(e => !args.sessionId || e.sessionId === args.sessionId);
    switch (action) {
      case 'get_command_history': {
        const offset = args.offset ?? 0;
        return { total: entries.length, entries: entries.slice(offset, offset + 8).map(({ output, ...info }) => info) };
      }
      case 'get_command_result': return entries.find(e => e.recordId === args.recordId) ?? null;
      case 'get_last_error': return entries.find(e => e.failed) ?? null;
      case 'get_session_summary': return [...new Set(entries.map(e => e.sessionId))].map(sessionId => {
        const rows = entries.filter(e => e.sessionId === sessionId);
        return { sessionId, count: rows.length, errors: rows.filter(e => e.failed).length, last: rows[0].time };
      });
      case 'save_checkpoint': {
        if (!args.name || !args.note || args.name.length > 80 || args.note.length > 2000 || this.points.some(p => p.name === args.name))
          throw new Error('새 이름(80자 이내)과 작업 요약(2000자 이내)을 입력하세요.');
        this.points.unshift({ name: clean(args.name), time: new Date().toISOString(), note: clean(args.note), tabs: tabs.map(clean), lastRecordId: this.entries[0]?.recordId });
        this.points.splice(20);
        this.save();
        return { saved: true, persistent: this.persist };
      }
      case 'load_checkpoint': return args.name ? this.points.find(p => p.name === args.name) ?? null
        : this.points.map(({ name, time }) => ({ name, time }));
      default: throw new Error('알 수 없는 기록 요청입니다.');
    }
  }
}
