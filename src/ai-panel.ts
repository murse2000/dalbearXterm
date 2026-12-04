export interface AiRequest {
  id: string;
  action: string;
  target: string;
  value: string;
  eol: 'cr' | 'lf' | 'crlf' | 'none';
  immediate: boolean;
  expires: number;
}

interface AiStatus { enabled: boolean; command: string }
export interface AiApi {
  status(): Promise<AiStatus>;
  enable(enabled: boolean): Promise<AiStatus>;
  share(output: { title: string; text: string } | null): Promise<AiStatus>;
  watch(id: string, enabled: boolean, title: string): Promise<AiStatus>;
  claim(id: string, immediate: boolean): Promise<boolean>;
  resolve(id: string, accepted: boolean, message: string, output?: string): Promise<AiStatus>;
  onRequest(listener: (request: AiRequest | { id: string }) => void): void;
}

export type AiResult = string | { message: string; output: string };

export const aiLabels: Record<string, string> = {
  home: '홈 열기', switch_tab: '탭 이동', search: '터미널 검색', set_theme: '테마 변경',
  open_session: '저장된 세션 열기', new_ssh: 'SSH 연결 설정 열기', new_serial: '시리얼 연결 설정 열기',
  new_local: '로컬 터미널 열기', disconnect: '연결 종료', send_text: '터미널에 송신',
  show_local_ipv4: '로컬 IPv4 확인',
  connect_saved: '저장된 세션에 연결',
  show_sftp: 'SFTP 파일 목록 열기', show_settings: '터미널 설정 열기', toggle_split: '화면 분할 전환',
  show_palette: '명령 팔레트 열기', show_home_settings: '홈 꾸미기 열기', toggle_sidebar: '세션 패널 전환',
  refresh_ports: 'COM 포트 새로 고침', toggle_hex: 'HEX 출력 전환', show_signals: '시리얼 제어 신호 열기',
  choose_log: '로그 저장 위치 선택', stop_log: '로그 저장 종료', choose_upload: '업로드 파일 선택창 열기',
  close_tab: '탭 닫기', reconnect: '다시 연결', list_tabs: '열린 탭 확인', clear_terminal: '터미널 출력 지우기',
  read_output: '최근 터미널 출력 공유', send_key: '터미널 키 전송', send_hex: 'HEX 바이트 전송'
};

export function mountAiPanel(api: AiApi, selection: () => { title: string; text: string }, prepare: (request: AiRequest) => { destination?: string; preview?: string; execute(): Promise<AiResult> }, onEnabled: (enabled: boolean) => void): void {
  const find = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const panel = find('ai-panel');
  const toggle = find<HTMLButtonElement>('ai-toggle');
  const power = find<HTMLButtonElement>('ai-power');
  const status = find('ai-status');
  const shared = find('ai-shared');
  const draft = find<HTMLTextAreaElement>('ai-selection');
  const share = find<HTMLButtonElement>('ai-share');
  const clear = find<HTMLButtonElement>('ai-clear');
  const config = find<HTMLButtonElement>('ai-config');
  const requests = find('ai-requests');
  const history = find('ai-history');
  const cards = new Map<string, HTMLElement>();
  let enabled = false;
  let command = '';
  function open(show: boolean) {
    panel.hidden = !show;
    toggle.setAttribute('aria-expanded', String(show));
  }
  function update(answer: AiStatus) {
    enabled = answer.enabled;
    command = answer.command;
    power.textContent = enabled ? 'MCP 끄기' : 'MCP 켜기';
    status.textContent = enabled ? 'MCP 연결 허용 중 · 화면 조작과 로컬 IP 조회 즉시 실행' : 'MCP 꺼짐';
    find('ai-sharing').hidden = !enabled;
    toggle.classList.toggle('ai-online', enabled);
    onEnabled(enabled);
  }
  async function run(action: () => Promise<void>) {
    try { await action(); } catch (error) { status.textContent = (error as Error).message; }
  }
  function remove(id: string) {
    cards.get(id)?.remove(); cards.delete(id);
    toggle.textContent = cards.size ? `AI (${cards.size})` : 'AI';
  }
  toggle.hidden = false;
  toggle.onclick = () => open(Boolean(panel.hidden));
  find('ai-close').onclick = () => open(false);
  power.onclick = () => { void run(async () => {
    power.disabled = true;
    try {
      update(await api.enable(!enabled));
      if (!enabled) { shared.textContent = ''; shared.hidden = true; draft.value = ''; history.replaceChildren(); for (const id of cards.keys()) remove(id); }
    } finally { power.disabled = false; }
  }); };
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
    const send = ['send_text', 'send_key', 'send_hex'].includes(request.action);
    const detail = document.createElement('pre');
    const ending = request.action === 'send_text' ? (request.eol === 'none' ? '줄 끝 없음' : request.eol.toUpperCase()) : '';
    detail.textContent = [[request.target, ending].filter(Boolean).join('  ·  '), prepared.destination, prepared.preview ?? request.value].filter(Boolean).join('\n');
    detail.hidden = !detail.textContent;
    const actions = document.createElement('div'); actions.className = 'ai-actions';
    const reject = document.createElement('button'); reject.textContent = '거절';
    const accept = document.createElement('button'); accept.textContent = send ? '승인하고 전송' : request.action === 'read_output' ? '승인하고 공유' : '승인';
    card.append(heading, detail);
    const respond = async (approved: boolean) => {
      accept.disabled = reject.disabled = true;
      try {
        if (!approved) { await api.resolve(request.id, false, '사용자가 요청을 거절했습니다.'); return; }
        if (Date.now() >= request.expires || !await api.claim(request.id, request.immediate)) throw new Error('요청이 만료되었습니다.');
        try {
          const result = await prepared.execute();
          const { message, output } = typeof result === 'string' ? { message: result, output: undefined } : result;
          if ((send || request.immediate) && enabled) {
            const completed = card.cloneNode(true) as HTMLElement;
            completed.removeAttribute('data-request-id'); completed.querySelector('.ai-actions')?.remove();
            completed.querySelector('strong')!.textContent = request.immediate ? `즉시 실행 · ${heading.textContent}` : message;
            history.prepend(completed);
            if (history.children.length > 6) history.lastElementChild?.remove();
          }
          await api.resolve(request.id, true, message, output);
        }
        catch (error) { await api.resolve(request.id, false, (error as Error).message); throw error; }
      } finally { remove(request.id); }
    };
    if (request.immediate) { void run(() => respond(true)); return; }
    actions.append(reject, accept); card.append(actions); requests.append(card); cards.set(request.id, card);
    toggle.textContent = `AI (${cards.size})`;
    accept.onclick = () => { void run(() => respond(true)); };
    reject.onclick = () => { void run(() => respond(false)); };
  });
  void run(async () => update(await api.status()));
}
