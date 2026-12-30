import { tr } from './i18n';
import type { AiApi } from './ai-panel';

export interface Clients {
  enabled: boolean; recovering: boolean; pending: number; approvals?: number;
  clients: { id: string; label: string; calls: number; ms: number | null; age: number }[];
}
interface Row {
  pid: number; parent: number; name: string; start: string; tab: string | null; orphan: boolean;
  cpu: number; threads: number; ram: number | null; handles: number | null;
}
export interface Snapshot { rows: Row[]; cores: number }

export class Assignments {
  private pins = new Map<string, { id: string; label: string; automatic: boolean; task?: { name: string; progress: number } }>();
  constructor(private changed?: () => void) {}
  get(client = '') { return this.pins.get(client); }
  owner(tab: string) { return [...this.pins].find(([, pin]) => pin.id === tab)?.[0]; }
  set(client: string, tab: string, label = client, automatic = false) {
    const owner = this.owner(tab);
    if (owner && owner !== client) throw new Error('다른 AI에 지정된 탭입니다.');
    if (tab) this.pins.set(client, { id: tab, label, automatic });
    else this.pins.delete(client);
    this.changed?.();
  }
  claim(client: string, tab: string, label: string) {
    if (this.get(client)) throw new Error('이미 지정된 탭이 있습니다.');
    this.set(client, tab, label, true);
  }
  release(client: string, tab: string) {
    const pin = this.get(client);
    if (!pin?.automatic || pin.id !== tab) throw new Error('직접 선점한 탭만 반환할 수 있습니다.');
    this.set(client, '');
  }
  task(client: string, tab: string, name: string, progress: number) {
    const pin = this.get(client);
    if (!pin || pin.id !== tab) throw new Error('먼저 작업 탭을 지정하거나 선점하세요.');
    if (typeof name !== 'string' || !name.trim() || name.length > 80 || /[\x00-\x1f]/.test(name)
        || !Number.isInteger(progress) || progress < 0 || progress > 100) throw new Error('작업명과 진행률(0~100)을 확인하세요.');
    pin.task = { name: name.trim(), progress };
    this.changed?.();
  }
  clear() { this.pins.clear(); }
  get size() { return this.pins.size; }
  offline(clients: Clients['clients']) {
    return [...this.pins].filter(([id]) => !clients.some(c => c.id === id));
  }
  check(client: string | undefined, tab: string) {
    const owner = this.owner(tab);
    const pin = this.get(client);
    if ((owner && owner !== client) || (pin && pin.id !== tab)) throw new Error('AI 세션에 지정된 탭을 확인하세요.');
  }
}

export class Samples {
  private history = new Map<string, { last: Row; time: number; orphanSince?: number; window: Row[] }>();
  update({ rows, cores }: Snapshot, now: number) {
    const live = new Set<string>();
    const results = rows.map(row => {
      const key = row.pid + '/' + row.start;
      live.add(key);
      const prev = this.history.get(key);
      const elapsed = prev ? now - prev.time : 0;
      const cpu = prev && elapsed > 0 ? Math.min(100, Math.max(0, (row.cpu - prev.last.cpu) * 100 / cores / elapsed)).toFixed(1) : '–';
      const orphanSince = row.orphan ? prev?.orphanSince ?? now : undefined;
      const window = prev?.window ?? [];
      window.push(row);
      if (window.length > 7) window.shift();
      const warnings: string[] = [];
      const orphan = orphanSince !== undefined && now - orphanSince >= 30000;
      if (orphan) warnings.push(tr('부모 종료 의심 PPID ') + row.parent);
      // 10초 간격으로 1분간 매번 증가하고 최소 증가량을 넘은 항목만 표시한다.
      const growing = (field: 'ram' | 'handles' | 'threads', threshold: number) => {
        const values = window.map(r => r[field]);
        return values.length === 7 && values.every((v, i) => v !== null && (!i || v > values[i - 1]!))
          && values[6]! - values[0]! >= threshold;
      };
      if (growing('ram', 64 * 1024 * 1024)) warnings.push(tr('메모리 누수 의심'));
      if (growing('handles', 100)) warnings.push(tr('핸들 누수 의심'));
      if (growing('threads', 10)) warnings.push(tr('스레드 누수 의심'));
      this.history.set(key, { last: row, time: now, orphanSince, window });
      return { row, cpu, warnings, orphan };
    });
    for (const key of this.history.keys()) if (!live.has(key)) this.history.delete(key);
    return results.sort((a, b) => b.warnings.length - a.warnings.length || a.row.pid - b.row.pid);
  }
}

let recent: ReturnType<Samples['update']> = [];
export async function processQuery(api: AiApi, action: string, args: { tabId?: string; pid?: number; processName?: string; offset?: number; timeoutMs?: number }, active: () => boolean) {
  const read = async () => (await api.snapshot(args)).rows.filter(row =>
    (!args.tabId || row.tab === args.tabId) && (!args.processName || row.name.toLowerCase() === args.processName.toLowerCase()));
  let rows = await read();
  if (action === 'monitor_process') {
    if (!args.pid && !args.processName) throw new Error('PID 또는 실행 파일 이름을 지정하세요.');
    const first = rows.filter(r => !args.pid || r.pid === args.pid);
    const end = performance.now() + (args.timeoutMs ?? 10000);
    while (performance.now() < end) {
      await new Promise(resolve => setTimeout(resolve, Math.min(500, end - performance.now())));
      if (!active()) throw new Error('감시가 중단되었습니다.');
      const current = (await read()).filter(r => !args.pid || r.pid === args.pid);
      const before = new Map(first.map(r => [r.pid, r.start]));
      const after = new Map(current.map(r => [r.pid, r.start]));
      const exited = first.filter(r => after.get(r.pid) !== r.start);
      const created = current.filter(r => before.get(r.pid) !== r.start);
      if (exited.length || created.length) return { exited: exited.map(r => r.pid), created: created.map(r => r.pid) };
    }
    return { timedOut: true };
  }
  const children = new Map<number, number[]>();
  if (action === 'get_process_tree') {
    for (const row of rows) {
      if (row.orphan) continue;
      const list = children.get(row.parent);
      if (list) list.push(row.pid);
      else children.set(row.parent, [row.pid]);
    }
  }
  if (args.pid !== undefined) {
    // Set iteration visits newly discovered descendants and suppresses cycles.
    const ids = new Set([args.pid]);
    for (const parent of ids) for (const child of children.get(parent) ?? []) ids.add(child);
    rows = rows.filter(row => ids.has(row.pid));
  }
  const samples = new Map(recent.map(item => [item.row.pid, item]));
  const results = rows.map(r => {
    const last = samples.get(r.pid);
    const sample = last?.row.start === r.start ? last : undefined;
    if (action === 'get_resource_alerts' && !sample?.warnings.length) return null;
    if (action === 'detect_orphans' && (!r.orphan || !sample?.orphan)) return null;
    const base = { pid: r.pid, parentPid: r.parent, name: r.name, tabId: r.tab };
    if (action === 'get_process_tree') return { ...base, children: children.get(r.pid) ?? [] };
    if (action === 'list_processes') return base;
    return { ...base, cpuPercent: sample && sample.cpu !== '–' ? Number(sample.cpu) : null, cpuMs: r.cpu,
      memoryBytes: r.ram, handles: r.handles, threads: r.threads, warnings: sample?.warnings ?? [] };
  }).filter(r => r !== null);
  const start = args.offset ?? 0;
  return { total: results.length, entries: results.slice(start, start + 30) };
}

export function mountMonitor(api: AiApi, pins: Assignments, tabs: () => Map<string, string>, globalPin: () => string | undefined, sampled: (rows: ReturnType<Samples['update']>) => void, dashboard: (state: Clients) => void, disposable: (id: string) => boolean = () => false) {
  const panel = document.getElementById('ai-panel')!;
  const details = document.querySelector<HTMLDetailsElement>('#ai-monitor')!;
  const summary = document.getElementById('monitor-summary')!;
  const clients = document.getElementById('monitor-clients')!;
  const processes = document.getElementById('monitor-processes')!;
  const samples = new Samples();
  let warnings = 0;
  let total = 0;
  let busy = false;
  let next = 0;
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const labels = tabs();
      if (performance.now() >= next) {
        next = performance.now() + 10000;
        try {
          const results = samples.update(await api.snapshot(), performance.now());
          recent = results;
          sampled(results);
          total = results.length;
          warnings = results.filter(r => r.warnings.length).length;
          document.getElementById('ai-toggle')!.classList.toggle('has-warning', warnings > 0);
          processes.textContent = results.map(({ row: r, cpu, warnings }) => {
            const title = r.tab ? labels.get(r.tab) ?? r.tab : r.orphan ? tr('부모 확인 불가') : tr('앱');
            const ram = r.ram === null ? '–' : (r.ram / 1048576).toFixed(1);
            return [warnings.length ? '⚠ ' + warnings.join(' · ') : '', title + ' · ' + r.name + ' #' + r.pid,
              'CPU ' + cpu + '% · ' + ram + tr(' MB · 핸들 ') + (r.handles ?? '–') + tr(' · 스레드 ') + r.threads].filter(Boolean).join('\n');
          }).join('\n\n');
        } catch {
          recent = [];
          sampled([]);
          total = warnings = 0;
          processes.textContent = tr('프로세스 조회 실패 · 10초 후 다시 시도합니다.');
        }
      }
      // Continue heartbeat and cleanup while the panel is collapsed.
      const state = await api.clients();
      for (const [id, pin] of pins.offline(state.clients)) if (!state.recovering && pin.automatic && !disposable(pin.id)) pins.release(id, pin.id);
      dashboard(state);
      const approvals = state.approvals ?? state.pending;
      const queue = tr(' · 승인 대기 ') + approvals + tr(' · 처리 중 ') + (state.pending - approvals);
      document.getElementById('ai-toggle')!.title = state.recovering ? tr('MCP 복구 중') :
        state.enabled ? 'MCP · AI ' + state.clients.length + queue : tr('AI 작업 영역');
      const status = state.recovering ? tr('복구 중') : state.enabled ? tr('연결 허용') : tr('꺼짐');
      summary.textContent = 'MCP ' + status + ' · AI ' + state.clients.length + queue + tr(' · 프로세스 ') + total + (warnings ? ' · ⚠ ' + warnings : '');
      if (!details.open || clients.contains(document.activeElement)) return;
      clients.replaceChildren();
      for (const [id, pin] of pins.offline(state.clients)) {
        if (disposable(pin.id)) {
          clients.append(pin.label + tr(' · 연결 끊김 · 임시 탭 정리 대기'));
          continue;
        }
        const release = document.createElement('button');
        release.textContent = pin.label + tr(' · 연결 끊김 · 탭 지정 해제');
        release.onclick = () => { pins.set(id, ''); release.remove(); void refresh(); };
        clients.append(release);
      }
      if (globalPin()) clients.append(tr('전체 탭 고정을 해제하면 AI별로 지정할 수 있습니다.'));
      for (const c of state.clients.sort((a, b) => a.label.localeCompare(b.label))) {
        const label = document.createElement('label');
        label.textContent = c.label + (c.age > 35 ? tr(' · 응답 지연') : tr(' · 연결')) + ' · ' + c.calls + tr('회 · ') + (c.ms ?? '–') + ' ms';
        const select = document.createElement('select');
        const pin = pins.get(c.id);
        const selected = pin?.id;
        if (pin?.automatic) label.append(tr(' · 선점'));
        if (pin?.task) {
          const task = document.createElement('div');
          task.textContent = pin.task.name + ' · ' + pin.task.progress + '%';
          label.append(task);
        }
        select.add(new Option(tr('전송 탭 미지정'), ''));
        if (selected && !labels.has(selected)) select.add(new Option(tr('닫힌 탭 · 전송 중지'), selected));
        for (const [id, title] of labels) {
          const option = new Option(title + ' · ' + id.slice(0, 8), id);
          option.disabled = !!pins.owner(id) && selected !== id;
          select.add(option);
        }
        select.value = selected ?? '';
        select.disabled = !!(selected && disposable(selected)) || !!globalPin() || c.id === 'legacy';
        select.onchange = () => {
          if (!globalPin() && !(selected && disposable(selected))) pins.set(c.id, select.value, c.label);
          select.blur();
          void refresh();
        };
        label.append(select);
        clients.append(label);
      }
    } catch (e) { summary.textContent = tr('모니터 · ') + (e as Error).message; }
    finally { busy = false; }
  }
  details.ontoggle = () => { void refresh(); };
  new MutationObserver(() => { void refresh(); }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  setInterval(() => { if (!panel.hidden || pins.size || performance.now() >= next) void refresh(); }, 2000);
}
