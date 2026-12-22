import { encodeSend, type Api } from './model';

interface SerialArgs {
  path?: string; serialNumber?: string; timeoutMs?: number; data?: string; pattern?: string;
  format?: 'hex' | 'text'; eol?: string; delimiter?: string;
}

export async function waitDevice(api: Api, args: SerialArgs, active: () => boolean) {
  if (!args.path && !args.serialNumber) throw new Error('COM 포트 또는 USB 일련번호를 지정하세요.');
  const end = performance.now() + (args.timeoutMs ?? 10000);
  do {
    if (!active()) throw new Error('장치 대기가 취소되었습니다.');
    const port = (await api.ports()).find(p => (!args.path || p.path.toLowerCase() === args.path.toLowerCase())
      && (!args.serialNumber || p.serialNumber === args.serialNumber));
    if (port) return { found: true, port };
    await new Promise(resolve => setTimeout(resolve, Math.min(500, end - performance.now())));
  } while (performance.now() < end);
  return { found: false };
}

const pending = new Map<string, (error: Error) => void>();
export function stopCapture(id: string) {
  pending.get(id)?.(new Error('출력 공유 또는 연결이 종료되었습니다.'));
}

// 패턴이 두 수신 블록에 걸쳐 있어도 원본 바이트에서 찾는다.
export class SerialBuffer {
  bytes = new Uint8Array(65536);
  length = 0;
  packets = new Map<string, { count: number; first: number; last: number }>();
  private start = 0;
  constructor(private pattern?: Uint8Array, private analyze = false) {}
  add(chunk: Uint8Array, now: number) {
    const before = this.length;
    const n = Math.min(chunk.length, this.bytes.length - this.length);
    this.bytes.set(chunk.subarray(0, n), this.length);
    this.length += n;
    const marker = this.pattern;
    if (!marker?.length) return false;
    for (let i = Math.max(this.start, before - marker.length + 1); i + marker.length <= this.length; i++) {
      if (this.bytes[i] !== marker[0] || !marker.every((v,j) => this.bytes[i+j] === v)) continue;
      if (!this.analyze) return true;
      const key = hex(this.bytes.subarray(this.start, i));
      const item = this.packets.get(key) ?? { count: 0, first: now, last: now };
      item.count++; item.last = now;
      this.packets.set(key, item);
      this.start = i + marker.length;
      i = this.start - 1;
    }
    return false;
  }
  stats() {
    const packets = [...this.packets].map(([dataHex, p]) => ({
      dataHex: dataHex.slice(0, 256), truncated: dataHex.length > 256, count: p.count,
      meanIntervalMs: p.count > 1 ? Math.round((p.last - p.first) / (p.count - 1)) : null
    }));
    return { packets: packets.sort((a,b) => b.count - a.count).slice(0, 30), unique: packets.length, partialBytes: this.length - this.start };
  }
}
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(' ');

export async function serialRead(api: Api, id: string, action: string, args: SerialArgs, shared: () => boolean) {
  if (!shared()) throw new Error('먼저 해당 탭의 새 출력 공유를 켜세요.');
  if (pending.has(id)) throw new Error('이 탭에서 이미 수신 대기 중입니다.');
  const format = args.format ?? 'text';
  const analyze = action === 'analyze_packets';
  const raw = args.pattern ?? args.delimiter;
  const marker = raw ? encodeSend(raw, format, 'none') : analyze ? Uint8Array.of(10) : undefined;
  if (marker && (!marker.length || marker.length > 256)) throw new Error('패턴 길이는 1~256바이트입니다.');
  const buffer = new SerialBuffer(marker, analyze);
  const send = action === 'send_and_receive';
  const bytes = send ? new Uint8Array([...encodeSend(args.data!, format, 'none'), ...encodeSend('', 'text', args.eol ?? 'none')]) : undefined;
  if (bytes && !bytes.length) throw new Error('송신 데이터가 비었습니다.');
  let finish!: (matched: boolean) => void;
  let fail!: (error: Error) => void;
  const done = new Promise<boolean>((resolve, reject) => { finish = resolve; fail = reject; });
  pending.set(id, fail);
  let full = false;
  const off = api.onEvent(e => {
    if (e.id !== id) return;
    if (!shared() || (e.type === 'state' && e.state !== 'connected')) return stopCapture(id);
    if (e.type !== 'data' || e.received === false) return;
    const found = buffer.add(e.bytes, performance.now());
    full = buffer.length === buffer.bytes.length;
    if (found || full || (send && !marker && buffer.length)) finish(found);
  });
  const timer = setTimeout(() => finish(false), args.timeoutMs ?? 2000);
  try {
    const [matched] = await Promise.all([done, bytes ? api.write(id, bytes) : Promise.resolve()]);
    if (!shared()) throw new Error('출력 공유가 중지되었습니다.');
    if (analyze) return { bytes: buffer.length, truncated: full, ...buffer.stats() };
    const data = buffer.bytes.subarray(0, Math.min(buffer.length, format === 'hex' ? 4800 : 2400));
    return { bytes: buffer.length, matched: marker ? matched : undefined, timedOut: !full && !matched && (!!marker || (send && !buffer.length)), truncated: full || data.length < buffer.length,
      format, data: format === 'hex' ? hex(data) : new TextDecoder().decode(data) };
  } finally { clearTimeout(timer); off(); pending.delete(id); }
}
