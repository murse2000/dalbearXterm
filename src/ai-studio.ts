import type { AiApi, AiRequest } from './ai-panel';
import type { Assignments, Snapshot } from './monitor';
import { defaults, Rules, Stream } from './ai-events';
import { Workflows } from './ai-workflow';

type Message = { id: number; from: string; text: string; at: number; tabId?: string };
type View = { id: string; label: string; state: string; profile: { kind: string } };
export class Studio {
  rules: Rules = JSON.parse(localStorage.getItem('ai.rules') ?? 'null') ?? defaults;
  streams = new Map<string, Stream>();
  private mail = new Map<string, Message[]>();
  private counter = 0;
  private generation = 0;
  private exceeded = new Set<string>();
  flows: Workflows;
  render = () => {};
  constructor(private api: AiApi, private pins: Assignments, private busy: (id: string) => boolean, private notify?: (id: string, kind: string) => void) {
    this.flows = new Workflows(api, () => this.render());
  }
  reset() {
    this.generation++;
    this.mail.clear();
    this.streams.clear();
    this.exceeded.clear();
    this.flows.stop();
  }
  stream(id: string) {
    if (!this.streams.has(id)) this.streams.set(id, new Stream(kind => { this.notify?.(id, kind); this.render(); }));
    return this.streams.get(id)!;
  }
  forget(id: string) {
    if (this.streams.delete(id)) this.render();
  }
  samples(rows: {row: Snapshot['rows'][number]; cpu: string}[]) {
    const next = new Set<string>();
    for (const {row, cpu} of rows) {
      if (!row.tab || !this.streams.has(row.tab)) continue;
      for (const [kind, value, limit] of [['CPU', Number(cpu), this.rules.cpu], ['메모리(MiB)', (row.ram ?? 0) / 1048576, this.rules.ram]] as const) {
        if (!limit || !(value >= limit)) continue;
        const key = [row.tab,row.pid,row.start,kind].join('/');
        if (!this.exceeded.has(key)) this.stream(row.tab).alert(kind + ' 초과', row.name + ' ' + value.toFixed(1));
        next.add(key);
      }
    }
    this.exceeded = next;
  }
  private post(to: string, from: string, text: string, tabId?: string) {
    if (!this.mail.has(to) && this.mail.size >= 64) {
      const oldest = [...this.mail.keys()].find(id => id !== 'notes')!;
      this.mail.delete(oldest);
    }
    const list = this.mail.get(to) ?? [];
    const item = { id: ++this.counter, at: Date.now(), from, text, tabId };
    this.mail.set(to, [...list.slice(-39), item]);
    return item.id;
  }
  async handle(request: AiRequest, active: () => boolean, view?: View) {
    const a = JSON.parse(request.value);
    const op = request.action;
    const client = request.clientId!;
    const generation = this.generation;
    const deadline = Date.now() + (a.timeoutMs ?? 10000);
    const check = () => {
      if (!active() || generation !== this.generation) throw new Error('작업이 중단되었습니다.');
      if (view) this.pins.check(client, view.id);
    };
    check();
    switch (op) {
      case 'get_context': case 'list_events': case 'wait_for_event': {
        const stream = view && this.streams.get(view.id);
        if (!stream || !view) throw new Error('이 탭의 새 출력 공유를 켜세요.');
        if (op === 'get_context') return { tabId: view.id, name: view.label, kind: view.profile.kind, state: view.state, ...stream.context(client, a.after) };
        while (true) {
          check();
          if (this.streams.get(view.id) !== stream) throw new Error('출력 공유가 종료되었습니다.');
          const events = stream.events(a.after);
          if (events.length || op === 'list_events') return { events };
          if (Date.now() >= deadline) return { timedOut: true, events };
          await new Promise(resolve => setTimeout(resolve, 150));
        }
      }
      case 'list_workflows': return this.flows.definitions.map(w => ({ name: w.name, tools: w.steps.map(s => s.tool) }));
      case 'save_workflow': return this.flows.save(a.name, a.steps);
      case 'run_workflow': return this.flows.start(a.name, client, view?.id ?? this.pins.get(client)?.id);
      case 'get_workflow_status': {
        const report = this.flows.reports.find(r => r.runId === a.runId && r.client === client);
        if (!report) throw new Error('내 자동화 실행 ID를 확인하세요.');
        return report;
      }
      case 'read_ai_messages': return (this.mail.get(client) ?? []).filter(m => m.id > (a.after ?? 0)).slice(0, 6);
      case 'shared_notes':
        if (a.note) this.post('notes', client, a.note);
        return (this.mail.get('notes') ?? []).slice(-6);
    }
    const clients = async () => (await this.api.clients()).clients.filter(c => c.age < 60);
    const online = await clients();
    check();
    if (op === 'list_ai_sessions') return online.map(c => ({ ...c, assignment: this.pins.get(c.id) }));
    if (op === 'broadcast_message') {
      const targets = online.filter(c => c.id !== client);
      for (const c of targets) this.post(c.id, client, a.message);
      return { delivered: targets.length };
    }
    const dest = online.find(c => c.id === a.recipient && c.id !== client);
    if (!dest) throw new Error('다른 접속 중인 AI의 ID를 지정하세요.');
    if (op === 'wait_for_agent') {
      while (this.pins.get(dest.id)?.task?.progress !== 100) {
        if (Date.now() >= deadline) return { timedOut: true };
        await new Promise(resolve => setTimeout(resolve, 400));
        const connected = (await clients()).some(c => c.id === dest.id);
        check();
        if (!connected) return { disconnected: true };
      }
      return { done: true, task: this.pins.get(dest.id)?.task };
    }
    if (op === 'handoff_task') {
      const pin = this.pins.get(client);
      if (!view || view.state !== 'connected' || !pin?.automatic || pin.id !== view.id || this.busy(view.id) || this.pins.get(dest.id))
        throw new Error('선점한 유휴 탭과 할당되지 않은 AI를 선택하세요.');
      this.pins.release(client, view.id);
      this.pins.claim(dest.id, view.id, dest.label);
      if (pin.task) this.pins.task(dest.id, view.id, pin.task.name, pin.task.progress);
    } else if (op !== 'send_ai_message') throw new Error('지원하지 않는 조작입니다.');
    return { id: this.post(dest.id, client, a.message, view?.id) };
  }
}
