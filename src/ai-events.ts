export interface Rules { text: string; hex: string; idle: number; cpu: number; ram: number }
export const defaults: Rules = { text: '', hex: '', idle: 0, cpu: 90, ram: 2048 };
type Line = { id: number; text: string; count: number; clipped: boolean };
type Alert = { count: number; id: number; at: number; kind: string; line: string; before: string[]; after: string[] };
export function diagnostic(text: string) {
  const match = /^(.+?)(?::(\d+)(?::\d+)?|\((\d+)(?:,\d+)?\))\s*:\s*((?:fatal )?error|warning)\b(.*)$/i.exec(text);
  if (match) return { file: match[1], line: Number(match[2] ?? match[3]), severity: match[4], message: match[5].trim() };
}
const rulesByKind = [
  [/hard\s*fault|watchdog|\breset\b|panic|assertion failed/i, '장비 오류·리셋'],
  [/timed? ?out|connection (?:reset|closed|lost)|disconnected/i, '연결 경고'],
  [/\b(?:error|fatal|warning)\b|undefined reference/i, '빌드·실행 진단']
] as const;

function excerpt(text: string, at: number, limit: number) {
  if (text.length <= limit) return text;
  let start = Math.min(Math.max(0, at - 60), text.length - limit + 1);
  if (start && /[\uDC00-\uDFFF]/.test(text[start])) start--;
  const left = start ? '…' : '';
  let end = start + limit - left.length;
  const right = end < text.length ? '…' : '';
  end -= right.length;
  if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  return left + text.slice(start, end) + right;
}

export class Stream {
  private decoder = new TextDecoder();
  private fragment = '';
  private hexTail = '';
  private lines: Line[] = [];
  private cursors = new Map<string, number>();
  private alerts: Alert[] = [];
  private sequence = 0;
  private last = Date.now();
  private silent = false;
  constructor(private notify: (kind: string) => void) {}
  alert(kind: string, line: string) {
    const previous = this.alerts.at(-1);
    if (previous && previous.id > this.commandStart && previous.kind === kind && previous.line === line.slice(0, 240) && Date.now() - previous.at < 30000) {
      previous.count++;
      previous.id = ++this.sequence;
      previous.at = Date.now();
      if (previous.count === 3 || previous.count % 100 === 0) this.notify(kind + ' ×' + previous.count);
      return;
    }
    this.alerts.push({ count: 1, id: ++this.sequence, at: Date.now(), kind, line: line.slice(0, 240),
      before: this.lines.slice(-2).map(l => l.text.slice(0, 120)), after: [] });
    if (this.alerts.length > 48) this.alerts.shift();
    this.notify(kind);
  }
  idle(seconds: number) {
    if (seconds && !this.silent && Date.now() - this.last >= seconds * 1000) {
      this.alert('출력 없음', seconds + '초 이상');
      this.silent = true;
    }
  }
  beginCommand() {
    this.fragment = '';
    this.hexTail = '';
    this.decoder.decode();
    // 다른 명령에서 같은 오류가 다시 발생하면 별도 이벤트로 기록한다.
    this.commandStart = this.sequence;
  }
  private commandStart = 0;
  push(bytes: Uint8Array, rules: Rules) {
    this.last = Date.now();
    this.silent = false;
    if (rules.hex) {
      const hex = this.hexTail + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
      let index = hex.indexOf(rules.hex);
      while (index % 2 === 1) index = hex.indexOf(rules.hex, index + 1);
      if (index >= 0) this.alert('HEX 일치', rules.hex);
      this.hexTail = hex.slice(Math.max(0, hex.length - rules.hex.length + 2));
    } else this.hexTail = '';
    const parts = (this.fragment + this.decoder.decode(bytes, { stream: true })).split(/\r?\n/);
    this.fragment = parts.pop()!;
    // Retain overlap for markers split between chunks, even without a newline.
    if (this.fragment.length > 65536) {
      parts.push(this.fragment);
      this.fragment = this.fragment.slice(-Math.max(256, rules.text.length));
    }
    for (const part of parts) {
      const full = part.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim();
      if (!full) continue;
      if (/^DALBEAR_[a-f0-9]{32}:(?:start|exit:-?\d+)$/.test(full) || full.includes('& { [Console]::WriteLine(); $source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(')) continue;
      const rule = rulesByKind.find(([pattern]) => pattern.test(full));
      const position = rule ? full.search(rule[0]) : -1;
      const custom = rules.text ? full.indexOf(rules.text) : -1;
      const text = excerpt(full, position >= 0 ? position : custom, 512);
      const clipped = full.length > text.length;
      for (let i = this.alerts.length - 1; i >= 0 && this.alerts[i].after.length < 2; i--) this.alerts[i].after.push(text.slice(0, 120));
      const prev = this.lines.at(-1);
      if (!clipped && !prev?.clipped && prev?.text === text && prev.id > this.commandStart) { prev.count++; prev.id = ++this.sequence;
        if (rule) this.alert(rule[1], excerpt(full, position, 240));
        else if (custom >= 0) this.alert('문자열 일치', excerpt(full, custom, 240));
        continue; }
      if (rule) this.alert(rule[1], excerpt(full, position, 240));
      if (custom >= 0) this.alert('문자열 일치', excerpt(full, custom, 240));
      this.lines.push({ id: ++this.sequence, text, count: 1, clipped });
      if (this.lines.length > 200) this.lines.shift();
    }
  }
  events(after = 0) { return this.alerts.filter(e => e.id > after).slice(0, 6); }
  latest() { return this.alerts.slice(-6); }
  context(client: string, after = this.cursors.get(client) ?? 0) {
    const limit = typeof localStorage === "undefined" ? 3500 : Math.min(3500,Math.max(256,Number(localStorage.getItem("dx.context"))||3500));
    const fresh = this.lines.filter(l => l.id > after);
    const lines: string[] = [];
    let original = 0, size = 0;
    for (const line of fresh.slice().reverse()) {
      const text = line.text + (line.count > 1 ? ' ×' + line.count : '');
      if (size + text.length > limit || lines.length === 50) break;
      lines.unshift(text);
      original += line.text.length * line.count;
      size += text.length;
    }
    if (this.cursors.size >= 64) this.cursors.delete(this.cursors.keys().next().value!);
    this.cursors.set(client, this.sequence);
    return { cursor: this.sequence, lines, partial: this.fragment.slice(-256),
      truncated: this.fragment.length > 256 || fresh.some(line => line.clipped) || fresh.length > lines.length || (this.lines.length === 200 && after < this.lines[0].id),
      diagnostics: lines.map(diagnostic).filter(Boolean).slice(-3), events: this.alerts.filter(e => e.id > after).slice(-2),
      estimatedLineTokens: Math.ceil(size / 4), estimatedSavedTokens: Math.max(0, Math.floor((original - size) / 4)) };
  }
}
