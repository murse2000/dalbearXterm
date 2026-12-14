export interface AiRequest {
  id: string;
  action: string;
  target: string;
  tabId: string | null;
  value: string;
  eol: 'cr' | 'lf' | 'crlf' | 'none';
  immediate: boolean;
  approvedAction: boolean;
  expires: number;
}

export interface AiStartup { enabled: boolean; approveAllSends: boolean; approveAllActions: boolean; shareAllOutput: boolean }
export interface AiStatus extends AiStartup { command: string }
export interface AiApi {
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
  home: '홈 열기', switch_tab: '탭 이동', search: '터미널 검색', set_theme: '테마 변경',
  open_session: '저장된 세션 열기', new_ssh: 'SSH 연결 설정 열기', new_serial: '시리얼 연결 설정 열기',
  new_local: '로컬 터미널 열기', disconnect: '연결 종료', send_text: '터미널에 송신',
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
  return ['send_text', 'send_batch', 'send_key', 'send_hex', 'run_command'].includes(action);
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
  function update(answer: AiStatus) {
    enabled = answer.enabled;
    approveAllSends = answer.approveAllSends;
    approveAllActions = answer.approveAllActions;
    shareAllOutput = answer.shareAllOutput;
    command = answer.command;
    power.textContent = enabled ? 'MCP 끄기' : 'MCP 켜기';
    approveAll.hidden = approveActions.hidden = !enabled;
    approveActions.setAttribute('aria-pressed', String(approveAllActions));
    approveAll.setAttribute('aria-pressed', String(approveAllSends));
    watchAll.setAttribute('aria-pressed', String(shareAllOutput));
    status.textContent = enabled ? `MCP 연결 허용 중 · 전송 ${approveAllSends ? '전체' : '개별'} 승인 · 앱 조작 ${approveAllActions ? '전체' : '개별'} 승인` : 'MCP 꺼짐';
    find('ai-sharing').hidden = !enabled;
    toggle.classList.toggle('ai-online', enabled);
    onStatus(answer);
  }
  async function run(action: () => Promise<void>) {
    try { await action(); } catch (error) { status.textContent = (error as Error).message; }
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
  toggle.hidden = false;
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
  find('ai-startup-cancel').onclick = () => startupDialog.close();
  find<HTMLFormElement>('ai-startup-form').onsubmit = async event => {
    event.preventDefault();
    startupSave.disabled = true;
    startupError.hidden = true;
    try {
      await api.saveStartup({ enabled: startupEnable.checked, approveAllSends: startupSends.checked, approveAllActions: startupActions.checked, shareAllOutput: startupOutput.checked });
      startupDialog.close();
      status.textContent = '다음 앱 실행부터 시작 설정을 적용합니다.';
    } catch (error) {
      startupError.textContent = (error as Error).message;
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
    status.textContent = 'MCP 연결 설정을 복사했습니다.';
  }); };
  let title = '';
  find('ai-capture').onclick = () => { void run(async () => {
    const selected = selection();
    title = selected.title; draft.value = selected.text.slice(0, 16000);
    draft.focus();
  }); };
  share.onclick = () => { void run(async () => {
    if (!title || !draft.value.trim()) throw new Error('터미널 출력을 선택한 뒤 가져오세요.');
    await api.share({ title, text: draft.value });
    shared.textContent = `${title}\n${draft.value}`;
    shared.hidden = false;
    status.textContent = '선택한 출력을 MCP에 공유했습니다.';
  }); };
  clear.onclick = () => { void run(async () => { await api.share(null); shared.textContent = ''; shared.hidden = true; status.textContent = '공유한 출력을 지웠습니다.'; }); };
  api.onRequest(request => {
    if (!('action' in request)) { remove(request.id); return; }
    const card = document.createElement('article');
    card.className = 'ai-request'; card.dataset.requestId = request.id;
    const heading = document.createElement('strong'); heading.textContent = aiLabels[request.action] ?? request.action;
    let prepared: ReturnType<typeof prepare>;
    try { prepared = prepare(request); }
    catch (error) { void run(async () => { await api.resolve(request.id, false, (error as Error).message); }); return; }
    const batch = request.action === 'send_batch';
    const send = isAiSend(request.action);
    const detail = document.createElement('pre');
    const ending = batch || request.action === 'send_text' ? (request.eol === 'none' ? '줄 끝 없음' : request.eol.toUpperCase()) : '';
    const text = batch ? request.value.replace(/\r\n?/g, '\n') : request.value;
    detail.textContent = [[prepared.targetLabel ?? request.target, ending].filter(Boolean).join('  ·  '), prepared.destination, prepared.preview ?? text].filter(Boolean).join('\n');
    detail.hidden = !detail.textContent;
    const actions = document.createElement('div'); actions.className = 'ai-actions';
    const reject = document.createElement('button'); reject.textContent = '거절';
    const accept = document.createElement('button'); accept.textContent = send ? '승인하고 전송' : request.action === 'read_output' ? '승인하고 공유' : '승인';
    card.append(heading, detail);
    const respond = async (approved: boolean) => {
      accept.disabled = reject.disabled = true;
      try {
        if (!approved) { await api.resolve(request.id, false, '사용자가 요청을 거절했습니다.'); return; }
        if (Date.now() >= request.expires || !await api.claim(request.id, request.immediate)) {
          const message = request.approvedAction ? '요청이 만료되었거나 앱 조작 전체 승인이 해제되었습니다.'
            : send && request.immediate ? '요청이 만료되었거나 전체 전송 승인이 해제되었습니다.' : '요청이 만료되었습니다.';
          await api.resolve(request.id, false, message);
          throw new Error(message);
        }
        try {
          if (request.action === 'run_command') {
            heading.textContent = 'PowerShell 실행 중';
            card.querySelector('.ai-approval-reason')?.remove();
            card.querySelector('.ai-actions')?.remove();
            if (!cards.has(request.id)) { requests.append(card); cards.set(request.id, card); }
          }
          const result = await prepared.execute();
          const { message, output, exitCode, truncated } = typeof result === 'string' ? { message: result, output: undefined } : result;
          if ((send || request.immediate) && enabled && request.action !== 'list_tabs') {
            const completed = card.cloneNode(true) as HTMLElement;
            completed.removeAttribute('data-request-id'); completed.querySelector('.ai-actions')?.remove(); completed.querySelector('.ai-approval-reason')?.remove();
            const prefix = request.approvedAction ? '앱 조작 전체 승인' : '즉시 실행';
            completed.querySelector('strong')!.textContent = request.immediate ? (send ? `전체 승인 · ${message}` : `${prefix} · ${heading.textContent}`) : message;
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
    reason.textContent = request.action === 'run_command' ? '전송 승인 대기 · 실행한 명령의 출력을 AI에 반환합니다.'
      : send ? '전송 승인 대기 · 요청 시 개별 승인 모드였습니다.'
      : request.action === 'read_output' ? '출력 공유 승인 대기 · 기존 출력에 접근합니다.'
      : '앱 조작 승인 대기 · 요청 시 개별 승인 모드였습니다.';
    heading.after(reason);
    actions.append(reject, accept); card.append(actions); requests.append(card); cards.set(request.id, card);
    toggle.textContent = `AI (${cards.size})`;
    accept.onclick = () => { void run(() => respond(true)); };
    reject.onclick = () => { void run(() => respond(false)); };
  });
  void run(() => changeMode(async () => {
    const startup = await api.startup();
    return startup.enabled ? api.enable(true, startup) : api.status();
  }));
}
