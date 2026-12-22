import type { AiApi } from './ai-panel';

const retryable = ['wait_for_device', 'wait_for_pattern', 'compare_files', 'get_connection_info', 'get_resource_usage'];
export const allowed = [...retryable, 'run_command', 'run_ssh_command', 'capture_serial', 'send_and_receive', 'analyze_packets', 'upload_file', 'download_file', 'get_context'];
interface Step { tool: string; args: Record<string, unknown>; timeoutMs?: number; retries?: number; when?: string }
interface Workflow { name: string; steps: Step[] }
interface Report {
  runId: string; client: string; name: string; status: string; started: number; total: number;
  results: { tool: string; status: string; attempts: number; ms: number; exitCode?: number }[];
}
export function validate(name: string, steps: Step[]) {
  if (!name.trim() || name.length > 64 || !Array.isArray(steps) || !steps.length || steps.length > 20)
    throw new Error('자동화 이름과 1~20개 단계를 지정하세요.');
  for (const s of steps) {
    if (!s || !allowed.includes(s.tool) || !s.args || typeof s.args !== 'object' || Array.isArray(s.args)
      || Object.keys(s).some(k => !['tool','args','timeoutMs','retries','when'].includes(k))
      || !['always','success','failure'].includes(s.when ?? 'success')
      || (s.timeoutMs !== undefined && (!Number.isInteger(s.timeoutMs) || s.timeoutMs < 1000 || s.timeoutMs > 90000))
      || (s.retries !== undefined && (!Number.isInteger(s.retries) || s.retries < 0 || s.retries > 3 || (s.retries && !retryable.includes(s.tool)))))
      throw new Error('단계 형식, 조건, 시간 제한 또는 재시도 가능 도구를 확인하세요.');
  }
}
export class Workflows {
  definitions: Workflow[] = JSON.parse(localStorage.getItem('ai.workflows') ?? '[]');
  reports: Report[] = JSON.parse(localStorage.getItem('ai.reports') ?? '[]');
  constructor(private api: AiApi, private render: () => void) {
    for (const report of this.reports) if (report.status === 'running') report.status = 'interrupted';
  }
  save(name: string, steps: Step[], replace = false) {
    validate(name, steps);
    if (!replace && this.definitions.some(w => w.name === name)) throw new Error('같은 이름이 이미 있습니다.');
    const next = [{ name, steps }, ...this.definitions.filter(w => w.name !== name)];
    if (next.length > 30) throw new Error('최대 30개까지 저장할 수 있습니다.');
    localStorage.setItem('ai.workflows', JSON.stringify(next));
    this.definitions = next;
    this.render();
    return { name, count: steps.length };
  }
  stop() {
    for (const r of this.reports) if (r.status === 'running') r.status = 'interrupted';
    this.render();
  }
  start(name: string, client: string, tabId?: string) {
    const flow = this.definitions.find(w => w.name === name);
    if (!flow || this.reports.some(r => r.status === 'running')) throw new Error('자동화 이름을 확인하거나 실행 중인 작업이 끝날 때까지 기다리세요.');
    validate(name, flow.steps);
    const report: Report = { runId: crypto.randomUUID(), name, client, started: Date.now(), status: 'running', total: flow.steps.length, results: [] };
    this.reports = [report, ...this.reports].slice(0, 20);
    void this.execute(report, flow.steps, tabId);
    return { runId: report.runId };
  }
  private async execute(r: Report, steps: Step[], tabId?: string) {
    let ok = true;
    for (const step of steps) {
      if (r.status !== 'running') return;
      if (!ok && !step.when) break;
      if ((step.when === 'success' && !ok) || (step.when === 'failure' && ok)) {
        r.results.push({ tool: step.tool, status: 'skipped', attempts: 0, ms: 0 });
        continue;
      }
      const row: Report['results'][number] = { tool: step.tool, status: 'running', attempts: 0, ms: 0 };
      r.results.push(row);
      this.render();
      const start = Date.now();
      const args = { ...step.args };
      if (step.tool !== 'wait_for_device') args.tabId ??= tabId;
      ok = false;
      try {
        do {
          row.attempts++;
          const res = await this.api.workflowStep({ client: r.client, tool: step.tool, args, timeoutMs: step.timeoutMs ?? 30000 });
          if (!res.accepted || r.status !== 'running') break;
          row.exitCode = res.exitCode;
          const data = ['run_command','run_ssh_command'].includes(step.tool) ? {} : JSON.parse(res.output || '{}');
          ok = !res.exitCode && data?.matched !== false && data?.found !== false && data?.equal !== false && !data?.timedOut;
        } while (!ok && row.attempts <= (step.retries ?? 0));
      } catch { ok = false; }
      row.ms = Date.now() - start;
      row.status = ok ? 'success' : 'failed';
    }
    if (r.status === 'running') r.status = r.results.some(s => s.status === 'failed') ? 'failed' : 'success';
    this.render();
    localStorage.setItem('ai.reports', JSON.stringify(this.reports));
  }
}
