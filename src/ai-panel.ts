import { tr } from './i18n';
import { checkRole } from './desk-model';
export interface AiRequest {
  clientId?: string;
  clientLabel?: string;
  id: string;
  action: string;
  target: string;
  tabId: string | null;
  value: string;
  eol: 'cr' | 'lf' | 'crlf' | 'none';
  immediate: boolean;
  approvedAction: boolean;
  expires: number;
  resultWaitMs?: number | null;
}

export interface AiStartup { enabled: boolean; approveAllSends: boolean; approveAllActions: boolean; shareAllOutput: boolean }
export interface AiStatus extends AiStartup { command: string }
export interface AiApi {
  profile(): Promise<{available: string[]; profile: {name: string; enabled: string[]} | null}>;
  saveProfilePolicy(name: string, enabled: string[]): Promise<unknown>;
  workflowStep(body: object): Promise<{accepted: boolean; message: string; output?: string; exitCode?: number}>;
  clients(): Promise<import('./monitor').Clients>;
  snapshot(filter?: object): Promise<import('./monitor').Snapshot>;
  sshExec(id: string, command: string, timeoutMs: number): Promise<{ output: string; exitCode: number; truncated: boolean }>;
  fileOperation(id: string, operation: string, args: object): Promise<unknown>;
  startup(): Promise<AiStartup>;
  saveStartup(settings: AiStartup): Promise<AiStartup>;
  status(): Promise<AiStatus>;
  enable(enabled: boolean, startup?: AiStartup): Promise<AiStatus>;
  approveActions(enabled: boolean): Promise<AiStatus>;
  approveSends(enabled: boolean): Promise<AiStatus>;
  share(output: { title: string; text: string } | null): Promise<AiStatus>;
  watch(id: string, enabled: boolean): Promise<AiStatus>;
  watchAll(enabled: boolean): Promise<AiStatus>;
  renameTab(id: string, title: string): Promise<AiStatus>;
  forgetTab(id: string): Promise<AiStatus>;
  claim(id: string, immediate: boolean): Promise<boolean>;
  resolve(id: string, accepted: boolean, message: string, output?: string, exitCode?: number, truncated?: boolean): Promise<AiStatus>;
  onRequest(listener: (request: AiRequest | { id: string }) => void): void;
}

export type AiResult = string | { message: string; output: string; exitCode?: number; truncated?: boolean };

export const aiLabels: Record<string, string> = {
  get_context: '공유 출력 요약', list_events: '이벤트 목록', wait_for_event: '이벤트 대기',
  list_ai_sessions: 'AI 목록', send_ai_message: 'AI 메시지 전송', read_ai_messages: '수신함', broadcast_message: '전체 AI 알림',
  handoff_task: '작업 인계', wait_for_agent: 'AI 작업 대기', shared_notes: '공용 메모',
  list_workflows: '자동화 목록', save_workflow: '자동화 저장', run_workflow: '자동화 시작', get_workflow_status: '자동화 결과',
  list_workspaces: '작업 공간 목록', save_workspace: '작업 공간 저장', open_workspace: '작업 공간 복원', close_workspace: '작업 공간 닫기',
  list_saved_sessions: '저장된 연결 목록', get_connection_info: '연결 정보 조회', get_command_history: '실행 기록 공유',
  get_command_result: '실행 결과 공유', save_checkpoint: '체크포인트 저장', load_checkpoint: '체크포인트 공유',
  get_session_summary: '작업 요약 공유', get_last_error: '최근 오류 공유', list_serial_ports: '시리얼 포트 목록',
  wait_for_device: '장치 대기', send_and_receive: '시리얼 송수신', capture_serial: '시리얼 수집', serial_control: '시리얼 신호 설정',
  wait_for_pattern: '수신 패턴 대기', analyze_packets: '패킷 분석', list_processes: '프로세스 목록', get_process_tree: '프로세스 계보',
  get_resource_usage: '리소스 사용량', get_resource_alerts: '리소스 경고', detect_orphans: '고아 프로세스 확인',
  monitor_process: '프로세스 감시', run_ssh_command: 'SSH 명령 실행', list_remote_files: '원격 파일 목록', upload_file: '파일 업로드',
  download_file: '파일 다운로드', compare_files: '파일 비교', sync_directory: '디렉터리 동기화',
  claim_terminal: 'AI 탭 선점', release_terminal: 'AI 탭 반환', execute_batch: 'PowerShell 일괄 실행',
  cancel_command: '실행 중인 명령 중단', get_terminal_state: '터미널 상태 조회', set_task_status: '작업 진행률 갱신',
  rename_tab: '터미널 탭 이름 변경', create_connection: '새 터미널 연결',
  home: '홈 열기', switch_tab: '탭 이동', search: '터미널 검색', set_theme: '테마 변경',
  open_session: '저장된 세션 열기', new_ssh: 'SSH 연결 설정 열기', new_serial: '시리얼 연결 설정 열기',
  new_local: '로컬 터미널 열기', disconnect: '연결 종료', send_text: '터미널에 송신',
  run_command_async: '백그라운드 PowerShell 실행', cancel_job: '작업 중단', list_jobs: '작업 목록', get_job_output: '작업 출력', wait_for_job: '작업 완료 대기',
  send_batch: '명령 묶음 전송', run_command: 'PowerShell 명령 실행', set_split_layout: '화면 분할 배치 지정',
  show_local_ipv4: '로컬 IPv4 확인',
  connect_saved: '저장된 세션에 연결',
  show_sftp: 'SFTP 파일 목록 열기', show_settings: '터미널 설정 열기', toggle_split: '화면 분할 전환',
  show_palette: '명령 팔레트 열기', show_home_settings: '홈 꾸미기 열기', toggle_sidebar: '세션 패널 전환',
  refresh_ports: 'COM 포트 새로 고침', toggle_hex: 'HEX 출력 전환', show_signals: '시리얼 제어 신호 열기',
  choose_log: '로그 저장 위치 선택', stop_log: '로그 저장 종료', choose_upload: '업로드 파일 선택창 열기',
  close_tab: '탭 닫기', reconnect: '다시 연결', list_tabs: '열린 탭 확인', clear_terminal: '터미널 출력 지우기',
  read_output: '최근 터미널 출력 공유', send_key: '터미널 키 전송', send_hex: 'HEX 바이트 전송'
};

export function isAiSend(action: string): boolean {
  return ['run_command_async', 'cancel_job', 'send_text', 'send_batch', 'send_key', 'send_hex', 'run_command', 'execute_batch', 'cancel_command', 'send_and_receive', 'run_ssh_command'].includes(action);
}

export function mountAiPanel(api: AiApi, selection: () => { title: string; text: string }, prepare: (request: AiRequest) => { targetLabel?: string; destination?: string; preview?: string; execute(): Promise<AiResult> }, onStatus: (status: AiStatus) => void): void {
  const find = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const panel = find('ai-panel');
  const toggle = find<HTMLButtonElement>('ai-toggle');
  const power = find<HTMLButtonElement>('ai-power');
  const approveAll = find<HTMLButtonElement>('ai-approve-all');
  const approveActions = find<HTMLButtonElement>('ai-approve-actions');
  const watchAll = find<HTMLButtonElement>('ai-watch-all');
  const status = find('ai-status');
  const shared = find('ai-shared');
  const draft = find<HTMLTextAreaElement>('ai-selection');
  const share = find<HTMLButtonElement>('ai-share');
  const clear = find<HTMLButtonElement>('ai-clear');
  const config = find<HTMLButtonElement>('ai-config');
  const requests = find('ai-requests');
  const history = find('ai-history');
  const historyClear = find<HTMLButtonElement>('ai-history-clear');
  const cards = new Map<string, HTMLElement>();
  let enabled = false;
  let approveAllSends = false;
  let approveAllActions = false;
  let shareAllOutput = false;
  let command = '';
  function open(show: boolean) {
    panel.hidden = !show;
    toggle.setAttribute('aria-expanded', String(show));
  }
  function renderStatus() {
    power.textContent = tr(enabled ? 'MCP 끄기' : 'MCP 켜기');
    status.textContent = enabled ? [tr('MCP 연결 허용'), tr('전송') + ' · ' + tr(approveAllSends ? '전체' : '개별'),
      tr('앱 조작') + ' · ' + tr(approveAllActions ? '전체' : '개별')].join(' · ') : tr('MCP 꺼짐');
  }
  window.addEventListener('languagechange-ui', renderStatus);
  function update(answer: AiStatus) {
    enabled = answer.enabled;
    approveAllSends = answer.approveAllSends;
    approveAllActions = answer.approveAllActions;
    shareAllOutput = answer.shareAllOutput;
    command = answer.command;
    renderStatus();
    approveAll.hidden = approveActions.hidden = !enabled;
    approveActions.setAttribute('aria-pressed', String(approveAllActions));
    approveAll.setAttribute('aria-pressed', String(approveAllSends));
    watchAll.setAttribute('aria-pressed', String(shareAllOutput));
    find('ai-sharing').hidden = !enabled;
    toggle.classList.toggle('ai-online', enabled);
    onStatus(answer);
  }
  async function run(action: () => Promise<void>) {
    try { await action(); } catch (error) { status.textContent = tr((error as Error).message); }
  }
  function remove(id: string) {
    cards.get(id)?.remove(); cards.delete(id);
    toggle.textContent = cards.size ? `AI (${cards.size})` : 'AI';
  }
  function clearHistory() {
    history.replaceChildren();
    historyClear.hidden = true;
  }
  async function changeMode(action: () => Promise<AiStatus>) {
    power.disabled = approveAll.disabled = approveActions.disabled = watchAll.disabled = true;
    try {
      update(await action());
      if (!enabled) { shared.textContent = ''; shared.hidden = true; draft.value = ''; clearHistory(); for (const id of cards.keys()) remove(id); }
    } finally { power.disabled = approveAll.disabled = approveActions.disabled = watchAll.disabled = false; }
  }
  window.addEventListener('backend-reset',e=>{
    if((e as CustomEvent).detail)void run(()=>changeMode(()=>api.status()));
    else {for(const id of cards.keys())remove(id); shared.hidden=true;command='';}
  });
  toggle.hidden = false;
  const autoHide = find<HTMLInputElement>('ai-autohide');
  autoHide.checked = localStorage.getItem('ai.autohide') === 'true';
  autoHide.onchange = () => localStorage.setItem('ai.autohide', String(autoHide.checked));
  find('workspace').addEventListener('pointerdown', event => {
    if (autoHide.checked && !panel.hidden && !cards.size && (event.target as Element).closest('.terminal-wrap')) open(false);
  });
  toggle.onclick = () => open(Boolean(panel.hidden));
  find('ai-close').onclick = () => open(false);
  const startupDialog = find<HTMLDialogElement>('ai-startup-dialog');
  const startupEnable = find<HTMLInputElement>('ai-startup-enable');
  const startupSends = find<HTMLInputElement>('ai-startup-sends');
  const startupActions = find<HTMLInputElement>('ai-startup-actions');
  const startupOutput = find<HTMLInputElement>('ai-startup-output');
  const startupSave = find<HTMLButtonElement>('ai-startup-save');
  const startupError = find('ai-startup-error');
  startupEnable.onchange = () => { startupSends.disabled = startupActions.disabled = startupOutput.disabled = !startupEnable.checked; };
  find('ai-startup-open').onclick = () => { void run(async () => {
    const startup = await api.startup();
    startupEnable.checked = startup.enabled;
    startupSends.checked = startup.approveAllSends;
    startupActions.checked = startup.approveAllActions;
    startupOutput.checked = startup.shareAllOutput;
    startupSends.disabled = startupActions.disabled = startupOutput.disabled = !startup.enabled;
    startupError.hidden = true;
    startupDialog.showModal();
  }); };
  find('ai-startup-close').onclick = find('ai-startup-cancel').onclick = () => startupDialog.close();
  find<HTMLFormElement>('ai-startup-form').onsubmit = async event => {
    event.preventDefault();
    startupSave.disabled = true;
    startupError.hidden = true;
    try {
      await api.saveStartup({ enabled: startupEnable.checked, approveAllSends: startupSends.checked, approveAllActions: startupActions.checked, shareAllOutput: startupOutput.checked });
      startupDialog.close();
      status.textContent = tr('다음 앱 실행부터 시작 설정을 적용합니다.');
    } catch (error) {
      startupError.textContent = tr((error as Error).message);
      startupError.hidden = false;
    } finally { startupSave.disabled = false; }
  };
  historyClear.onclick = clearHistory;
  power.onclick = () => { void run(() => changeMode(() => api.enable(!enabled))); };
  approveActions.onclick = () => { void run(() => changeMode(() => api.approveActions(!approveAllActions))); };
  approveAll.onclick = () => { void run(() => changeMode(() => api.approveSends(!approveAllSends))); };
  watchAll.onclick = () => { void run(() => changeMode(() => api.watchAll(!shareAllOutput))); };
  config.onclick = () => { void run(async () => {
    if (!command) command = (await api.status()).command;
    await navigator.clipboard.writeText(JSON.stringify({ mcpServers: { dalbearXterm: { command, args: ['--mcp'] } } }, null, 2));
    status.textContent = tr('MCP 연결 설정을 복사했습니다.');
  }); };
  let title = '';
  find('ai-capture').onclick = () => { void run(async () => {
    const selected = selection();
    title = selected.title; draft.value = selected.text.slice(0, 16000);
    draft.focus();
  }); };
  share.onclick = () => { void run(async () => {
    if (!title || !draft.value.trim()) throw new Error(tr('터미널 출력을 선택한 뒤 가져오세요.'));
    await api.share({ title, text: draft.value });
    shared.textContent = `${title}\n${draft.value}`;
    shared.hidden = false;
    status.textContent = tr('선택한 출력을 MCP에 공유했습니다.');
  }); };
  clear.onclick = () => { void run(async () => { await api.share(null); shared.textContent = ''; shared.hidden = true; status.textContent = tr('공유한 출력을 지웠습니다.'); }); };
  api.onRequest(request => {
    if (!('action' in request)) { remove(request.id); return; }
    const card = document.createElement('article');
    card.className = 'ai-request'; card.dataset.requestId = request.id;
    const heading = document.createElement('strong'); heading.textContent = tr(aiLabels[request.action] ?? request.action);
    let prepared: ReturnType<typeof prepare>;
    try { checkRole(request.clientId,request.action); prepared = prepare(request); }
    catch (error) { void run(async () => { await api.resolve(request.id, false, (error as Error).message); }); return; }
    const batch = request.action === 'send_batch';
    const send = isAiSend(request.action);
    const detail = document.createElement('pre');
    const ending = batch || request.action === 'send_text' ? (request.eol === 'none' ? tr('줄 끝 없음') : request.eol.toUpperCase()) : '';
    const text = batch ? request.value.replace(/\r\n?/g, '\n') : request.value;
    detail.textContent = [request.clientLabel, [prepared.targetLabel ?? request.target, ending].filter(Boolean).join('  ·  '), prepared.destination, prepared.preview ?? text].filter(Boolean).join('\n');
    if(send && detail.textContent){
      const content=prepared.preview??text;
      const intent=/\b(remove-item|rm|del|rmdir|erase)\b/i.test(content)?tr('삭제 가능성'):
        /\b(set-content|out-file|copy-item|move-item|mkdir|touch)\b|>>?/.test(content)?tr('파일 변경 가능성'):
        /\b(test|pytest|jest|vitest|ctest)\b/i.test(content)?tr('테스트 실행'):
        /\b(build|cmake|make|cargo check)\b/i.test(content)?tr('빌드·검사'):tr('터미널 입력·실행');
      detail.textContent+=tr('\n예상 작업 · ')+intent;
      const paths=content.match(/(?:[A-Za-z]:[\\/]|\.{0,2}\/)[^\s"'|;]+/g);
      if(paths)detail.textContent+=tr('\n경로 후보 · ')+paths.slice(0,6).join(', ');
    }
    detail.hidden = !detail.textContent;
    const actions = document.createElement('div'); actions.className = 'ai-actions';
    const reject = document.createElement('button'); reject.textContent = tr('거절');
    const accept = document.createElement('button'); accept.textContent = send ? tr('승인하고 전송') : request.action === 'read_output' ? tr('승인하고 공유') : tr('승인');
    card.append(heading, detail);
    const respond = async (approved: boolean) => {
      accept.disabled = reject.disabled = true;
      try {
        if (!approved) { await api.resolve(request.id, false, tr('사용자가 요청을 거절했습니다.')); return; }
        if (Date.now() >= request.expires || !await api.claim(request.id, request.immediate)) {
          const message = request.approvedAction ? tr('요청이 만료되었거나 앱 조작 전체 승인이 해제되었습니다.')
            : send && request.immediate ? tr('요청이 만료되었거나 전체 전송 승인이 해제되었습니다.') : tr('요청이 만료되었습니다.');
          await api.resolve(request.id, false, message);
          throw new Error(message);
        }
        try {
          if (['run_command', 'execute_batch', 'run_ssh_command'].includes(request.action)) {
            heading.textContent = request.action === 'run_ssh_command' ? tr('SSH 실행 중') : tr('PowerShell 실행 중');
            card.querySelector('.ai-approval-reason')?.remove();
            card.querySelector('.ai-actions')?.remove();
            if (!cards.has(request.id)) { requests.append(card); cards.set(request.id, card); }
          }
          checkRole(request.clientId,request.action);
          const result = await prepared.execute();
          const { message, output, exitCode, truncated } = typeof result === 'string' ? { message: result, output: undefined } : result;
          if ((send || request.immediate) && enabled && !['list_jobs', 'wait_for_job', 'get_job_output', 'list_tabs', 'get_terminal_state', 'set_task_status', 'get_context', 'list_events', 'get_workflow_status'].includes(request.action)) {
            const completed = card.cloneNode(true) as HTMLElement;
            completed.removeAttribute('data-request-id'); completed.querySelector('.ai-actions')?.remove(); completed.querySelector('.ai-approval-reason')?.remove();
            const prefix = request.approvedAction ? tr('앱 조작 전체 승인') : tr('즉시 실행');
            completed.querySelector('strong')!.textContent = request.immediate ? (send ? `${tr('전체 승인 ·')} ${tr(message)}` : `${prefix} · ${heading.textContent}`) : tr(message);
            history.prepend(completed);
            historyClear.hidden = false;
            if (history.children.length > 6) history.lastElementChild?.remove();
          }
          await api.resolve(request.id, true, message, output, exitCode, truncated);
        }
        catch (error) { await api.resolve(request.id, false, (error as Error).message); throw error; }
      } finally { remove(request.id); }
    };
    if (request.immediate) { void run(() => respond(true)); return; }
    const reason = document.createElement('small');
    reason.className = 'ai-approval-reason';
    reason.textContent = ['run_command_async', 'run_command', 'execute_batch', 'run_ssh_command'].includes(request.action) ? tr('전송 승인 대기 · 실행한 명령의 출력을 AI에 반환합니다.')
      : ['get_command_history', 'get_command_result', 'get_last_error', 'get_session_summary', 'load_checkpoint'].includes(request.action)
        ? tr('기록 공유 승인 대기 · 이전 명령이나 결과를 AI에 공유합니다.')
      : send ? tr('전송 승인 대기 · 요청 시 개별 승인 모드였습니다.')
      : request.action === 'read_output' ? tr('출력 공유 승인 대기 · 기존 출력에 접근합니다.')
      : tr('앱 조작 승인 대기 · 요청 시 개별 승인 모드였습니다.');
    heading.after(reason);
    actions.append(reject, accept); card.append(actions); requests.append(card); cards.set(request.id, card);
    panel.scrollTop = 0;
    toggle.textContent = `AI (${cards.size})`;
    accept.onclick = () => { void run(() => respond(true)); };
    reject.onclick = () => { void run(() => respond(false)); };
  });
  void run(() => changeMode(async () => {
    const startup = await api.startup();
    return startup.enabled ? api.enable(true, startup) : api.status();
  }));
}
