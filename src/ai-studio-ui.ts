import { tr } from './i18n';
import type { AiApi } from './ai-panel';
import type { Studio } from './ai-studio';
import { allowed } from './ai-workflow';

const base = 'list_tabs request_app_action get_terminal_state run_command run_command_async list_jobs get_job_output wait_for_job cancel_job read_live_output wait_for_output search_output get_context list_events wait_for_event cancel_command execute_batch list_workflows run_workflow save_workflow get_workflow_status'.split(' ');
const groups: Record<string, RegExp> = {
  '기본': /^$/, '펌웨어': /serial|device|pattern|packet|send_and_receive|connection/,
  '서버': /ssh|remote|file|directory|process|resource|orphan|connection/,
  'AI 협업': /_ai_|message|handoff|agent|notes|task|terminal|checkpoint|workspace|split_layout/
};
export function mountStudio(api: AiApi, studio: Studio, active: () => string | undefined) {
  const get = (id: string) => document.getElementById('ai-' + id)!;
  const input = (id: string) => get(id) as HTMLInputElement;
  const preset = get('preset') as HTMLSelectElement;
  const select = get('flows') as HTMLSelectElement;
  const panel = get('studio') as HTMLDetailsElement;
  const flows = studio.flows;
  const feedback = get('feedback');
  function click(id: string, action: () => string | Promise<string>) {
    get(id).onclick = async () => {
      try { feedback.textContent = await action(); }
      catch (e) { feedback.textContent = String(e); }
    };
  }
  let boxes: HTMLInputElement[] = [];
  input('tool-filter').oninput = () => {
    const query = input('tool-filter').value.trim().toLowerCase();
    for (const box of boxes) box.parentElement!.hidden = !box.value.includes(query);
  };
  panel.ontoggle = async () => {
    if (!panel.open || boxes.length) return;
    try {
      const { available, profile } = await api.profile();
      preset.value = profile?.name ?? '전체';
      boxes = available.map(name => {
        const box = document.createElement('input');
        box.type = 'checkbox'; box.value = name;
        box.checked = !profile || profile.enabled.includes(name);
        box.onchange = () => { preset.value = '사용자 지정'; };
        const label = document.createElement('label');
        label.append(box, name);
        get('tools').append(label);
        return box;
      });
    } catch (e) { feedback.textContent = String(e); }
  };
  preset.onchange = () => {
    if (preset.value === '사용자 지정') return;
    for (const b of boxes) b.checked = preset.value === '전체' || base.includes(b.value) || groups[preset.value].test(b.value);
  };
  click('apply', async () => {
    if (!boxes.length) throw new Error(tr('도구 목록을 먼저 불러오세요.'));
    const enabled = boxes.filter(b => b.checked).map(b => b.value);
    await api.saveProfilePolicy(preset.value, enabled);
    return enabled.length + tr('개 도구 적용됨');
  });
  for (const [id, value] of Object.entries(studio.rules)) input(id).value = String(value);
  click('rules', () => {
    const hex = input('hex').value.replace(/\s/g, '').toLowerCase();
    if (!/^(?:[a-f0-9]{2})*$/.test(hex)) throw new Error(tr('HEX를 두 자리씩 입력하세요.'));
    const [idle,cpu,ram] = ['idle','cpu','ram'].map(k => {
      if (!input(k).checkValidity()) throw new Error(tr('감지 기준을 확인하세요.'));
      return Number(input(k).value);
    });
    studio.rules = { text: input('text').value, hex, idle, cpu, ram };
    localStorage.setItem('ai.rules', JSON.stringify(studio.rules));
    return tr('감지 조건 저장됨');
  });
  input('steps').title = allowed.join(', ');
  function load() {
    const flow = flows.definitions.find(w => w.name === select.value);
    input('flow-name').value = flow?.name ?? '';
    input('steps').value = JSON.stringify(flow?.steps ?? [{ tool: 'get_connection_info', args: {} }], null, 2);
  }
  select.onchange = load;
  function save() {
    const name = input('flow-name').value.trim();
    flows.save(name, JSON.parse(input('steps').value), select.value === name);
    refresh();
    select.value = name;
    return name;
  }
  click('save-flow', () => save() + tr(' 저장됨'));
  click('run-flow', () => {
    const tab = active();
    if (!tab) throw new Error(tr('실행할 탭을 선택하세요.'));
    return flows.start(save(), 'manual', tab).runId;
  });
  click('stop-flow', () => { flows.stop(); return tr('진행 중인 단계 이후 중지합니다.'); });
  let scheduled = false;
  const labels: Record<string, string> = { running: '실행 중', success: '성공', failed: '실패', skipped: '건너뜀', interrupted: '중지' };
  function refresh() {
    scheduled = false;
    const value = select.value;
    select.replaceChildren(new Option(tr('새 자동화'), ''), ...flows.definitions.map(w => new Option(w.name, w.name)));
    select.value = value;
    const recent = [...studio.streams].flatMap(([id,s]) => s.latest().map(e => ({ ...e, id }))).sort((a,b) => b.at - a.at).slice(0, 6);
    get('badge').textContent = flows.reports[0]?.status === 'running' ? tr('실행 중') : recent[0]?.kind ?? '';
    get('events').textContent = recent.map(e => new Date(e.at).toLocaleTimeString() + ' ' + e.id.slice(0, 6) + ' ' + e.kind + (e.count > 1 ? ' ×' + e.count : '') + ' ' + e.line).join('\n');
    get('reports').textContent = flows.reports.map(r => r.name + ' · ' + tr(labels[r.status]) + ' ' + r.results.length + '/' + r.total + '\n' + new Date(r.started).toLocaleString()
      + '\n' + r.results.map(s => s.tool + ' ' + tr(labels[s.status]) + ' ' + s.ms + 'ms' + (s.attempts > 1 ? ' ×' + s.attempts : '') + (s.exitCode == null ? '' : tr(' 코드 ') + s.exitCode)).join('\n')).join('\n\n');
  }
  window.addEventListener('languagechange-ui', refresh);
  studio.render = () => {
    if (!scheduled) { scheduled = true; setTimeout(refresh, 250); }
  };
  refresh();
  load();
}
