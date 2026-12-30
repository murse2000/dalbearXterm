import { bindMarkup, initLanguage, refreshMarkup } from './language';
import { formatUi, tr } from './i18n';
import { RepeatGuard, TemporaryTabs, scrollbackLines } from './runtime-guards';
import { runPowerShell } from './powershell';
import { findNext, refreshSearchColors, buildSearchBar, recordHistory, browseHistory } from './terminal-controls';
import { WorkspaceTabs, encodeResume, decodeResume, listPage } from './workspace-state';
import { Terminal, type IDecoration, type IMarker, type IBufferLine } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import { HexHistory } from './hex-history';
import { createLogFilter } from './log-filter';
import { shellSuggestions, enhance, mountDesk, palette, tags, resumeShell } from './desk';
import { terminalThemes } from './theme';
import { homeTextColor, readHomeLogo } from './home-appearance';
import { isAiSend, mountAiPanel, type AiRequest, type AiResult } from './ai-panel';
import { Assignments, mountMonitor, processQuery } from './monitor';
import { Records } from './ai-records';
import { serialRead, stopCapture, waitDevice } from './ai-serial';
import { Studio } from './ai-studio';
import { mountStudio } from './ai-studio-ui';
import { mountLayout } from './dev-layout';
import { temporaryProfile } from './model';
import { encodeSend, displaySchema, highlightSchema, profileSchema, workspaceSchema, DEFAULT_DISPLAY, type Api, type AppEvent, type Credentials, type Profile, type ConnectionState, type PortInfo, type Theme, type HomeAppearance, type SavedCommand, type Display, type Highlight, type Workspace } from './model';

import { mountWorkbench, syncNativeMenu, popup, detach, ratios, resizePanes, updatePopups, notify } from './workbench';
import { Job, Jobs } from './jobs';
const jobs = new Jobs();
const temporaryTabs = new TemporaryTabs();
const repeatGuard = new RepeatGuard();
let memoryBudget = Number(localStorage.getItem('terminal.budget'));
if (![16,32,64,128].includes(memoryBudget)) memoryBudget = 32;
let padding = Number(localStorage.getItem('terminal.padding') ?? 6);
if (!Number.isInteger(padding) || padding < 0 || padding > 32) padding = 6;
function applyPadding() { document.documentElement.style.setProperty('--terminal-padding', padding + 'px'); }
applyPadding();
declare global { interface Window { terminal: Api } }
const api = window.terminal;
initLanguage(value => api.setLanguage(value));
const records = new Records();
const workspaceTabs = new WorkspaceTabs();
const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => element<HTMLInputElement>(id);
const value = (id: string) => (element(id) as HTMLInputElement | HTMLSelectElement).value;
const set = (id: string, val: unknown) => { (element(id) as HTMLInputElement | HTMLSelectElement).value = String(val); };
let profiles: Profile[] = [];
let workspaces: Workspace[] = [];
let workspaceBusy = false;
let workspaceConnection: ((id?: string) => void) | undefined;
let liveOutputBusy = false;
let shareAllOutput = false;
let aiPinnedTab: { id: string } | undefined;
const assignments = new Assignments(() => renderWorkspace());
const lastAi = new WeakMap<View, string>();
function aiLabel(view: View) {
  return assignments.get(assignments.owner(view.id))?.label ?? lastAi.get(view);
}
const aiPin = (request: AiRequest) => aiPinnedTab ?? assignments.get(request.clientId);
let ports: PortInfo[] = [];
let activeId: string | undefined;
let splitPaneIds: string[] = [];
let draggedPaneId: string | undefined;
interface AiJob {
  current?: Job;
  background: boolean;
  client?: string; index: number; count: number; started: boolean; cancelling: boolean;
  stop?: (reason: Error) => void;
}
const runningAiCommands = new Map<string, AiJob>();
let filesId: string | undefined;
let homeSelected = true;
let toastTimer: ReturnType<typeof setTimeout>;
interface View {
  id: string; profile: Profile; state: ConnectionState; term: Terminal; fit: FitAddon; search: SearchAddon;
  pane: HTMLElement; message: HTMLElement; hex: HTMLElement; hexMode: boolean; hexHistory: HexHistory; hexFrame?: number;
  log: boolean; logButton: HTMLButtonElement; connectButton: HTMLButtonElement; observer: ResizeObserver;
  label: string; history: string[]; historyIndex: number; historyDraft: string;
  searchInput: HTMLInputElement; searchCount: HTMLElement; searchOptions: { caseSensitive: boolean; regex: boolean };
  highlightTimer?: ReturnType<typeof setTimeout>;
  highlightRows: Map<number, { text: string; nodes: { decoration: IDecoration; marker: IMarker }[] }>;
  filter: ReturnType<typeof createLogFilter>;
  shareOutput: boolean;
  protectedEnvironment?: string;
  cwd?: string;
  projectHighlights?: Highlight[];
  interrupted?: string;
}
const views = new Map<string, View>();
let lastTerminalFocus: string | undefined;
let clipboardTarget: View | undefined;
let copyDrag: { view: View; x: number; y: number } | undefined;
let draggingId: string | undefined;
let renamingId: string | undefined;
let display: Display = { ...DEFAULT_DISPLAY };
let displayDraft: Display = { ...DEFAULT_DISPLAY };
let displayBeforeEdit: Display = { ...DEFAULT_DISPLAY };
let highlights: Highlight[] = [];
let highlightDraft: Highlight[] = [];
let highlightEditingId: string | undefined;
let theme: Theme = 'light';
let homeAppearance: HomeAppearance = { background: null, logoDataUrl: null };
let homeDraft = { ...homeAppearance };
let homeLogoRequest = 0;
let homeSaving = false;
let commands: SavedCommand[] = [];
let commandPaletteSelection = 0;
function applyTheme(next: Theme): void {
  updatePopups(next);
  theme = next; document.documentElement.dataset.theme = next; set('theme-select', next);
  for (const view of views.values()) { view.term.options.theme = { ...terminalThemes[next], ...palette() }; refreshSearchColors(view); }
  if (element<HTMLDialogElement>('home-appearance-dialog').open) renderHomePreview();
}
async function changeTheme(next: Theme): Promise<void> {
  const select = element<HTMLSelectElement>('theme-select'); select.disabled = true;
  try { applyTheme(await api.setTheme(next)); } finally { select.value = theme; select.disabled = false; }
}
function homeBackground(target: HTMLElement, background: string | null): void {
  const foreground = background ? homeTextColor(background) : '';
  target.style.setProperty('--home-background', background || ''); target.style.setProperty('--home-text', foreground);
  target.style.setProperty('--home-border', foreground ? `${foreground}44` : '');
}
function applyHomeAppearance(appearance: HomeAppearance): void {
  homeAppearance = appearance; homeBackground(element('empty'), appearance.background);
  const logo = element<HTMLImageElement>('home-logo'); logo.src = appearance.logoDataUrl || 'icon.svg'; logo.alt = appearance.logoDataUrl ? tr('사용자 지정 홈 로고') : tr('달곰 터미널');
  element<HTMLButtonElement>('customize-home').disabled = false;
}
async function loadCommands(): Promise<void> {
  commands = await api.commands();
  renderCommandPaletteList();
  renderCommandLibraryList();
}
const paletteTools = [
  ['new-local','로컬 PowerShell 열기'], ['new-ssh','SSH 연결'], ['new-serial','시리얼 연결'],
  ['workspaces-open','작업 공간 관리'], ['open-display-settings','터미널 설정'],
  ['desk-open','작업실'], ['tools-toggle','도구 모음 전환'], ['side-toggle','사이드바 전환'], ['zen','집중 모드 전환'],
  ['ai-toggle','AI 패널 전환'], ['home-tab','시작 화면']
];
function renderCommandPaletteList(): void {
  const list = element('command-palette-list'); list.replaceChildren();
  const filter = value('command-palette-filter').toLowerCase();
  if (filter.startsWith('>')) {
    const query = filter.slice(1).trim();
    const actions = paletteTools.filter(([id, title]) => element(id) && !element(id).hidden && tr(title).toLowerCase().includes(query));
    if (commandPaletteSelection >= actions.length) commandPaletteSelection = 0;
    actions.forEach(([id, title], index) => {
      const row = button(tr(title), () => {
        commandPaletteSelection = index;
        list.querySelector('.selected')?.classList.remove('selected');
        row.classList.add('selected');
      });
      row.dataset.commandId = '>' + id;
      row.className = 'command-palette-row' + (index === commandPaletteSelection ? ' selected' : '');
      row.role = 'option';
      row.ondblclick = () => { void run(() => executeCommand('>' + id)); };
      list.append(row);
    });
    if (!actions.length) list.textContent = tr('일치하는 앱 기능이 없습니다.');
    return;
  }
  const filtered = commands.filter(command => `${command.name} ${command.body}`.toLowerCase().includes(filter));
  if (!filtered.length) {
    const empty = document.createElement('div'); empty.className = 'profile-empty'; empty.textContent = commands.length ? tr('검색 결과가 없습니다.') : tr('저장된 명령이 없습니다. 라이브러리에서 추가하세요.'); list.append(empty);
    commandPaletteSelection = 0;
    return;
  }
  if (commandPaletteSelection >= filtered.length) commandPaletteSelection = 0;
  filtered.forEach((command, index) => {
    const row = document.createElement('button'); row.type = 'button'; row.className = `command-palette-row${index === commandPaletteSelection ? ' selected' : ''}`; row.setAttribute('role', 'option');
    const title = document.createElement('strong'); title.textContent = command.name;
    const body = document.createElement('small'); body.textContent = command.mode === 'hex' ? `${command.body} · HEX` : `${command.body}${command.eol !== 'none' ? ` · ${command.eol.toUpperCase()}` : ''}`;
    row.dataset.commandId = command.id;
    row.append(title, body);
    row.addEventListener('click', () => {
      commandPaletteSelection = index;
      list.querySelector('.selected')?.classList.remove('selected');
      row.classList.add('selected');
    });
    row.addEventListener('dblclick', () => { void run(() => executeCommand(command.id)); });
    list.append(row);
  });
}
function openCommandPalette(): void {
  if (!commands.length) void loadCommands();
  commandPaletteSelection = 0;
  input('command-palette-filter').value = '';
  renderCommandPaletteList();
  element<HTMLDialogElement>('command-palette-dialog').showModal();
  input('command-palette-filter').focus();
}
async function executeCommand(commandId: string): Promise<void> {
  if (commandId.startsWith('>') && paletteTools.some(([id]) => commandId === '>' + id)) {
    element<HTMLDialogElement>('command-palette-dialog').close();
    element(commandId.slice(1)).click();
    return;
  }
  const target = !homeSelected && activeId ? views.get(activeId) : undefined;
  if (!target || target.state !== 'connected') { toast(tr('먼저 세션을 연결하세요.')); return; }
  const saved = commands.find(item => item.id === commandId);
  keepTemporary(target.id);
  await api.runCommand(commandId, target.id);
  if (saved) recordHistory(target, saved.body);
  element<HTMLDialogElement>('command-palette-dialog').close();
}
function renderCommandLibraryList(): void {
  const list = element('command-library-list'); list.replaceChildren();
  if (!commands.length) { const empty = document.createElement('li'); empty.className = 'profile-empty'; empty.textContent = tr('저장된 명령이 없습니다.'); list.append(empty); return; }
  for (const command of commands) {
    const item = document.createElement('li'); item.className = 'command-library-row';
    const label = document.createElement('div'); const name = document.createElement('strong'); name.textContent = command.name; const body = document.createElement('small'); body.textContent = command.mode === 'hex' ? `${command.body} · HEX` : `${command.body}${command.eol !== 'none' ? ` · ${command.eol.toUpperCase()}` : ''}`; label.append(name, body);
    const edit = button(tr('편집'), () => fillCommandForm(command));
    const remove = button(tr('삭제'), async () => { if (confirm(formatUi('저장된 명령 "{0}"을 삭제할까요?', command.name))) { commands = await api.deleteCommand(command.id); renderCommandPaletteList(); renderCommandLibraryList(); } });
    item.append(label, edit, remove); list.append(item);
  }
}
function fillCommandForm(command: SavedCommand | null): void {
  input('command-id').value = command?.id || crypto.randomUUID();
  input('command-name').value = command?.name || '';
  input('command-mode').value = command?.mode || 'text';
  input('command-eol').value = command?.eol || 'crlf';
  input('command-body').value = command?.body || '';
  element<HTMLButtonElement>('command-library-delete').hidden = !command;
  element('command-library-error').textContent = '';
  element('command-library-form-title').textContent = command ? tr('명령 편집') : tr('새 명령');
}
function openCommandLibrary(command: SavedCommand | null = null): void {
  fillCommandForm(command);
  renderCommandLibraryList();
  element<HTMLDialogElement>('command-library-dialog').showModal();
  input('command-name').focus();
}
async function submitCommand(): Promise<void> {
  const body = input('command-body').value;
  const mode = value('command-mode') as 'text' | 'hex';
  try { encodeSend(body, mode, value('command-eol')); }
  catch (error) { element('command-library-error').textContent = tr((error as Error).message); return; }
  try {
    commands = await api.saveCommand({ id: value('command-id'), name: value('command-name').trim(), body, mode, eol: value('command-eol') as 'none' | 'cr' | 'lf' | 'crlf' });
    renderCommandPaletteList(); renderCommandLibraryList();
    element<HTMLDialogElement>('command-library-dialog').close();
  } catch (error) { element('command-library-error').textContent = tr((error as Error).message); }
}
async function deleteCurrentCommand(): Promise<void> {
  const id = value('command-id'); if (!id) return;
  if (!confirm(tr('이 저장된 명령을 삭제할까요?'))) return;
  commands = await api.deleteCommand(id);
  renderCommandPaletteList(); renderCommandLibraryList();
  element<HTMLDialogElement>('command-library-dialog').close();
}
function updateDisplayPreview(): void {
  const preview = element('display-preview-text');
  preview.style.fontFamily = displayDraft.fontFamily;
  preview.style.fontSize = `${displayDraft.fontSize}px`;
  preview.style.lineHeight = String(displayDraft.lineHeight);
}
function fillDisplayForm(): void {
  set('display-font', displayDraft.fontFamily);
  set('display-size', displayDraft.fontSize);
  set('display-line-height', displayDraft.lineHeight);
  set('display-cursor', displayDraft.cursorStyle);
  input('display-cursor-blink').checked = displayDraft.cursorBlink;
  set('display-scrollback', displayDraft.scrollback);
  updateDisplayPreview();
}
function readDisplayForm(): Display {
  return displaySchema.parse({
    fontFamily: value('display-font'),
    fontSize: Number(value('display-size')),
    lineHeight: Number(value('display-line-height')),
    cursorStyle: value('display-cursor'),
    cursorBlink: input('display-cursor-blink').checked,
    scrollback: Number(value('display-scrollback'))
  });
}
function previewDisplay(): void {
  let next: Display;
  try { next = readDisplayForm(); }
  catch { element('terminal-settings-error').textContent = tr('글꼴·글자 크기·줄 간격·스크롤백 값을 확인하세요.'); return; }
  element('terminal-settings-error').textContent = '';
  displayDraft = next;
  updateDisplayPreview();
  // 스크롤백 축소로 잘린 출력은 취소해도 복구할 수 없으므로 저장 후 적용한다.
  applyDisplay({ ...next, scrollback: displayBeforeEdit.scrollback });
}
function resetHighlightEditor(): void {
  highlightEditingId = undefined;
  set('highlight-pattern', '');
  set('highlight-color', '#ff6b6b');
  input('highlight-case').checked = false;
  input('highlight-regex').checked = false;
  input('highlight-enabled').checked = true;
  element('highlight-apply').textContent = tr('추가');
  element('terminal-settings-error').textContent = '';
}
function renderHighlightList(): void {
  const list = element('highlight-list'); list.replaceChildren();
  element('highlight-count').textContent = String(highlightDraft.length);
  if (!highlightDraft.length) {
    const empty = document.createElement('li'); empty.className = 'profile-empty'; empty.textContent = tr('등록된 키워드가 없습니다.'); list.append(empty);
    return;
  }
  for (const item of highlightDraft) {
    const row = document.createElement('li'); row.className = 'highlight-row';
    const chip = document.createElement('span'); chip.className = 'highlight-chip'; chip.style.background = item.color; chip.title = item.color;
    const label = document.createElement('div'); const pattern = document.createElement('strong'); pattern.textContent = item.pattern;
    const meta = document.createElement('small');
    meta.textContent = [item.regex ? tr('정규식') : tr('텍스트'), item.caseSensitive ? tr('대소문자 구분') : tr('대소문자 무시'), item.enabled ? tr('사용') : tr('사용 안 함')].join(' · ');
    label.append(pattern, meta);
    const toggle = document.createElement('input'); toggle.type = 'checkbox'; toggle.checked = item.enabled; toggle.ariaLabel = `${item.pattern} ${tr('사용')}`;
    toggle.addEventListener('change', () => { item.enabled = toggle.checked; renderHighlightList(); });
    const edit = button(tr('편집'), () => {
      highlightEditingId = item.id;
      set('highlight-pattern', item.pattern); set('highlight-color', item.color);
      input('highlight-case').checked = item.caseSensitive; input('highlight-regex').checked = item.regex; input('highlight-enabled').checked = item.enabled;
      element('highlight-apply').textContent = tr('수정');
      input('highlight-pattern').focus();
    });
    const remove = button(tr('삭제'), () => {
      highlightDraft = highlightDraft.filter(entry => entry.id !== item.id);
      if (highlightEditingId === item.id) resetHighlightEditor();
      renderHighlightList();
    });
    row.append(chip, label, toggle, edit, remove); list.append(row);
  }
}
function applyHighlightEditor(): void {
  const candidate: Highlight = {
    id: highlightEditingId ?? crypto.randomUUID(),
    pattern: value('highlight-pattern'),
    color: value('highlight-color'),
    caseSensitive: input('highlight-case').checked,
    regex: input('highlight-regex').checked,
    enabled: input('highlight-enabled').checked
  };
  try {
    highlightSchema.parse(candidate);
    if (candidate.regex) new RegExp(candidate.pattern);
  } catch {
    element('terminal-settings-error').textContent = tr('키워드와 색상을 확인하세요. 정규식은 문법이 올바라야 합니다.');
    return;
  }
  highlightDraft = [...highlightDraft.filter(item => item.id !== candidate.id), candidate];
  resetHighlightEditor();
  renderHighlightList();
}
function openTerminalSettings(): void {
  set('display-padding', padding); set('display-budget', memoryBudget);
  displayBeforeEdit = { ...display };
  displayDraft = { ...display };
  const activeRules = activeId ? views.get(activeId)?.projectHighlights : undefined;
  highlightDraft = (activeRules ?? highlights).map(item => ({ ...item }));
  resetHighlightEditor();
  fillDisplayForm();
  renderHighlightList();
  element('terminal-settings-error').textContent = '';
  element<HTMLDialogElement>('terminal-settings-dialog').showModal();
}
function closeTerminalSettings(revert: boolean): void {
  if (revert) applyDisplay(displayBeforeEdit);
  element<HTMLDialogElement>('terminal-settings-dialog').close();
}
async function saveTerminalSettings(): Promise<void> {
  let next: Display;
  try { next = readDisplayForm(); }
  catch { element('terminal-settings-error').textContent = tr('글꼴·글자 크기·줄 간격·스크롤백 값을 확인하세요.'); return; }
  element('terminal-settings-error').textContent = '';
  display = await api.setDisplay(next);
  padding = Number(value('display-padding'));
  memoryBudget = Number(value('display-budget'));
  localStorage.setItem('terminal.budget', String(memoryBudget));
  localStorage.setItem('terminal.padding', String(padding));
  applyPadding();
  const project = activeId ? views.get(activeId)?.projectHighlights : undefined;
  if (project) {
    project.splice(0, project.length, ...highlightDraft);
    snapshot();
  } else {
    const kept = new Set(highlightDraft.map(item => item.id));
    for (const item of highlights) if (!kept.has(item.id)) await api.deleteHighlight(item.id);
    for (const item of highlightDraft) await api.saveHighlight(item);
    highlights = await api.highlights();
  }
  applyDisplay(display);
  for (const view of views.values()) { disposeAllHighlights(view); refreshHighlights(view, true); }
  element<HTMLDialogElement>('terminal-settings-dialog').close();
  toast(project ? tr('강조 규칙을 적용했습니다. 작업 공간에 유지하려면 같은 이름으로 다시 저장하세요.') : tr('터미널 설정을 저장했습니다.'));
}
function renderHomePreview(): void {
  homeBackground(element('home-preview'), homeDraft.background);
  set('home-background', homeDraft.background || getComputedStyle(element('empty')).getPropertyValue('--surface').trim());
  element('home-background-value').textContent = homeDraft.background?.toUpperCase() || tr('테마 기본색');
  element<HTMLImageElement>('home-logo-preview').src = homeDraft.logoDataUrl || 'icon.svg';
  element('home-logo-status').textContent = homeDraft.logoDataUrl ? tr('사용자 로고') : tr('기본 로고');
}
function homeBusy(busy: boolean): void {
  for (const control of element('home-appearance-form').querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) {
    control.disabled = busy && (homeSaving || !['home-appearance-close', 'home-appearance-cancel'].includes(control.id));
  }
}
function showHomeAppearance(): void {
  homeDraft = { ...homeAppearance }; homeLogoRequest++; homeBusy(false); input('home-logo-file').value = ''; element('home-appearance-error').textContent = '';
  renderHomePreview(); element<HTMLDialogElement>('home-appearance-dialog').showModal(); element('home-background').focus();
}
function toast(message: string): void { element('toast').textContent = tr(message); element('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { element('toast').hidden = true; }, 7000); }
async function run(action: () => Promise<unknown>): Promise<void> { try { await action(); } catch (error) { toast((error as Error).message); } }
function button(text: string, action: () => unknown, title = text): HTMLButtonElement {
  const result = document.createElement('button'); result.type = 'button'; result.textContent = text; result.title = title; result.addEventListener('click', () => { void run(async () => { await action(); }); }); return result;
}
function description(profile: Profile): string {
  if (profile.kind === 'serial') return `${profile.path} · ${profile.baudRate} · ${profile.dataBits}${profile.parity[0].toUpperCase()}${profile.stopBits}`;
  if (profile.kind === 'ssh') return `${profile.username}@${profile.host}:${profile.port}`;
  return profile.startupScript ? `PowerShell · ${profile.startupScript}` : 'PowerShell';
}
function renderProfiles(): void {
  const list = element('profiles'); list.replaceChildren();
  element('profile-count').textContent = String(profiles.length);
  const filtered = profiles.filter(profile => `${profile.name} ${description(profile)}`.toLowerCase().includes(value('profile-filter').toLowerCase()));
  if (!filtered.length) { const text = document.createElement('div'); text.className = 'profile-empty'; text.textContent = profiles.length ? tr('검색 결과가 없습니다.') : tr('자주 사용하는 연결을 저장하면\n여기에서 다시 열 수 있습니다.'); list.append(text); }
  for (const profile of filtered) {
    const row = document.createElement('div'); row.className = 'profile';
    const open = button('', () => profile.kind === 'local' ? connect(profile, {}) : showDialog(profile.kind, profile)); open.className = 'profile-open';
    const icon = document.createElement('span'); icon.className = 'kind-icon'; icon.textContent = profile.kind === 'serial' ? '↔' : profile.kind === 'ssh' ? '›_' : '⌘';
    const content = document.createElement('div'); const title = document.createElement('strong'); title.textContent = profile.name; const detail = document.createElement('small'); detail.textContent = description(profile); content.append(title, detail); open.append(icon, content);
    const remove = button('×', async () => { if (confirm(formatUi('저장된 세션 "{0}"을 삭제할까요?', profile.name))) { profiles = await api.deleteProfile(profile.id); renderProfiles(); } }, tr('저장된 세션 삭제')); remove.className = 'icon-button';
    row.append(open);
    if (profile.kind === 'local') {
      const edit = button('✎', () => showDialog('local', profile), tr('로컬 세션 설정 편집')); edit.className = 'icon-button'; row.append(edit);
    }
    row.append(remove); list.append(row);
  }
  const home = element('home-sessions'); home.replaceChildren();
  for (const profile of profiles) {
    const open = button(profile.name, () => profile.kind === 'local' ? connect(profile, {}) : showDialog(profile.kind, profile));
    const detail = document.createElement('small'); detail.textContent = description(profile); open.append(detail); home.append(open);
  }
  if (!profiles.length) { const text = document.createElement('div'); text.className = 'profile-empty'; text.textContent = tr('저장된 세션이 없습니다. 새 연결을 만들고 세션을 저장하세요.'); home.append(text); }
}
async function refreshPorts(): Promise<void> {
  const refreshed = await api.ports();
  const selected = value('serial-port');
  const device = input('serial-auto-reconnect').checked ? ports.find(port => port.path === selected)?.usbDevice : undefined;
  ports = refreshed;
  const list = element('ports'); list.replaceChildren();
  if (!ports.length) { const text = document.createElement('div'); text.className = 'profile-empty'; text.textContent = tr('사용 가능한 포트가 없습니다.'); list.append(text); }
  for (const port of ports) {
    const item = document.createElement('div'); item.className = 'port'; item.tabIndex = 0; item.role = 'button';
    const dot = document.createElement('span'); dot.className = 'port-indicator'; const title = document.createElement('div'); title.textContent = port.path;
    const detail = document.createElement('small'); detail.textContent = port.manufacturer || tr('시리얼 장치'); title.append(detail); item.append(dot, title);
    const open = () => { showDialog('serial'); set('serial-port', port.path); set('session-name', `${port.path} ${tr('콘솔')}`); };
    item.addEventListener('click', open); item.addEventListener('keydown', event => { if (event.key === 'Enter') open(); }); list.append(item);
  }
  populatePorts(selected, device);
}
function populatePorts(selected = '', device?: PortInfo['usbDevice']): void {
  if (device) {
    const matches = ports.filter(port => port.usbDevice?.vid === device.vid
      && port.usbDevice.pid === device.pid && port.usbDevice.serialNumber === device.serialNumber);
    selected = matches.length === 1 ? matches[0].path : '';
  }
  const select = element<HTMLSelectElement>('serial-port'); select.replaceChildren();
  for (const port of ports) select.add(new Option(`${port.path}${port.manufacturer ? ` · ${port.manufacturer}` : ''}`, port.path));
  if (selected && !ports.some(port => port.path === selected)) select.add(new Option(`${selected} ${tr('(현재 감지되지 않음)')}`, selected));
  if (!select.options.length) select.add(new Option(tr('포트를 연결하고 새로고침하세요'), ''));
  select.value = selected;
}
function showDialog(kind: Profile['kind'], profile?: Profile): void {
  element<HTMLFormElement>('connection-form').reset();
  input('save-session').disabled = false;
  element<HTMLButtonElement>('save-only').disabled = false;
  set('profile-id', profile?.id || crypto.randomUUID()); set('connection-kind', kind);
  set('session-name', profile?.name || { serial: tr('시리얼 콘솔'), ssh: tr('SSH 서버'), local: tr('로컬 PowerShell') }[kind]);
  element('dialog-title').textContent = { serial: tr('시리얼 연결'), ssh: tr('SSH 연결'), local: tr('로컬 세션 설정') }[kind];
  element('serial-fields').hidden = kind !== 'serial'; element('ssh-fields').hidden = kind !== 'ssh'; element('local-fields').hidden = kind !== 'local';
  element<HTMLSelectElement>('serial-port').required = kind === 'serial'; input('baud-rate').required = kind === 'serial';
  for (const name of ['ssh-host', 'ssh-user']) input(name).required = kind === 'ssh';
  if (kind === 'serial') {
    if (profile?.kind === 'serial') {
      populatePorts(profile.path, profile.usbDevice);
      set('baud-rate', profile.baudRate); set('data-bits', profile.dataBits); set('stop-bits', profile.stopBits); set('parity', profile.parity); set('flow-control', profile.flowControl); set('eol', profile.eol); input('local-echo').checked = profile.localEcho;
      input('serial-auto-reconnect').checked = Boolean(profile.usbDevice);
    } else populatePorts(ports[0]?.path);
  }
  if (profile?.kind === 'ssh') { set('ssh-host', profile.host); set('ssh-port', profile.port); set('ssh-user', profile.username); set('ssh-auth', profile.auth); set('ssh-key', profile.privateKeyPath); }
  if (profile?.kind === 'local') {
    set('local-startup-script', profile.startupScript ?? '');
    set('local-cwd', profile.cwd ?? ''); set('local-env', profile.environment ?? '');
  }
  authFields(); element('form-error').textContent = ''; element<HTMLDialogElement>('connection-dialog').showModal(); input('session-name').focus();
}
function authFields(): void { const key = value('ssh-auth') === 'key'; element('key-fields').hidden = !key; element('password-field').hidden = key; input('ssh-key').required = value('connection-kind') === 'ssh' && key; input('ssh-password').required = value('connection-kind') === 'ssh' && !key; }
function readProfile(): Profile {
  const base = { id: value('profile-id'), name: value('session-name').trim() };
  if (value('connection-kind') === 'local') return profileSchema.parse({ ...base, kind: 'local', cwd: value('local-cwd').trim() || undefined, environment: value('local-env').trim() || undefined, startupScript: value('local-startup-script').trim() || undefined });
  if (value('connection-kind') === 'serial') {
    const path = value('serial-port');
    const usbDevice = input('serial-auto-reconnect').checked ? ports.find(port => port.path === path)?.usbDevice : undefined;
    if (input('serial-auto-reconnect').checked && !usbDevice) throw new Error(tr('자동 재연결에는 USB 일련번호가 있는 포트를 선택하세요.'));
    return profileSchema.parse({ ...base, kind: 'serial', path, baudRate: Number(value('baud-rate')), dataBits: Number(value('data-bits')), stopBits: Number(value('stop-bits')), parity: value('parity'), flowControl: value('flow-control'), eol: value('eol'), localEcho: input('local-echo').checked, usbDevice });
  }
  return profileSchema.parse({ ...base, kind: 'ssh', host: value('ssh-host'), port: Number(value('ssh-port')), username: value('ssh-user'), auth: value('ssh-auth'), privateKeyPath: value('ssh-key') });
}
async function submit(connectNow: boolean): Promise<void> {
  let restore: typeof workspaceConnection;
  try {
    const password = input('ssh-password');
    const required = password.required;
    if (!connectNow) password.required = false;
    const valid = element<HTMLFormElement>('connection-form').reportValidity();
    password.required = required;
    if (!valid) return;
    const profile = readProfile();
    const credentials: Credentials = { password: value('ssh-password') || undefined, passphrase: value('ssh-passphrase') || undefined };
    if (!connectNow || input('save-session').checked) { profiles = await api.saveProfile(profile); renderProfiles(); }
    input('ssh-password').value = ''; input('ssh-passphrase').value = '';
    restore = workspaceConnection;
    workspaceConnection = undefined;
    element<HTMLDialogElement>('connection-dialog').close();
    if (connectNow) {
      const id = await connect(profile, credentials);
      restore?.(id);
    }
  } catch (error) {
    restore?.();
    if (element<HTMLDialogElement>('connection-dialog').open) element('form-error').textContent = tr((error as Error).message); else toast((error as Error).message);
  }
}
function fit(view: View): void {
  if (view.pane.hidden || !view.pane.clientWidth) return;
  view.fit.fit();
  limitHistory(view);
  if (view.state === 'connected') void run(() => api.resize(view.id, view.term.cols, view.term.rows));
}
// 터미널 표시 설정과 키워드 하이라이트.
function limitHistory(view: View) {
  const lines = scrollbackLines(display.scrollback, view.term.cols, memoryBudget);
  if (view.term.options.scrollback !== lines) view.term.options.scrollback = lines;
}
function terminalOptions(): ConstructorParameters<typeof Terminal>[0] {
  return {
    cursorBlink: display.cursorBlink, allowProposedApi: true, fontFamily: display.fontFamily,
    fontSize: display.fontSize, lineHeight: display.lineHeight, scrollback: scrollbackLines(display.scrollback, 80, memoryBudget),
    cursorStyle: display.cursorStyle, theme: { ...terminalThemes[theme], ...palette() }
  };
}
function disposeHighlight(view: View, row: number): void {
  const entry = view.highlightRows.get(row);
  if (!entry) return;
  for (const node of entry.nodes) { node.decoration.dispose(); node.marker.dispose(); }
  view.highlightRows.delete(row);
}
function disposeAllHighlights(view: View): void {
  for (const row of [...view.highlightRows.keys()]) disposeHighlight(view, row);
}
function applyDisplay(next: Display): void {
  display = { ...next };
  for (const view of views.values()) {
    view.term.options.fontFamily = display.fontFamily;
    view.term.options.fontSize = display.fontSize;
    view.term.options.lineHeight = display.lineHeight;
    view.term.options.cursorStyle = display.cursorStyle;
    view.term.options.cursorBlink = display.cursorBlink;
    limitHistory(view);
    fit(view);
    disposeAllHighlights(view);
    refreshHighlights(view, true);
  }
}
// 한 줄의 문자와 셀 위치를 함께 계산한다. 넓은 문자(한글 등)는 셀 두 칸을 차지한다.
function lineCells(line: IBufferLine): { text: string; columns: number[]; widths: number[] } {
  let text = ''; const columns: number[] = []; const widths: number[] = [];
  const length = line.length;
  for (let x = 0; x < length; x++) {
    const cell = line.getCell(x);
    if (!cell) break;
    const width = cell.getWidth();
    if (width === 0) continue;
    const chars = cell.getChars() || ' ';
    text += chars;
    // 검색 결과와 동일한 UTF-16 단위로 셀 위치를 기록한다.
    for (let i = 0; i < chars.length; i++) { columns.push(x); widths.push(width); }
  }
  let end = text.length;
  while (end > 0 && text[end - 1] === ' ') end--;
  return { text: text.slice(0, end), columns: columns.slice(0, end), widths: widths.slice(0, end) };
}
function matchRanges(text: string, highlight: Highlight): [number, number][] {
  if (!text) return [];
  try {
    if (highlight.regex) {
      const expression = new RegExp(highlight.pattern, highlight.caseSensitive ? 'g' : 'gi');
      const found: [number, number][] = [];
      for (const match of text.matchAll(expression)) {
        if (!match[0].length || match.index === undefined) continue;
        found.push([match.index, match.index + match[0].length]);
        if (found.length >= 32) break;
      }
      return found;
    }
    const haystack = highlight.caseSensitive ? text : text.toLowerCase();
    const needle = highlight.caseSensitive ? highlight.pattern : highlight.pattern.toLowerCase();
    if (!needle) return [];
    const found: [number, number][] = [];
    let from = 0;
    while (found.length < 32) {
      const at = haystack.indexOf(needle, from);
      if (at < 0) break;
      found.push([at, at + needle.length]);
      from = at + needle.length;
    }
    return found;
  } catch { return []; }
}
function refreshHighlights(view: View, force = false): void {
  const buffer = view.term.buffer.active;
  const first = buffer.viewportY;
  const last = Math.min(buffer.length, first + view.term.rows);
  for (const row of [...view.highlightRows.keys()]) if (row < first || row >= last) disposeHighlight(view, row);
  const active = (view.projectHighlights ?? highlights).filter(item => item.enabled);
  if (!active.length) { disposeAllHighlights(view); return; }
  const cursorRow = buffer.baseY + buffer.cursorY;
  for (let row = first; row < last; row++) {
    const line = buffer.getLine(row);
    if (!line) { disposeHighlight(view, row); continue; }
    const cells = lineCells(line);
    const cached = view.highlightRows.get(row);
    if (cached && cached.text === cells.text && !force) continue;
    disposeHighlight(view, row);
    if (!cells.text) continue;
    // 먼저 등록한 하이라이트가 겹치는 구간을 차지한다.
    const ranges: { start: number; end: number; color: string }[] = [];
    for (const highlight of active) {
      for (const [start, end] of matchRanges(cells.text, highlight)) {
        if (ranges.some(range => start < range.end && end > range.start)) continue;
        ranges.push({ start, end, color: highlight.color });
      }
    }
    if (!ranges.length) continue;
    const nodes: { decoration: IDecoration; marker: IMarker }[] = [];
    for (const range of ranges) {
      const marker = view.term.registerMarker(row - cursorRow);
      if (!marker) continue;
      const x = cells.columns[range.start];
      const endCell = cells.columns[range.end - 1] + cells.widths[range.end - 1];
      const decoration = view.term.registerDecoration({ marker, x, width: Math.max(1, endCell - x), foregroundColor: range.color, layer: 'top' });
      if (!decoration) { marker.dispose(); continue; }
      nodes.push({ decoration, marker });
    }
    if (nodes.length) view.highlightRows.set(row, { text: cells.text, nodes });
  }
}
function scheduleHighlights(view: View): void {
  if (view.highlightTimer !== undefined) return;
  view.highlightTimer = setTimeout(() => {
    view.highlightTimer = undefined;
    if (!view.pane.hidden) refreshHighlights(view);
  }, 80);
}
function reorderViews(order: string[]): void {
  const entries = order.map(key => [key, views.get(key)!] as const);
  views.clear();
  for (const [key, view] of entries) views.set(key, view);
  renderWorkspace();
}
function moveView(dragId: string, targetId: string, after: boolean): void {
  if (dragId === targetId) return;
  const order = [...views.keys()].filter(key => key !== dragId);
  const index = order.indexOf(targetId);
  if (index < 0) return;
  order.splice(after ? index + 1 : index, 0, dragId);
  reorderViews(order);
}
function moveViewBy(id: string, delta: number): void {
  const order = [...views.keys()];
  const from = order.indexOf(id); const to = from + delta;
  if (from < 0 || to < 0 || to >= order.length) return;
  order.splice(to, 0, order.splice(from, 1)[0]);
  reorderViews(order);
}
function clearDropHints(): void {
  for (const tab of element('tabs').querySelectorAll('.tab')) tab.classList.remove('drop-before', 'drop-after');
}
function startTabRename(view: View): void {
  if (renamingId) return;
  const tab = element('tabs').querySelector<HTMLElement>(`.tab[data-session-id="${view.id}"]`);
  const name = tab?.querySelector<HTMLElement>('.tab-name');
  if (!tab || !name) return;
  renamingId = view.id; tab.draggable = false;
  const input = document.createElement('input');
  input.className = 'tab-rename'; input.value = view.label; input.maxLength = 40; input.ariaLabel = tr('세션 이름');
  name.replaceWith(input);
  input.focus(); input.select();
  let done = false;
  const finish = (commit: boolean): void => {
    if (done) return;
    done = true; renamingId = undefined;
    if (commit) {
      view.label = input.value.trim() || view.profile.name;
      if (api.ai) void run(() => api.ai!.renameTab(view.id, view.label));
    }
    renderWorkspace();
    if (commit) view.term.focus();
  };
  input.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Enter') { event.preventDefault(); finish(true); }
    else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', event => event.stopPropagation());
  input.addEventListener('dblclick', event => event.stopPropagation());
}
function renderTab(view: View, home: boolean): HTMLElement {
  const tab = document.createElement('div');
  const active = view.id === activeId && !home;
  tab.className = `tab${active ? ' active' : ''}`;
  tab.classList.toggle('ai-running', runningAiCommands.has(view.id));
  tab.dataset.sessionId = view.id; tab.tabIndex = 0; tab.draggable = true;
  tab.setAttribute('role', 'tab'); tab.setAttribute('aria-selected', String(active));
  tab.title = `${view.label} · ${description(view.profile)}\n${tr('드래그로 순서 변경 · 더블클릭 또는 F2로 이름 변경')}`;
  const dot = document.createElement('span'); dot.className = `state-dot ${view.state}`;
  const name = document.createElement('span'); name.className = 'tab-name'; name.textContent = view.label;
  const tag=tags.get(view.id);
  if(tag){
    name.textContent=[tag.icon,tag.group,view.label].filter(Boolean).join(' · ');
    tab.style.boxShadow='inset 0 -2px '+tag.color;
  }
  const hint=tab.title;
  tab.onmouseenter=()=>{
    const b=view.term.buffer.active;
    tab.title=localStorage.getItem('dx.preview')==='true'?hint+'\n'+[2,1,0].map(i=>b.getLine(b.baseY+b.cursorY-i)?.translateToString(true).slice(0,120)).join('\n'):hint;
  };
  const close = document.createElement('span'); close.textContent = '×'; close.className = 'close'; close.title = tr('세션 닫기'); close.setAttribute('role', 'button'); close.ariaLabel = tr('세션 닫기');
  const activate = (): void => activateAiTab(view);
  tab.addEventListener('click', activate);
  if (api.ai) tab.addEventListener('contextmenu', event => {
    event.preventDefault();
    const menu = element<HTMLButtonElement>('ai-tab-menu');
    const pinned = aiPinnedTab?.id === view.id;
    menu.textContent = pinned ? tr('AI 작업 탭 고정 해제') : tr('AI 작업 탭으로 지정');
    menu.disabled = assignments.size > 0;
    if (menu.disabled) menu.textContent = tr('AI 패널에서 개별 탭 지정을 해제하세요');
    menu.onclick = () => {
      menu.hidePopover();
      if (views.get(view.id) !== view) return;
      aiPinnedTab = pinned ? undefined : { id: view.id };
      renderWorkspace();
    };
    menu.showPopover();
    const rect = tab.getBoundingClientRect();
    menu.style.left = Math.max(0, Math.min(event.clientX || rect.left, innerWidth - menu.offsetWidth)) + 'px';
    menu.style.top = Math.max(0, Math.min(event.clientY || rect.bottom, innerHeight - menu.offsetHeight)) + 'px';
    menu.focus();
  });
  tab.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); }
    else if (event.key === 'F2') { event.preventDefault(); startTabRename(view); }
    else if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) { event.preventDefault(); moveViewBy(view.id, event.key === 'ArrowLeft' ? -1 : 1); }
  });
  name.addEventListener('dblclick', event => { event.preventDefault(); event.stopPropagation(); startTabRename(view); });
  close.addEventListener('click', event => { event.stopPropagation(); void run(() => closeView(view.id)); });
  tab.addEventListener('dragstart', event => {
    draggingId = view.id; clearDropHints();
    if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', view.id); }
    tab.classList.add('dragging');
  });
  tab.addEventListener('dragend', e => {
    if (draggingId===view.id && (e.clientX<0||e.clientY<0||e.clientX>innerWidth||e.clientY>innerHeight) && !popup(view.id)) {
      selectPane(view.id); element('pop-terminal').click();
    }
    draggingId = undefined; tab.classList.remove('dragging'); clearDropHints(); });
  tab.addEventListener('dragover', event => {
    if (!draggingId || draggingId === view.id) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const rect = tab.getBoundingClientRect(); const after = event.clientX > rect.left + rect.width / 2;
    clearDropHints(); tab.classList.add(after ? 'drop-after' : 'drop-before');
  });
  tab.addEventListener('dragleave', () => tab.classList.remove('drop-before', 'drop-after'));
  tab.addEventListener('drop', event => {
    event.preventDefault();
    const dragged = draggingId;
    const rect = tab.getBoundingClientRect(); const after = event.clientX > rect.left + rect.width / 2;
    draggingId = undefined; clearDropHints();
    if (dragged) moveView(dragged, view.id, after);
  });
  tab.append(dot, name);
  const agent = aiLabel(view);
  if (agent) {
    const badge = document.createElement('small');
    badge.className = 'tab-agent';
    badge.textContent = agent.replace(/^(.{6}).* (#\d+)$/, '$1… $2');
    badge.title = (assignments.owner(view.id) ? tr('지정 AI · ') : tr('최근 AI · ')) + agent;
    const task = assignments.get(assignments.owner(view.id))?.task;
    if (task) {
      badge.textContent = task.progress + '% · ' + agent;
      badge.title += ' · ' + task.name + ' ' + task.progress + '%';
    }
    tab.append(badge);
  }
  if (shareAllOutput || view.shareOutput) {
    const indicator = document.createElement('span'); indicator.className = 'ai-live-dot'; indicator.title = tr('AI 출력 공유 중'); indicator.setAttribute('aria-label', tr('AI 출력 공유 중'));
    tab.append(indicator);
  }
  tab.append(close);
  return tab;
}
async function send(view: View, bytes: Uint8Array): Promise<void> {
  if (view.state !== 'connected') throw new Error(tr('먼저 세션을 연결하세요.'));
  // 큰 붙여넣기도 IPC 메시지 한도를 넘지 않도록 순서대로 보낸다.
  for (let offset = 0; offset < bytes.length; offset += 32768) await api.write(view.id, bytes.slice(offset, offset + 32768));
}
function clipboardView(): View | undefined {
  if (homeSelected) return;
  const focused = lastTerminalFocus ? views.get(lastTerminalFocus) : undefined;
  return focused && !focused.pane.hidden ? focused : activeId ? views.get(activeId) : undefined;
}
async function copyTerminal(view: View): Promise<void> {
  const text = view.term.getSelection();
  if (text) await api.clipboardWrite(text);
}
async function pasteTerminal(view: View, pasted?: string): Promise<boolean> {
  if (views.get(view.id) !== view || view.state !== 'connected') throw new Error(tr('먼저 세션을 연결하세요.'));
  const text = pasted ?? await api.clipboardRead();
  if (!text) return false;
  if (/[\r\n]/.test(text) && !confirm(tr('여러 줄을 터미널에 붙여넣을까요? 줄 끝 문자는 명령을 실행할 수 있습니다.'))) return false;
  if (views.get(view.id) !== view || view.state !== 'connected') throw new Error(tr('터미널 연결이 변경되었습니다.'));
  view.term.focus();
  keepTemporary(view.id);
  view.term.paste(text);
  return true;
}
function bindTerminalClipboard(view: View, host: HTMLElement): void {
  host.addEventListener('focusin', () => { lastTerminalFocus = view.id; });
  host.addEventListener('mousedown', event => {
    if (event.button === 2) { event.stopPropagation(); return; }
    if (event.button === 0 && event.target instanceof Element && event.target.closest('.xterm-screen')) {
      copyDrag = { view, x: event.clientX, y: event.clientY };
    }
  }, true);
  host.addEventListener('contextmenu', event => {
    if (event.button !== 2) return;
    event.preventDefault(); event.stopPropagation();
    void run(() => pasteTerminal(view));
  }, true);
  host.addEventListener('paste', event => {
    event.preventDefault(); event.stopPropagation();
    void run(() => pasteTerminal(view, event.clipboardData?.getData('text/plain')));
  }, true);
  const complete=view.profile.kind==='local'?shellSuggestions(view.term,host):undefined;
  view.term.attachCustomKeyEventHandler(event => {
    if (event.type !== 'keydown' || event.altKey || event.metaKey || event.isComposing) return true;
    if(event.key==='ArrowRight'&&!event.ctrlKey&&!event.shiftKey&&complete?.()){event.preventDefault();return false;}
    const copy = (event.ctrlKey && event.code === 'KeyC' && (event.shiftKey || view.term.hasSelection()))
      || (event.ctrlKey && !event.shiftKey && event.code === 'Insert');
    const paste = (event.ctrlKey && event.code === 'KeyV') || (!event.ctrlKey && event.shiftKey && event.code === 'Insert');
    if (!copy && !paste) return true;
    event.preventDefault();
    if (!event.repeat) void run(() => copy ? copyTerminal(view) : pasteTerminal(view));
    return false;
  });
}
window.addEventListener('mousedown', () => { copyDrag = undefined; }, true);
window.addEventListener('mouseup', event => {
  const drag = copyDrag; copyDrag = undefined;
  if (event.button === 0 && drag && views.get(drag.view.id) === drag.view && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 3) {
    void run(() => copyTerminal(drag.view));
  }
});
window.addEventListener('blur', () => { copyDrag = undefined; });

async function openClipboard(): Promise<void> {
  const target = clipboardView();
  const text = await api.clipboardRead();
  const dialog = element<HTMLDialogElement>('clipboard-dialog');
  if (dialog.open) return;
  clipboardTarget = target;
  element<HTMLTextAreaElement>('clipboard-text').value = text;
  element('clipboard-target').textContent = target?.label ?? '';
  element<HTMLButtonElement>('clipboard-paste').disabled = target?.state !== 'connected';
  dialog.showModal();
}
function clearTerminal(view: View): void {
  view.term.clear(); view.hexHistory.clear(); view.hex.textContent = ''; disposeAllHighlights(view);
  view.filter.schedule();
}
function connectionOpen(view: View): boolean {
  return view.state === 'connected' || view.state === 'connecting' || view.state === 'reconnecting';
}
async function reconnect(view: View): Promise<void> {
  if (view.profile.kind === 'local') await connect(view.profile, {});
  else showDialog(view.profile.kind, view.profile);
}
async function connect(profile: Profile, credentials: Credentials, showIpv4?: boolean, owner?: {id: string; label: string}): Promise<string> {
  const protectedEnvironment = profile.kind === 'local' && profile.environment
    ? await api.sealEnvironment(profile.environment) : undefined;
  if (views.size === 0) sidebarExpanded(false);
  const id = crypto.randomUUID();
  const term = new Terminal(terminalOptions());
  const filter = createLogFilter(term);
  const fitAddon = new FitAddon(); const search = new SearchAddon(); term.loadAddon(fitAddon); term.loadAddon(search);
  const pane = document.createElement('article'); pane.className = 'session-pane'; pane.dataset.sessionId = id;
  const toolbar = document.createElement('div'); toolbar.className = 'session-toolbar';
  pane.dataset.sessionId = id;
  const detail = document.createElement('span'); detail.className = 'details'; detail.textContent = description(profile); detail.title = detail.textContent;
  pane.addEventListener('pointerdown', event => {
    if (event.target !== detail && id !== activeId && splitPaneIds.includes(id)) selectPane(id);
  });
  detail.addEventListener('dragstart', event => {
    if (!splitPaneIds.includes(id) || !event.dataTransfer) { event.preventDefault(); return; }
    draggedPaneId = id;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-dalbear-pane', id);
  });
  detail.addEventListener('dragend', () => { draggedPaneId = undefined; });
  pane.addEventListener('dragover', event => {
    if (!draggedPaneId || draggedPaneId === id || !splitPaneIds.includes(id)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  });
  pane.addEventListener('drop', event => {
    if (!draggedPaneId || draggedPaneId === id) return;
    const source = splitPaneIds.indexOf(draggedPaneId);
    const destination = splitPaneIds.indexOf(id);
    if (source < 0 || destination < 0) return;
    event.preventDefault();
    [splitPaneIds[source], splitPaneIds[destination]] = [splitPaneIds[destination], splitPaneIds[source]];
    draggedPaneId = undefined;
    renderWorkspace();
  });
  const logButton = button('○ 로그', async () => view.log ? api.logStop(id) : api.logStart(id), '원본 바이트 및 타임스탬프 로그 저장');
  const reconnectButton = button('연결 종료', () => connectionOpen(view) ? api.disconnect(id) : reconnect(view));
  const searchBox = document.createElement('input');
  const wrap = document.createElement('div'); wrap.className = 'terminal-wrap'; const host = document.createElement('div'); host.className = 'terminal-host'; const hex = document.createElement('pre'); hex.className = 'hex-view'; hex.hidden = true; wrap.append(host, hex);
  const message = document.createElement('div'); message.className = 'session-message'; message.textContent = '연결 준비 중';
  const sendbar = document.createElement('form'); sendbar.className = 'sendbar'; sendbar.hidden = profile.kind !== 'serial';
  const view: View = { id, profile, protectedEnvironment, label: profile.name, state: 'connecting', term, fit: fitAddon, search, pane, message, hex, hexMode: false, hexHistory: new HexHistory(), log: false, logButton, connectButton: reconnectButton, observer: new ResizeObserver(() => fit(view)), history: [], historyIndex: -1, historyDraft: '', searchInput: searchBox, searchCount: document.createElement('span'), searchOptions: { caseSensitive: false, regex: false }, highlightRows: new Map(), filter, shareOutput: false };
  const searchBar = buildSearchBar(view, button);
  searchBar.append(filter.toggle);
  toolbar.append(detail, searchBar, button('HEX', () => { view.hexMode = !view.hexMode; hex.hidden = !view.hexMode; scheduleHex(view); }), button('지우기', () => clearTerminal(view)), logButton);
  if (profile.kind === 'ssh') toolbar.append(button('SFTP', () => showFiles(view)));
  const sendToggle = button('송신', () => { sendbar.hidden = !sendbar.hidden; sendToggle.setAttribute('aria-pressed', String(!sendbar.hidden)); if (!sendbar.hidden) sendbar.querySelector('input')?.focus(); else term.focus(); });
  sendToggle.title = 'TEXT/HEX 송신줄 표시'; sendToggle.setAttribute('aria-pressed', String(!sendbar.hidden)); toolbar.append(sendToggle, reconnectButton); pane.append(toolbar, wrap);
  if (profile.kind === 'serial') {
    const signals = document.createElement('div'); signals.className = 'signals'; signals.hidden = true; const boxes: HTMLInputElement[] = [];
    const signalToggle = button('신호', () => { signals.hidden = !signals.hidden; signalToggle.setAttribute('aria-pressed', String(!signals.hidden)); });
    signalToggle.dataset.action = 'signals'; signalToggle.title = 'DTR/RTS/BREAK 제어 표시'; signalToggle.setAttribute('aria-pressed', 'false'); toolbar.insertBefore(signalToggle, reconnectButton);
    for (const name of ['DTR', 'RTS', 'BREAK']) { const label = document.createElement('label'); const box = document.createElement('input'); box.type = 'checkbox'; boxes.push(box); label.append(box, document.createTextNode(name)); signals.append(label); }
    signals.append(button('신호 적용', () => api.serialSignals(id, boxes[0].checked, boxes[1].checked, boxes[2].checked)), document.createTextNode('연결 시 신호 상태는 드라이버 기본값입니다.')); pane.append(signals);
  }
  const mode = document.createElement('select'); mode.add(new Option('TEXT', 'text')); mode.add(new Option('HEX', 'hex'));
  const command = document.createElement('input'); command.placeholder = '송신할 내용 · Enter로 전송'; command.ariaLabel = '송신 내용'; command.autocomplete = 'off';
  const eol = document.createElement('select'); for (const [label, name] of [['CR', 'cr'], ['LF', 'lf'], ['CR+LF', 'crlf'], ['없음', 'none']]) eol.add(new Option(label, name)); eol.value = profile.kind === 'serial' ? profile.eol : 'cr';
  const sendButton = document.createElement('button'); sendButton.textContent = '전송 →'; sendButton.type = 'submit'; sendbar.append(mode, command, eol, sendButton);
  enhance(view,command,api);
  let sending = false;
  // ↑/↓로 이전 송신 내용을 다시 불러온다. 입력을 고치면 기록 탐색을 끝낸다.
  command.addEventListener('input', () => { view.historyIndex = -1; });
  command.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (!browseHistory(view, command, event.key === 'ArrowUp' ? -1 : 1)) return;
    event.preventDefault();
    command.setSelectionRange(command.value.length, command.value.length);
  });
  sendbar.addEventListener('submit', event => {
    event.preventDefault(); if (sending) return;
    const text = command.value;
    const bytes = (() => { try { return encodeSend(text, mode.value as 'text' | 'hex', eol.value); } catch (error) { toast((error as Error).message); return null; } })();
    if (!bytes?.length) return;
    keepTemporary(view.id);
    sending = true; sendButton.disabled = true;
    void run(async () => { await send(view, bytes); recordHistory(view, text); command.value = ''; }).finally(() => { sending = false; sendButton.disabled = false; });
  });
  pane.append(filter.panel, sendbar, message); bindMarkup(pane); element('workspace').append(pane); views.set(id, view);
  if (owner) {
    temporaryTabs.add(id, owner.id);
    assignments.claim(owner.id, id, owner.label);
  }
  selectPane(id); term.open(host); view.observer.observe(wrap); fit(view);
  if (profile.kind === 'local') term.onWriteParsed(() => {
    const buffer = term.buffer.active;
    const line = buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true);
    const path = line?.match(/^PS ([a-z]:[\\/][^>]*?)>$/i)?.[1];
    if (path && path !== view.cwd) { view.cwd = path; snapshot(); }
  });
  term.onScroll(() => scheduleHighlights(view));
  term.onResize(() => { limitHistory(view); scheduleHighlights(view); });
  // 전송 순서를 유지하고 실패한 명령을 재연결 후 재전송하지 않는다.
  let writes: Promise<void> = Promise.resolve();
  term.onKey(() => keepTemporary(id));
  host.addEventListener('paste', () => keepTemporary(id), true);
  term.onData(data => { const bytes = profile.kind === 'serial' && data === '\r' ? encodeSend('', 'text', profile.eol) : new TextEncoder().encode(data); if (!bytes.length) return; writes = writes.then(() => send(view, bytes)).catch(error => toast((error as Error).message)); });
  bindTerminalClipboard(view, host);
  term.focus();
  try { await api.connect(id, profile, credentials, term.cols, term.rows, showIpv4); }
  finally { delete credentials.password; delete credentials.passphrase; }
  return id;
}
function keepTemporary(id: string) {
  if (temporaryTabs.keep(id)) {
    notify(tr('직접 사용한 임시 탭을 유지합니다. 자동 종료하지 않습니다.'));
    snapshot();
  }
}
async function closeView(id: string): Promise<void> {
  const view = views.get(id); if (!view) return;
  await api.disconnect(id);
  popup(id)?.close();
  temporaryTabs.keep(id); repeatGuard.forget(id);
  tags.delete(id); resumeShell.delete(id); views.delete(id); workspaceTabs.removeTab(id); view.filter.dispose();
  stopCapture(id);
  studio?.forget(id);
  await api.ai?.forgetTab(id);
  runningAiCommands.get(id)?.stop?.(new Error(tr('PowerShell 탭을 닫았습니다.')));
  const owner = assignments.owner(id);
  if (owner && assignments.get(owner)?.automatic) assignments.release(owner, id);
  view.observer.disconnect(); if (view.hexFrame !== undefined) cancelAnimationFrame(view.hexFrame); if (view.highlightTimer !== undefined) clearTimeout(view.highlightTimer); disposeAllHighlights(view); view.term.dispose(); view.pane.remove();
  if (filesId === id) { filesId = undefined; sidebarMode('sessions'); }
  const index = splitPaneIds.indexOf(id);
  splitPaneIds = splitPaneIds.filter(paneId => paneId !== id);
  if (activeId === id) activeId = splitPaneIds[Math.min(index, splitPaneIds.length - 1)] ?? [...views.keys()].at(-1);
  if (splitPaneIds.length < 2) splitPaneIds = [];
  renderWorkspace();
}
function renderWorkspace(): void {
  const home = homeSelected || views.size === 0;
  document.body.classList.toggle('on-home', home);
  element('empty').hidden = !home; element('workspace').hidden = home;
  element('home-tab').classList.toggle('active', home);
  element<HTMLButtonElement>('split').disabled = views.size < 2;
  const current = activeId ? views.get(activeId) : undefined;
  element<HTMLButtonElement>('toolbar-files').disabled = home || current?.profile.kind !== 'ssh' || current?.state !== 'connected';
  element<HTMLButtonElement>('toolbar-log').disabled = home || current?.state !== 'connected';
  const paneIds = (splitPaneIds.length ? splitPaneIds : activeId ? [activeId] : []).filter(id => !popup(id));
  if (!paneIds.length) {
    const first = [...views.keys()].find(id => !popup(id));
    if (first) paneIds.push(first);
  }
  element<HTMLButtonElement>('pop-terminal').disabled = home || !activeId;
  element('pop-terminal').textContent = activeId && popup(activeId) ? '↙' : '↗';
  element('pop-terminal').title = activeId && popup(activeId) ? tr('터미널을 원래 창으로 복귀') : tr('현재 터미널을 새 창으로 분리');
  element('workspace').dataset.paneCount = String(paneIds.length);
  document.body.classList.toggle('split', paneIds.length > 1);
  const tabs = element('tabs'); tabs.replaceChildren();
  for (const view of views.values()) {
    const position = paneIds.indexOf(view.id);
    view.pane.hidden = !popup(view.id) && (home || position < 0);
    view.pane.style.gridArea = ['a', 'b', 'c', 'd'][position] ?? '';
    view.pane.classList.toggle('active-pane', view.id === activeId);
    const grip = view.pane.querySelector<HTMLElement>('.details')!;
    grip.draggable = paneIds.length > 1 && position >= 0;
    grip.title = grip.draggable ? `${grip.textContent} ${tr('· 드래그로 분할 창 위치 변경')}` : grip.textContent ?? '';
    scheduleHex(view);
    if (!view.pane.hidden) scheduleHighlights(view);
    tabs.append(renderTab(view, home));
  }
  renderLiveOutput();
  snapshot();
  element('session-count').textContent = `${tr('활성 연결')} ${[...views.values()].filter(view => view.state === 'connected').length}`;
  requestAnimationFrame(() => { for (const view of views.values()) fit(view); });
}
function renderLiveOutput(): void {
  const current = !homeSelected && activeId ? views.get(activeId) : undefined;
  const toggle = element<HTMLButtonElement>('ai-watch');
  const sharing = Boolean(current && (shareAllOutput || current.shareOutput));
  toggle.textContent = current && shareAllOutput ? tr('자동 공유 중') : sharing ? tr('새 출력 공유 중지') : tr('이 탭의 새 출력 공유');
  toggle.setAttribute('aria-pressed', String(sharing));
  toggle.disabled = shareAllOutput || liveOutputBusy || !current || (!sharing && current.state !== 'connected');
  element('ai-watch-target').textContent = current?.label ?? '';
  const pinStatus = element('ai-pinned-tab');
  const pinned = aiPinnedTab && views.get(aiPinnedTab.id);
  pinStatus.hidden = !aiPinnedTab;
  pinStatus.textContent = pinned ? tr('AI 작업 탭 · ') + pinned.label + ' · ' + pinned.id.slice(0, 8) : tr('AI 전송 중지 · 닫힌 작업 탭을 다시 지정하세요.');
}
function renderWorkspaces(): void {
  const list = element<HTMLSelectElement>('workspaces-list');
  const current = list.value;
  list.replaceChildren(new Option(workspaces.length ? tr('작업 공간 선택') : tr('저장된 작업 공간 없음'), ''));
  for (const workspace of workspaces) list.add(new Option(workspace.name, workspace.id));
  if (workspaces.some(workspace => workspace.id === current)) list.value = current;
  for (const id of ['workspace-open-saved', 'workspace-delete']) element<HTMLButtonElement>(id).disabled = !list.value;
  element<HTMLButtonElement>('workspace-save').disabled = !views.size;
}
async function openWorkspaces(): Promise<void> {
  if (workspaceBusy) return;
  workspaces = await api.workspaces();
  renderWorkspaces();
  element<HTMLDialogElement>('workspaces-dialog').showModal();
}
function workspaceProfile(view: View): Profile {
  return profileSchema.parse({ ...view.profile, name: view.label, ...(view.cwd ? { cwd: view.cwd } : {}) });
}
function currentWorkspace(name: string, id: string = crypto.randomUUID(), tabs = [...views.values()]) {
  const active = Math.max(0, tabs.findIndex(view => view.id === activeId));
  const panes = splitPaneIds.map(id => tabs.findIndex(view => view.id === id)).filter(i => i >= 0);
  if (!panes.includes(active)) panes.length = 0;
  const secondary = panes.find(index => index !== active) ?? -1;
  return workspaceSchema.parse({
    id, name, tabs: tabs.map(workspaceProfile), active,
    project: {
      ...ratios, pin: tabs.findIndex(v => v.id === aiPinnedTab?.id), highlights: tabs[active].projectHighlights ?? highlights,
      settings: tabs.map(v => {
        const client = assignments.owner(v.id);
        const pin = assignments.get(client);
        return { filter: v.filter.settings(), client, label: pin?.label, task: pin?.task,
          pending: runningAiCommands.has(v.id) || !!v.interrupted, jobId: runningAiCommands.get(v.id)?.current?.jobId ?? v.interrupted };
      })
    },
    secondary: secondary < 0 ? null : secondary,
    secondaryFirst: secondary >= 0 && panes.indexOf(secondary) < panes.indexOf(active),
    ...(panes.length > 1 ? { panes } : {})
  });
}
async function saveWorkspace(): Promise<void> {
  const name = value('workspace-name').trim();
  const previous = workspaces.find(workspace => workspace.name === name);
  if (previous && !confirm(formatUi('“{0}” 작업 공간을 현재 배치로 덮어쓸까요?', name))) return;
  const workspace = currentWorkspace(name, previous?.id);
  const ids = [...views.keys()];
  workspaces = await api.saveWorkspace(workspace);
  workspaceTabs.set(workspace.id, ids);
  renderWorkspaces(); set('workspaces-list', workspace.id); renderWorkspaces();
  toast(formatUi('“{0}” 작업 공간을 저장했습니다.', workspace.name));
}
function restoreSsh(profile: Profile): Promise<string | undefined> {
  showDialog('ssh', profile);
  input('save-session').checked = false; input('save-session').disabled = true;
  element<HTMLButtonElement>('save-only').disabled = true;
  return new Promise(resolve => { workspaceConnection = resolve; });
}
async function restoreWorkspace(workspace: Workspace, active = () => true): Promise<void> {
  if (workspaceBusy) return;
  workspace = workspaceSchema.parse(workspace);
  workspaceBusy = true;
  element<HTMLDialogElement>('workspaces-dialog').close();
  const restored: (string | undefined)[] = [];
  try {
    for (const profile of workspace.tabs) {
      if (!active()) break;
      const target = JSON.stringify(profileSchema.parse(profile));
      const existing = [...views.values()].find(view => {
        if (temporaryTabs.has(view.id) || !connectionOpen(view) || restored.includes(view.id)) return false;
        const candidate = workspaceProfile(view);
        // A workspace saved before the first PowerShell prompt has no directory constraint.
        if (profile.kind === 'local' && !profile.cwd && candidate.kind === 'local') delete candidate.cwd;
        return JSON.stringify(candidate) === target;
      });
      try {
        restored.push(existing?.id ?? (profile.kind === 'ssh' ? await restoreSsh(profile) : await connect(profile, {})));
      } catch (error) {
        restored.push(undefined);
        toast((error as Error).message);
      }
    }
    const ids = restored.filter((id): id is string => Boolean(id && views.has(id)));
    workspaceTabs.set(workspace.id, ids);
    const project = workspace.project;
    if (project && ids.length) {
      ratios.x = project.x; ratios.y = project.y; resizePanes();
      const pin = restored[project.pin];
      if (pin && !assignments.size && !aiPinnedTab) aiPinnedTab = { id: pin };
      restored.forEach((id, index) => {
        const view = id && views.get(id);
        const saved = project.settings[index];
        if (!view || !saved) return;
        view.filter.restore(saved.filter);
        view.projectHighlights = project.highlights;
        disposeAllHighlights(view); refreshHighlights(view, true);
        if (saved.pending && !runningAiCommands.has(view.id)) {
          view.interrupted = saved.jobId ?? 'unknown';
          notify(view.label + tr(' · 이전 작업 종료 미확인 · 자동 재실행 안 함'));
        }
        if (!aiPinnedTab && saved.client && saved.label && !assignments.owner(view.id) && !assignments.get(saved.client)) {
          assignments.set(saved.client, view.id, saved.label);
          if (saved.task) assignments.task(saved.client, view.id, saved.task.name, saved.task.progress);
        }
      });
    }
    if (ids.length) {
      const legacy = workspace.secondary === null ? [workspace.active] : workspace.secondaryFirst
        ? [workspace.secondary, workspace.active] : [workspace.active, workspace.secondary];
      const panes = (workspace.panes ?? legacy).map(index => restored[index]).filter((id): id is string => Boolean(id && views.has(id)));
      const main = restored[workspace.active];
      activeId = main && views.has(main) ? main : panes[0] ?? ids[0];
      splitPaneIds = panes.length > 1 ? panes : [];
      homeSelected = false;
      reorderViews([...ids, ...[...views.keys()].filter(id => !ids.includes(id))]);
    }
    toast(formatUi('“{0}” 탭 {1}/{2}개 복원', workspace.name, ids.length, workspace.tabs.length));
  } finally { workspaceBusy = false; snapshot(); }
}
async function toggleLiveOutput(): Promise<void> {
  const view = !homeSelected && activeId ? views.get(activeId) : undefined;
  if (!api.ai || !view || shareAllOutput || liveOutputBusy) return;
  liveOutputBusy = true; renderLiveOutput();
  try {
    const enabled = !view.shareOutput;
    const result = await api.ai.watch(view.id, enabled);
    if (views.has(view.id)) view.shareOutput = enabled && result.enabled && !element('ai-sharing').hidden;
    if (!view.shareOutput && !shareAllOutput) { stopCapture(view.id); studio?.forget(view.id); }
    else studio?.stream(view.id);
  } finally {
    liveOutputBusy = false; renderWorkspace();
  }
}
function sidebarExpanded(expanded: boolean): void {
  document.body.classList.toggle('sidebar-collapsed', !expanded);
  element('side-toggle').setAttribute('aria-expanded', String(expanded));
  element('show-sessions').setAttribute('aria-expanded', String(expanded));
}
function toggleSessions(): void {
  const expanded = !document.body.classList.contains('sidebar-collapsed') && !element('sidebar-content').hidden;
  sidebarMode('sessions'); sidebarExpanded(!expanded);
}
function sidebarMode(mode: 'sessions' | 'files'): void {
  sidebarExpanded(true);
  element('sidebar-content').hidden = mode !== 'sessions'; element('files-panel').hidden = mode !== 'files';
  element('rail-sessions').classList.toggle('selected', mode === 'sessions'); element('rail-files').classList.toggle('selected', mode === 'files');
}
async function showFiles(view = activeId ? views.get(activeId) : undefined): Promise<void> {
  if (!view || view.profile.kind !== 'ssh' || view.state !== 'connected') throw new Error('먼저 SSH 세션을 연결하세요.');
  filesId = view.id; sidebarMode('files'); element('files-session').textContent = `${view.profile.username}@${view.profile.host}`; await loadFiles('.');
}
function local(showIpv4 = false): Promise<string> { return connect({ id: crypto.randomUUID(), name: tr(showIpv4 ? '로컬 IPv4' : '로컬 PowerShell'), kind: 'local' }, {}, showIpv4); }
function selectPane(id: string): void {
  const slot = splitPaneIds.findIndex(paneId => paneId === activeId);
  if (slot >= 0 && !splitPaneIds.includes(id)) splitPaneIds[slot] = id;
  activeId = id;
  homeSelected = false;
  renderWorkspace();
}
function split(count: number): void {
  if (!activeId || count > views.size) return;
  const order = [...new Set([...(splitPaneIds.length ? splitPaneIds : [activeId]), ...views.keys()])];
  const others = order.filter(id => id !== activeId).slice(0, count - 1);
  splitPaneIds = count > 1 ? order.filter(id => id === activeId || others.includes(id)) : [];
  homeSelected = false;
  renderWorkspace();
}
function aiTarget({ target: label, tabId }: AiRequest, requireTarget = false): View {
  if (tabId) {
    const view = views.get(tabId);
    if (view) return view;
    throw new Error('대상 탭을 찾을 수 없습니다. 열린 탭 목록을 다시 확인하세요.');
  }
  const matches = label ? [...views.values()].filter(view => view.label === label) : [];
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) throw new Error('같은 이름의 탭이 여러 개입니다. 열린 탭 목록의 tabId를 지정하세요.');
  const current = activeId ? views.get(activeId) : undefined;
  if (!label && !requireTarget && current) return current;
  throw new Error('대상 탭 ID 또는 정확한 이름을 지정하세요.');
}
function activateAiTab(view: View): void {
  selectPane(view.id); popup(view.id)?.focus(); view.term.focus();
}
function aiProfile(name: string): Profile {
  const matches = profiles.filter(profile => profile.name === name);
  if (matches.length !== 1) throw new Error('저장된 세션 이름을 정확히 지정하세요.');
  return matches[0];
}
function terminalKey(view: View, key: string): Uint8Array {
  if (key === 'enter') return encodeSend('', 'text', view.profile.kind === 'serial' ? view.profile.eol : 'cr');
  const cursorPrefix = view.term.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[';
  const keys = new Map([
    ['tab', '\t'], ['escape', '\x1b'], ['backspace', '\x7f'], ['ctrl+c', '\x03'], ['ctrl+d', '\x04'],
    ['up', cursorPrefix + 'A'], ['down', cursorPrefix + 'B'], ['right', cursorPrefix + 'C'], ['left', cursorPrefix + 'D']
  ]);
  const sequence = keys.get(key);
  if (!sequence) throw new Error('지원하지 않는 터미널 키입니다.');
  return new TextEncoder().encode(sequence);
}
async function runCommands(view: View, request: AiRequest, background?: Job): Promise<AiResult> {
  const commands = request.value.split('\n');
  const job: AiJob = { background: !!background && request.resultWaitMs == null, client: request.clientId, index: 0, count: commands.length, started: false, cancelling: false };
  const pin = aiPin(request);
  const results = [];
  runningAiCommands.set(view.id, job);
  try {
    for (const value of commands) {
      if (job.cancelling || Date.now() >= request.expires - 500 || views.get(view.id) !== view ||
          view.state !== 'connected' || aiPin(request) !== pin || element('ai-sharing').hidden) break;
      assignments.check(request.clientId, view.id);
      job.index++;
      job.started = false;
      const current = job.current = background ?? new Job(request.clientId ?? '', view.id, value);
      if (!background) jobs.add(current);
      view.interrupted = undefined;
      element('tabs').querySelector('[data-session-id="' + view.id + '"]')?.classList.add('ai-running');
      view.pane.classList.add('ai-running');
      snapshot();
      const result = await runPowerShell(view, { ...request, value, id: crypto.randomUUID() }, job, studio, () => activateAiTab(view)).catch(error => {
        current.end('unknown');
        view.interrupted = current.jobId;
        notify(view.label + ' · 명령 종료 미확인');
        records.record(request, view.id, value, { message: '실행 실패', output: String(error) }, true);
        throw error;
      });
      current.end(job.cancelling ? 'cancelled' : result.exitCode ? 'failed' : 'completed', result.exitCode);
      notify(view.label + ' · ' + (job.cancelling ? tr('중단 요청 후 종료') : tr(result.message)));
      records.record(request, view.id, value, result, job.cancelling);
      if (result.exitCode) studio?.streams.get(view.id)?.alert('PowerShell 비정상 종료', '종료 코드 ' + result.exitCode);
      if (request.action === 'run_command') return { ...result, message: (job.cancelling ? '중단 요청 후 실행 종료' : result.message) + ' · jobId ' + current.jobId };
      // JSON 이스케이프를 포함해 전체 응답을 MCP 출력 한도 안에 유지한다.
      let output = result.output;
      while (JSON.stringify(output).length > 14000 / commands.length) output = output.slice(Math.ceil(output.length / 4));
      results.push({ index: job.index, exitCode: result.exitCode, output, truncated: result.truncated || output !== result.output, cancelled: job.cancelling });
    }
    if (!results.length) throw new Error('실행 전에 탭 상태 또는 승인 기한이 변경되었습니다.');
    return { message: 'PowerShell 일괄 실행 ' + results.length + '/' + commands.length,
      output: JSON.stringify({ results, skipped: commands.length - results.length }), truncated: results.some(r => r.truncated) };
  } finally {
    runningAiCommands.delete(view.id);
    element('tabs').querySelector('[data-session-id="' + view.id + '"]')?.classList.remove('ai-running');
    view.pane.classList.remove('ai-running');
    snapshot();
  }
}
function guardCommands(request: AiRequest, view: View, commands: string[]) {
  try { repeatGuard.check(request.clientId ?? 'legacy', view.id, commands); }
  catch (error) { notify(view.label + ' · AI 동일 명령 반복 차단'); throw error; }
}
async function executeAiAction(request: AiRequest, terminal?: View, savedProfile?: Profile): Promise<AiResult> {
  const { action, value } = request;
  function mark(view: View) {
    if (request.clientLabel) lastAi.set(view, request.clientLabel);
  }
  function created(tabId: string) {
    const view = views.get(tabId);
    if (!view) throw new Error('생성한 탭이 닫혔습니다.');
    mark(view);
    renderWorkspace();
    return { message: '연결 탭을 생성했습니다.', output: JSON.stringify({ tabId, name: view.label, kind: view.profile.kind, state: view.state }) };
  }
  switch (action) {
    case 'claim_terminal':
      if (aiPinnedTab || runningAiCommands.has(terminal!.id) || terminal!.state !== 'connected') throw new Error('전체 고정 또는 실행 중인 작업이 없는 연결 탭을 선택하세요.');
      assignments.claim(request.clientId!, terminal!.id, request.clientLabel!);
      return 'AI 작업 탭을 선점했습니다.';
    case 'release_terminal':
      if (runningAiCommands.has(terminal!.id)) throw new Error('명령이 종료된 뒤 반환하세요.');
      const disposable = temporaryTabs.has(terminal!.id);
      assignments.release(request.clientId!, terminal!.id);
      if (disposable) { await closeView(terminal!.id); return 'AI 임시 탭과 하위 프로세스를 정리했습니다.'; }
      return 'AI 작업 탭을 반환했습니다.';
    case 'set_task_status': {
      const { task, progress } = JSON.parse(value);
      assignments.task(request.clientId!, terminal!.id, task, progress); snapshot();
      return '작업 진행률을 갱신했습니다.';
    }
    case 'get_terminal_state': {
      const view = terminal!;
      const job = runningAiCommands.get(view.id);
      const pin = assignments.get(assignments.owner(view.id));
      return { message: '터미널 상태', output: JSON.stringify({ tabId: view.id, state: view.state, aiClient: aiLabel(view),
        jobId: job && job.client === request.clientId ? job.current?.jobId : undefined,
        assigned: !!pin, claimed: !!pin?.automatic, task: pin?.task, interruptedJobId: view.interrupted, running: !!job, commandIndex: job?.index,
        commandCount: job?.count, cancelling: job?.cancelling, canCancel: !!job?.started && !job.cancelling && job.client === request.clientId }) };
    }
    case 'cancel_job':
    case 'cancel_command': {
      const job = runningAiCommands.get(terminal!.id);
      if (action === 'cancel_job' && jobs.own(request.clientId, JSON.parse(value).jobId) !== job?.current) throw new Error('이미 종료된 작업입니다.');
      if (!job?.started || job.client !== request.clientId || job.cancelling) throw new Error('이 AI가 중단할 수 있는 명령이 없습니다.');
      job.cancelling = true;
      try { await api.write(terminal!.id, terminalKey(terminal!, 'ctrl+c')); }
      catch (error) { job.cancelling = false; throw error; }
      return 'Ctrl+C를 전송했습니다. 실행 종료는 상태 조회로 확인하세요.';
    }
    case 'rename_tab': {
      const view = terminal!;
      if (renamingId) throw new Error('사용자가 탭 이름을 편집하고 있습니다.');
      const name = value.trim();
      await api.ai!.renameTab(view.id, name);
      view.label = name;
      mark(view);
      renderWorkspace();
      return { message: '탭 이름을 변경했습니다.', output: JSON.stringify({ tabId: view.id, name }) };
    }
    case 'create_connection': {
      const profile = savedProfile!;
      if (profile.kind === 'ssh' && profile.auth === 'password') {
        if (element<HTMLDialogElement>('connection-dialog').open || workspaceConnection) throw new Error('이미 다른 연결을 설정하고 있습니다.');
        const id = await restoreSsh(profile);
        if (!id) throw new Error('SSH 연결이 취소되었거나 실패했습니다.');
        return created(id);
      }
      return created(await connect(profile, {}));
    }
    case 'list_tabs': return {
      message: '열린 터미널 탭을 확인했습니다.',
      output: JSON.stringify([...views.values()].map(view => ({ tabId: view.id, name: view.label, kind: view.profile.kind, state: view.state, active: !homeSelected && view.id === activeId, aiPinned: view.id === aiPin(request)?.id, aiClient: aiLabel(view), interruptedJobId: view.interrupted, assignedElsewhere: !!assignments.owner(view.id) && assignments.owner(view.id) !== request.clientId })))
    };
    case 'home': element('home-tab').click(); break;
    case 'switch_tab': activateAiTab(terminal!); break;
    case 'search': {
      const view = aiTarget(request); activateAiTab(view);
      view.searchOptions.regex = false;
      showTools(true); view.searchInput.value = value; findNext(view); view.searchInput.focus(); break;
    }
    case 'set_theme':
      if (value !== 'dark' && value !== 'light') throw new Error('테마를 light 또는 dark로 지정하세요.');
      await changeTheme(value); break;
    case 'open_session': {
      const profile = savedProfile!;
      if (!profiles.includes(profile)) throw new Error('승인 대기 중에 저장된 세션이 변경되었습니다.');
      if (profile.kind === 'local') await connect(profile, {});
      else showDialog(profile.kind, profile);
      return '저장된 세션을 열었습니다. SSH·시리얼은 앱의 연결 설정에서 확인 후 연결할 수 있습니다.';
    }
    case 'connect_saved': {
      const profile = savedProfile!;
      if (!profiles.includes(profile)) throw new Error('승인 대기 중에 저장된 세션이 변경되었습니다.');
      if (profile.kind === 'ssh' && profile.auth === 'password') {
        showDialog('ssh', profile); return '연결 창을 열었습니다. 비밀번호를 입력하세요.';
      }
      return created(await connect(profile, {}));
    }
    case 'new_ssh': showDialog('ssh'); break;
    case 'new_serial': showDialog('serial'); break;
    case 'new_local': return created(await local());
    case 'show_local_ipv4': await local(true); return '로컬 PowerShell에 IPv4 조회를 시작했습니다.';
    case 'disconnect': await api.disconnect(terminal!.id); break;
    case 'reconnect': {
      const view = terminal!;
      if (connectionOpen(view)) throw new Error('이미 연결 중인 탭입니다.');
      await reconnect(view); break;
    }
    case 'clear_terminal': clearTerminal(terminal!); break;
    case 'run_command_async': {
      const view = terminal!;
      const { command, requestKey } = JSON.parse(value);
      if (!request.clientId || view.state !== 'connected') throw new Error('연결된 PowerShell 탭이 필요합니다.');
      const prior = requestKey && jobs.items.find(x => x.client === request.clientId && x.key === requestKey);
      if (prior) {
        if (prior.command !== command || prior.tabId !== view.id) throw new Error('다른 명령에서 사용한 요청 키입니다.');
        return { message: '기존 작업', output: JSON.stringify(prior.status()) };
      }
      if (runningAiCommands.has(view.id)) throw new Error('이 탭에서 이미 명령을 실행 중입니다.');
      guardCommands(request, view, [command]);
      mark(view);
      const item = new Job(request.clientId, view.id, command, requestKey);
      jobs.add(item);
      void runCommands(view, { ...request, action: 'run_command', value: command, expires: Date.now() + 86400000 }, item)
        .catch(error => {
          if (item.state === 'running') item.end('unknown');
          toast(String(error));
        });
      return { message: '백그라운드 실행 요청', output: JSON.stringify(item.status()) };
    }
    case 'run_command':
    case 'execute_batch':
    case 'send_text':
    case 'send_batch':
    case 'send_hex':
    case 'send_key': {
      const view = terminal!;
      if (views.get(view.id) !== view || view.state !== 'connected') throw new Error('승인 대기 중에 대상 연결이 종료되었습니다.');
      if (runningAiCommands.has(view.id) && !(action === 'send_key' && value === 'ctrl+c')) {
        throw new Error('이 탭에서 PowerShell 명령을 실행 중입니다.');
      }
      if (action !== 'send_key' && view.profile.kind !== 'serial') guardCommands(request, view, value.split(/[\r\n]+/));
      if (action === 'run_command' || action === 'execute_batch') {
        mark(view);
        if (action !== 'run_command' || request.resultWaitMs == null) return runCommands(view, request);
        if (request.expires - Date.now() < 1500) throw new Error('승인 기한이 지나 명령을 전송하지 않았습니다.');
        const item = new Job(request.clientId ?? '', view.id, value);
        jobs.add(item);
        const execution = runCommands(view, request, item).catch(error => {
          if (item.state === 'running') item.end('unknown');
          throw error;
        });
        // Reply before the MCP deadline, keeping the same job, listener and tab lock.
        const wait = Math.min(request.resultWaitMs, request.expires - Date.now() - 1500);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const pending = new Promise<AiResult>(resolve => {
            timer = setTimeout(() => resolve({
              message: '실행 요청 처리 중 · 재전송하지 말고 wait_for_job으로 확인하세요. jobId ' + item.jobId,
              output: JSON.stringify(item.status())
            }), Math.max(0, wait));
          });
          return await Promise.race([execution, pending]);
        } finally { clearTimeout(timer); }
      }
      const bytes = action === 'send_key' ? terminalKey(view, value) : encodeSend(value, action === 'send_hex' ? 'hex' : 'text', request.eol);
      if (!bytes.length) throw new Error('전송할 바이트가 없습니다.');
      await api.write(view.id, bytes);
      mark(view);
      activateAiTab(view);
      return action === 'send_batch' ? '명령 묶음 전송 완료' : '전송 완료';
    }
    case 'show_sftp': await showFiles(terminal!); break;
    case 'show_settings': openTerminalSettings(); break;
    case 'toggle_split': split(splitPaneIds.length ? 1 : 2); break;
    case 'set_split_layout': {
      const ids: unknown = JSON.parse(value);
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > 4 || new Set(ids).size !== ids.length ||
        !ids.every(id => typeof id === 'string' && views.has(id))) {
        throw new Error('서로 다른 열린 탭 ID를 1~4개 지정하세요.');
      }
      splitPaneIds = ids.length > 1 ? ids : [];
      activateAiTab(views.get(ids[0])!);
      break;
    }
    case 'show_palette': openCommandPalette(); break;
    case 'show_home_settings': element('home-tab').click(); showHomeAppearance(); break;
    case 'toggle_sidebar': toggleSessions(); break;
    case 'refresh_ports': await refreshPorts(); break;
    case 'toggle_hex': {
      const view = aiTarget(request); activateAiTab(view);
      view.hexMode = !view.hexMode; view.hex.hidden = !view.hexMode; scheduleHex(view); break;
    }
    case 'show_signals': {
      const view = terminal!;
      if (view.profile.kind !== 'serial') throw new Error('시리얼 탭을 지정하세요.');
      activateAiTab(view);
      view.pane.querySelector<HTMLButtonElement>('button[data-action="signals"][aria-pressed="false"]')?.click(); break;
    }
    case 'choose_log':
      if (!await api.logStart(terminal!.id)) throw new Error('로그 저장을 취소했습니다.');
      break;
    case 'stop_log': await api.logStop(terminal!.id); break;
    case 'choose_upload': {
      const view = terminal!;
      if (filesId !== view.id) await showFiles(view);
      if (!await uploadFile(view.id)) throw new Error('파일 전송을 취소했습니다.');
      break;
    }
    case 'close_tab': await closeView(terminal!.id); break;
    default: return automate(request, terminal);
  }
  return '앱 조작을 적용했습니다.';
}
async function automate(request: AiRequest, view?: View): Promise<AiResult> {
  const op = request.action;
  const a = JSON.parse(request.value);
  const active = () => !element('ai-sharing').hidden && Date.now() < request.expires - 500;
  const reply = (data: unknown) => {
    const output = JSON.stringify(data);
    if (output.length > 16000) throw new Error('결과가 너무 깁니다. 세션 또는 대상 경로를 좁혀 주세요.');
    return { message: '작업 완료', output };
  };
  const remaining = Math.max(1, request.expires - Date.now() - 1000);
  if (['wait_for_device', 'monitor_process'].includes(op)) a.timeoutMs = Math.min(remaining, a.timeoutMs ?? 10000);
  if (['capture_serial', 'send_and_receive', 'analyze_packets', 'wait_for_pattern'].includes(op)) a.timeoutMs = Math.min(remaining, a.timeoutMs ?? 2000);
  switch (op) {
    case 'list_jobs': {
      const mine = jobs.items.filter(item => item.client === request.clientId);
      const offset = a.offset ?? 0;
      return reply({ total: mine.length, jobs: mine.slice(offset, offset + 32).map(item => item.status()) });
    }
    case 'get_job_output':
    case 'wait_for_job': {
      const item = jobs.own(request.clientId, a.jobId);
      if (op === 'wait_for_job') await item.wait(Math.min(remaining, a.timeoutMs ?? 10000));
      return reply(item.page(a.offset));
    }
    case 'list_workspaces': return reply(listPage((await api.workspaces()).map(w => ({ name: w.name, tabs: w.tabs.length })), a.offset));
    case 'list_saved_sessions': return reply(listPage(profiles.map(p => ({ name: p.name, kind: p.kind })), a.offset));
    case 'get_connection_info': {
      const v = view!;
      return reply({ tabId: v.id, name: v.label, kind: v.profile.kind, state: v.state, destination: description(v.profile), aiClient: aiLabel(v) });
    }
    case 'save_workspace':
    case 'open_workspace':
    case 'close_workspace': {
      const name = a.name.trim();
      const saved = await api.workspaces();
      const matches = saved.filter(w => w.name === name);
      if (!active() || workspaceBusy || workspaceConnection) throw new Error('다른 작업 공간을 복원 중이거나 요청이 만료되었습니다.');
      if (op === 'save_workspace') {
        if (matches.length || !views.size) throw new Error('탭을 열고 새 작업 공간 이름을 지정하세요.');
        const workspace = currentWorkspace(name);
        const ids = [...views.keys()];
        workspaces = await api.saveWorkspace(workspace);
        workspaceTabs.set(workspace.id, ids);
        return reply({ name, tabIds: ids });
      }
      if (matches.length !== 1) throw new Error('작업 공간의 이름을 확인하세요.');
      const workspace = matches[0];
      if (op === 'open_workspace') {
        await restoreWorkspace(workspace, active);
        return reply({ name, tabIds: workspaceTabs.get(workspace.id), requested: workspace.tabs.length });
      }
      const ids = (workspaceTabs.get(workspace.id) ?? []).filter(id => views.has(id));
      if (!ids.length) throw new Error('이 앱에서 저장하거나 복원한 열린 탭이 없습니다.');
      const check = (id: string) => {
        const owner = assignments.owner(id);
        if (!active() || runningAiCommands.has(id) || (owner && owner !== request.clientId)
            || [...workspaceTabs].some(([key, tabs]) => key !== workspace.id && tabs.includes(id)))
          throw new Error('다른 작업 공간과 겹치거나 사용 중인 탭이 있습니다.');
      };
      ids.forEach(check);
      for (const id of ids) { check(id); await closeView(id); }
      workspaceTabs.delete(workspace.id);
      return reply({ closed: ids });
    }
    case 'get_command_history': case 'get_command_result': case 'get_last_error':
    case 'get_session_summary': case 'save_checkpoint': case 'load_checkpoint':
      return reply(records.query(op, a, [...views.values()].map(v => v.label)));
    case 'list_serial_ports': return reply(await api.ports());
    case 'wait_for_device': return reply(await waitDevice(api, a, active));
    case 'serial_control': case 'capture_serial': case 'send_and_receive': case 'wait_for_pattern': case 'analyze_packets': {
      if (!view || view.profile.kind !== 'serial' || view.state !== 'connected') throw new Error('연결된 시리얼 탭을 지정하세요.');
      if (op === 'serial_control') {
        await api.serialSignals(view.id, a.dtr, a.rts, a.brk);
        view.pane.querySelectorAll<HTMLInputElement>('.signals input').forEach((box, i) => { box.checked = [a.dtr, a.rts, a.brk][i]; });
        return '시리얼 신호를 적용했습니다.';
      }
      return reply(await serialRead(api, view.id, op, a, () => active() && views.get(view.id) === view && (shareAllOutput || view.shareOutput)));
    }
    case 'list_processes': case 'get_process_tree': case 'get_resource_usage': case 'get_resource_alerts': case 'detect_orphans': case 'monitor_process':
      return reply(await processQuery(api.ai!, op, a, active));
    case 'run_ssh_command': case 'list_remote_files': case 'upload_file': case 'download_file': case 'compare_files': case 'sync_directory': {
      if (!view || view.profile.kind !== 'ssh' || view.state !== 'connected') throw new Error('연결된 SSH 탭을 지정하세요.');
      if (op === 'run_ssh_command') {
        guardCommands(request, view, [a.command]);
        lastAi.set(view, request.clientLabel!);
        activateAiTab(view);
        const result = await api.ai!.sshExec(view.id, a.command, Math.min(remaining, a.timeoutMs ?? 30000)).catch(error => {
          records.record(request, view.id, a.command, { message: 'SSH 실행 실패', output: String(error) }, true);
          throw error;
        });
        const answer = { ...result, message: 'SSH 종료 코드 ' + result.exitCode };
        if (result.exitCode) studio?.streams.get(view.id)?.alert('SSH 비정상 종료', answer.message);
        records.record(request, view.id, a.command, answer);
        return answer;
      }
      if (op === 'list_remote_files') {
        const list = await api.listFiles(view.id, a.remotePath);
        const start = a.offset ?? 0;
        return reply({ path: list.path, total: list.entries.length, entries: list.entries.slice(start, start + 30) });
      }
      const result = await api.ai!.fileOperation(view.id, op, { ...a, request: request.id });
      if (result === null) throw new Error('파일 전송이 취소되었습니다.');
      return reply(result);
    }
    default: return reply(await studio!.handle(request, active, view));
  }
}
const resumeKey = 'dalbear.resume.v1';
const resumeId = crypto.randomUUID();
let lastSnapshot = '';
let readyForSnapshot = false;
input('auto-resume').checked = localStorage.getItem('resume.enabled') === 'true';
function snapshot() {
  if (!readyForSnapshot || workspaceBusy || !input('auto-resume').checked) return;
  try {
    const persistent = [...views.values()].filter(view => !temporaryTabs.has(view.id));
    if (!persistent.length) {
      lastSnapshot = '';
      localStorage.removeItem(resumeKey);
      localStorage.removeItem(resumeKey + '.previous');
      return;
    }
    const next = encodeResume(currentWorkspace('마지막 작업', resumeId, persistent), persistent.map(v => v.protectedEnvironment));
    if (next === lastSnapshot) return;
    if (lastSnapshot) {
      try { localStorage.setItem(resumeKey + '.previous', lastSnapshot); }
      catch { localStorage.removeItem(resumeKey + '.previous'); }
    }
    localStorage.setItem(resumeKey, next);
    lastSnapshot = next;
  } catch { notify(tr('작업 복구 정보를 저장하지 못했습니다.')); }
}
input('auto-resume').onchange = () => {
  localStorage.setItem('resume.enabled', String(input('auto-resume').checked));
  if (!input('auto-resume').checked) {
    lastSnapshot = '';
    localStorage.removeItem(resumeKey);
    localStorage.removeItem(resumeKey + '.previous');
  }
  else snapshot();
};
window.addEventListener('pagehide', snapshot);
element('workspace').addEventListener('change', snapshot);
element('workspace').addEventListener('click', event => {
  if ((event.target as Element).closest('.log-filter, [aria-pressed]')) snapshot();
});
let processRows: import('./monitor').Snapshot['rows'] = [];
const reaping = new Set<string>();
function cleanupTemporary(state: import('./monitor').Clients) {
  repeatGuard.prune();
  if (state.recovering) return;
  for (const id of views.keys()) {
    const owner = assignments.owner(id);
    if (owner) temporaryTabs.reassign(id, owner);
  }
  const online = new Set(state.clients.map(c => c.id));
  for (const id of temporaryTabs.expired(online, id => runningAiCommands.has(id) || reaping.has(id))) {
    reaping.add(id);
    void run(() => closeView(id)).finally(() => reaping.delete(id));
  }
}
function dashboard(state: import('./monitor').Clients) {
  cleanupTemporary(state);
  const panel = element('job-dashboard');
  if (panel.matches(':active')) return;
  panel.replaceChildren();
  if (!state.enabled) return;
  const status = document.createElement('small');
  status.textContent = (state.recovering ? tr('MCP 복구 중') : tr('MCP 연결 허용')) + ' · AI ' + state.clients.length + tr(' · 요청 ') + state.pending;
  panel.append(status);
  for (const client of state.clients) {
    const pin = assignments.get(client.id);
    const current = [...runningAiCommands].filter(([, job]) => job.client === client.id);
    const targets = current.length ? current.map(([id]) => id) : [pin?.id ?? aiPinnedTab?.id ?? [...views.values()].find(v => lastAi.get(v) === client.label)?.id];
    for (const id of targets) {
      const view = id && views.get(id);
      const row = document.createElement('article');
      const job = id && runningAiCommands.get(id)?.client === client.id ? runningAiCommands.get(id) : undefined;
      const target = job?.current;
      const info = job?.current ? tr('실행 중 · ') + Math.floor((Date.now() - job.current.since) / 1000) + tr('초') :
        pin?.task ? pin.task.name + ' · ' + pin.task.progress + '%' : tr('대기');
      const title = client.label + ' · ' + (client.ms ?? '–') + 'ms\n' + (view ? view.label : tr('미지정')) + ' · ' + info;
      const focus = button(title, () => { if (view) activateAiTab(view); });
      focus.disabled = !view;
      row.append(focus);
      if (view) {
        const resources = processRows.filter(p => p.tab === view.id);
        const memory = resources.reduce((sum, p) => sum + (p.ram ?? 0), 0);
        focus.append(document.createTextNode(' · ' + resources.length + tr('개 프로세스 · ') + Math.round(memory / 1048576) + ' MiB'));
        if (temporaryTabs.has(view.id)) row.append(button(tr('유지'), () => keepTemporary(view.id), tr('임시 탭 자동 종료 해제')));
      }
      if (!pin && !aiPinnedTab && !current.length && client.id !== 'legacy') {
        row.append(button(tr('임시 탭'), async () => {
          if (assignments.get(client.id) || aiPinnedTab || element('ai-sharing').hidden) return;
          if (!confirm(tr('이 AI 전용 PowerShell을 엽니다. AI가 탭을 반환하면 즉시, 연결이 끊어지면 유휴 상태로 90초 후 탭과 하위 프로세스를 종료합니다. 직접 입력하거나 유지를 선택하면 자동 종료하지 않습니다.'))) return;
          await connect({ kind: 'local', id: crypto.randomUUID(), name: (tr('임시 · ') + client.label).slice(0,100) }, {}, false, client);
        }));
      }
      if (pin?.task) {
        const progress = document.createElement('progress');
        progress.max = 100; progress.value = pin.task.progress;
        progress.title = pin.task.name;
        focus.append(progress);
      }
      if (job?.started && view) {
        const stop = button(tr('중단'), async () => {
          if (!target || runningAiCommands.get(view.id)?.current !== target || job.cancelling) return;
          job.cancelling = true;
          try { await api.write(view.id, terminalKey(view, 'ctrl+c')); }
          catch (error) { job.cancelling = false; throw error; }
        });
        stop.disabled = job.cancelling;
        row.append(stop);
      }
      panel.append(row);
    }
  }
}
mountWorkbench(snapshot);
element('pop-terminal').onclick = () => void run(async () => {
  const view = activeId && views.get(activeId);
  if (!view) return;
  detach(view.id, view.label, view.pane, () => {
    if (!views.has(view.id)) { view.pane.remove(); return; }
    selectPane(view.id);
  });
  renderWorkspace();
});
mountLayout();
mountDesk(api,records,()=>[...views.values()],()=>homeSelected?undefined:activeId,
  id=>{const v=views.get(id);if(v)activateAiTab(v);},
  ()=>{applyTheme(theme);reorderViews([...views.keys()].sort((a,b)=>(tags.get(a)?.group??'').localeCompare(tags.get(b)?.group??'')));},
  p=>showDialog('ssh',p));
element('workspace').addEventListener('pointerdown',e=>{
  if(localStorage.getItem('dx.hide')==='true' && (e.target as Element).closest('.terminal-wrap'))sidebarExpanded(false);
});
window.addEventListener('backend-reset',e=>{
  if((e as CustomEvent).detail){toast(tr('연결 서비스 복구 완료 · 탭에서 다시 연결하세요.'));return;}
  resumeShell.clear();
  for(const v of views.values()){
    v.log=false;v.logButton.textContent=tr('○ 로그');v.logButton.classList.remove('recording');
    onEvent({id:v.id,type:'state',state:'disconnected',message:'연결 서비스 중단 · 출력 보존됨'});
  }
});
const studio = api.ai && new Studio(api.ai, assignments, id => !!aiPinnedTab || runningAiCommands.has(id), (id, kind) => {
  if (kind !== 'PowerShell 비정상 종료' && !kind.endsWith('연결 종료')) notify((views.get(id)?.label ?? 'AI') + ' · ' + kind);
});
if (studio && api.ai) {
  mountStudio(api.ai, studio, () => activeId);
  setInterval(() => {
    if (studio.rules.idle) for (const [id, stream] of studio.streams) {
      if (views.get(id)?.state === 'connected') stream.idle(studio.rules.idle);
    }
  }, 1000);
}
if (api.ai) records.mount();
if (api.ai) mountMonitor(api.ai, assignments, () => new Map([...views.values()].map(v => [v.id, v.label])), () => aiPinnedTab?.id, rows => {
  processRows = rows.map(sample => sample.row);
  studio?.samples(rows);
}, dashboard, id => temporaryTabs.has(id));
if (api.ai) mountAiPanel(api.ai, () => {
  const candidates = [...views.values()].filter(view => !view.pane.hidden && view.term.hasSelection());
  const view = candidates.find(view => view.id === activeId) ?? candidates[0];
  if (!view) throw new Error(tr('터미널에서 공유할 텍스트를 먼저 선택하세요.'));
  return { title: view.label, text: view.term.getSelection() };
}, request => {
  const sendRequest = isAiSend(request.action);
  const pin = aiPin(request);
  const pinned = sendRequest && pin ? views.get(pin.id) : undefined;
  if (sendRequest && pin) {
    if (!pinned) throw new Error('AI 작업 탭이 닫혔습니다. 사용할 탭을 다시 지정하세요.');
    if ((request.tabId && request.tabId !== pinned.id) || (request.target && request.target !== pinned.label)) {
      throw new Error('AI 작업 탭이 고정되어 있습니다. 고정된 탭의 ID를 지정하거나 대상을 생략하세요.');
    }
  }
  const needsTarget = request.tabId || sendRequest || ['switch_tab', 'disconnect', 'reconnect', 'clear_terminal', 'read_output', 'show_signals', 'choose_log', 'stop_log', 'choose_upload', 'close_tab'].includes(request.action);
  const terminal = pinned ?? (needsTarget ? aiTarget(request, true) : request.action === 'show_sftp' ? aiTarget(request) : undefined);
  if (terminal) assignments.check(request.clientId, terminal.id);
  const cancelTarget = request.action === 'cancel_command' && terminal ? runningAiCommands.get(terminal.id)?.stop : undefined;
  if (['run_command_async', 'run_command', 'execute_batch'].includes(request.action) && terminal?.profile.kind !== 'local') {
    throw new Error('현재 명령 실행은 로컬 PowerShell 탭만 지원합니다.');
  }
  const targetLabel = terminal && (pinned || request.tabId) ? `${terminal.label} · ${terminal.id.slice(0, 8)}` : undefined;
  const savedProfile = request.action === 'create_connection' ? temporaryProfile(request.value)
    : ['open_session', 'connect_saved'].includes(request.action) ? aiProfile(request.value) : undefined;
  const profile = terminal?.profile ?? savedProfile;
  const destination = profile && description(profile);
  if (request.action === 'read_output') {
    const buffer = terminal!.term.buffer.active;
    const end = Math.min(buffer.length, buffer.baseY + terminal!.term.rows);
    const lines: string[] = [];
    // 출력이 짧을 때 화면 아래의 빈 줄이 최근 출력 범위를 차지하지 않게 한다.
    for (let index = end - 1; index >= 0 && lines.length < 40; index--) {
      const line = buffer.getLine(index)?.translateToString(true) ?? '';
      if (line || lines.length || index < buffer.baseY) lines.push(line);
    }
    const output = lines.reverse().join('\n').trimEnd().slice(-8000);
    return { targetLabel, destination, preview: output || '표시할 출력이 없습니다.', execute: async () => ({ message: '공유한 최근 터미널 출력입니다.', output }) };
  }
  return { targetLabel, destination, execute: () => {
    if (request.action === 'cancel_command' && (!cancelTarget || runningAiCommands.get(terminal!.id)?.stop !== cancelTarget)) throw new Error('중단 대상 명령이 이미 종료되었습니다.');
    if (sendRequest && aiPin(request) !== pin) throw new Error('승인 대기 중에 AI 작업 탭이 변경되었습니다.');
    if (terminal) assignments.check(request.clientId, terminal.id);
    if (terminal && (views.get(terminal.id) !== terminal || (!pinned && !request.tabId && request.target && terminal.label !== request.target))) throw new Error('승인 대기 중에 대상 탭이 변경되었습니다.');
    return executeAiAction(request, terminal, savedProfile);
  } };
}, ({ enabled, shareAllOutput: shareAll }) => {
  shareAllOutput = shareAll;
  if (!enabled) {
    element('job-dashboard').replaceChildren();
    jobs.items = []; repeatGuard.clear();
    // Preserve temporary reservations until the grace period expires or the owner returns.
    for (const [id, pin] of assignments.offline([])) if (!temporaryTabs.has(pin.id)) assignments.set(id, '');
    studio?.reset();
  }
  if (!enabled) for (const view of views.values()) view.shareOutput = false;
  for (const view of views.values()) {
    if (!shareAll && !view.shareOutput) { stopCapture(view.id); studio?.forget(view.id); }
    else studio?.stream(view.id);
  }
  renderWorkspace();
});
let filesRequest = 0;
let listedPath: string | undefined;
async function uploadFile(id: string): Promise<string | null> {
  if (id !== filesId || !listedPath || listedPath !== value('remote-path')) throw new Error(tr('업로드할 디렉터리를 먼저 열어 주세요.'));
  return api.upload(id, listedPath);
}
async function loadFiles(directory: string): Promise<void> {
  if (!filesId) return;
  const id = filesId; const request = ++filesRequest;
  listedPath = undefined;
  element('file-list').replaceChildren();
  set('remote-path', directory);
  element<HTMLButtonElement>('files-upload').disabled = true;
  const result = await api.listFiles(id, directory);
  if (filesId !== id || request !== filesRequest) return;
  listedPath = result.path;
  set('remote-path', result.path);
  element<HTMLButtonElement>('files-upload').disabled = false;
  const list = element('file-list');
  for (const file of result.entries) {
    const remote = `${result.path.replace(/\/$/, '')}/${file.name}`; const row = document.createElement('div'); row.className = `file-row${file.directory ? ' directory' : ''}`;
    const symbol = document.createElement('span'); symbol.textContent = file.directory ? '▱' : '▫'; const name = document.createElement('span'); name.className = 'file-name'; name.textContent = file.name; name.title = file.name;
    const size = document.createElement('span'); size.className = 'file-size'; size.textContent = file.directory ? '' : file.size.toLocaleString(); row.append(symbol, name, size);
    if (file.directory) { row.tabIndex = 0; row.addEventListener('dblclick', () => { void run(() => loadFiles(remote)); }); row.addEventListener('keydown', event => { if (event.key === 'Enter') void run(() => loadFiles(remote)); }); }
    else row.append(button('↓', () => api.download(id, remote), tr('다운로드')));
    list.append(row);
  }
  if (!result.entries.length) list.textContent = tr('빈 디렉터리입니다.');
}
function scheduleHex(view: View): void {
  if (!view.hexMode || view.pane.hidden || view.hexFrame !== undefined) return;
  // HEX 화면이 보일 때만 프레임당 한 번 변환하고 그린다.
  view.hexFrame = requestAnimationFrame(() => {
    view.hexFrame = undefined;
    if (!view.hexMode || view.pane.hidden) return;
    view.hex.textContent = view.hexHistory.format();
    view.hex.scrollTop = view.hex.scrollHeight;
  });
}
let lastStatus: { label: string; message: string } | undefined;
function renderStatus() {
  if (lastStatus) element('status').textContent = lastStatus.label + ' · ' + tr(lastStatus.message);
}
window.addEventListener('languagechange-ui', () => {
  for (const view of views.values()) {
    refreshMarkup(view.pane);
    view.connectButton.textContent = tr(connectionOpen(view) ? '연결 종료' : '다시 연결');
    view.logButton.textContent = tr(view.log ? '● 로그 종료' : '○ 로그');
  }
  showTools(!document.body.classList.contains('minimal'));
  renderStatus();
  renderProfiles();
  renderWorkspace();
  void run(refreshPorts);
});
function onEvent(event: AppEvent): void {
  const view = views.get(event.id);
  if (!view) { if (event.type === 'data') api.ack(event.id, event.bytes.length); return; }
  if (event.type === 'data') {
    const bytes = new Uint8Array(event.bytes); view.term.write(bytes, () => api.ack(event.id, bytes.length));
    if (event.received !== false && (shareAllOutput || view.shareOutput) && !runningAiCommands.has(view.id)) {
      studio?.stream(view.id).push(bytes, studio.rules);
    }
    view.hexHistory.append(bytes);
    if(!view.pane.hidden){scheduleHex(view);scheduleHighlights(view);}
  } else if (event.type === 'state') {
    if (shareAllOutput || view.shareOutput) {
      const stream = studio?.stream(view.id);
      if (event.state === 'error' || event.state === 'disconnected') stream?.alert(view.profile.kind + ' 연결 종료', event.message);
    }
    if (event.state !== 'connected') {
      if (event.state === 'error' || event.state === 'disconnected') notify(view.label + ' · ' + event.message);
      runningAiCommands.get(view.id)?.stop?.(new Error(event.message));
      if (filesId === view.id) { filesId = undefined; sidebarMode('sessions'); }
    }
    if(event.state==='error' && view.state==='connected' && resumeShell.delete(view.id) &&
        view.profile.kind==='ssh' && view.profile.auth==='key'){
      setTimeout(()=>void run(async()=>{
        if(!views.has(view.id)||connectionOpen(view))return;
        const id=await connect(view.profile,{});
        if(views.get(id)?.state==='connected')await api.write(id,new TextEncoder().encode('tmux new-session -A -s dalbear\r'));
      }),2000);
    }
    view.state = event.state; view.message.textContent = tr(event.message); view.message.hidden = event.state === 'connected'; view.message.classList.toggle('error', event.state === 'error'); view.connectButton.textContent = connectionOpen(view) ? tr('연결 종료') : tr('다시 연결'); view.logButton.disabled = !view.log && event.state !== 'connected';
    if (view.profile.kind === 'serial' && event.port) {
      const detail = view.pane.querySelector<HTMLElement>('.details')!;
      detail.textContent = description({ ...view.profile, path: event.port }); detail.title = detail.textContent;
    }
    lastStatus = { label: view.label, message: event.message };
    renderStatus(); renderWorkspace();
  } else if (event.type === 'log') {
    view.log = event.active; view.logButton.textContent = tr(event.active ? '● 로그 종료' : '○ 로그'); view.logButton.classList.toggle('recording', event.active); view.logButton.title = tr(event.message); view.message.textContent = tr(event.message); view.message.hidden = event.active || event.message === '로그 저장 종료';
    if (!event.active && event.message.includes('실패')) toast(event.message);
  } else {
    let row = document.getElementById(`transfer-${event.transferId}`);
    if (!row) { row = document.createElement('div'); row.id = `transfer-${event.transferId}`; row.className = 'transfer'; element('transfers').prepend(row); }
    row.replaceChildren(); const text = document.createElement('span'); text.textContent = `${tr(event.message)} · ${event.bytes.toLocaleString()} / ${event.total.toLocaleString()} bytes`; row.append(text);
    if (event.state === 'running') { row.append(button(tr('취소'), () => api.cancelTransfer(event.transferId))); const progress = document.createElement('progress'); progress.max = event.total || 1; progress.value = event.bytes; row.append(progress); }
    else { if (event.state === 'completed' && filesId === event.id && listedPath && listedPath === value('remote-path')) void run(() => loadFiles(value('remote-path'))); if (event.state === 'error') toast(event.message); }
    while (element('transfers').childElementCount > 30) element('transfers').lastElementChild?.remove();
  }
}
api.onEvent(onEvent);
api.onTheme(applyTheme);
element('clipboard-close').addEventListener('click', () => element<HTMLDialogElement>('clipboard-dialog').close());
element<HTMLDialogElement>('clipboard-dialog').addEventListener('close', () => { clipboardTarget = undefined; element<HTMLTextAreaElement>('clipboard-text').value = ''; });
element('clipboard-copy').addEventListener('click', () => { void run(async () => {
  const text = value('clipboard-text');
  if (!text) return;
  await api.clipboardWrite(text);
  toast(tr('Windows 클립보드에 복사했습니다.'));
}); });
element('clipboard-form').addEventListener('submit', event => {
  event.preventDefault();
  const target = clipboardTarget;
  if (target) void run(async () => {
    if (await pasteTerminal(target, value('clipboard-text'))) {
      element<HTMLDialogElement>('clipboard-dialog').close();
      target.term.focus();
    }
  });
});
element('ai-watch').addEventListener('click', () => { void run(toggleLiveOutput); });
element('customize-home').addEventListener('click', showHomeAppearance);
for (const id of ['home-appearance-close', 'home-appearance-cancel']) element(id).addEventListener('click', () => { if (!homeSaving) element<HTMLDialogElement>('home-appearance-dialog').close(); });
element('home-appearance-dialog').addEventListener('cancel', event => { if (homeSaving) event.preventDefault(); });
element('home-appearance-dialog').addEventListener('close', () => { homeLogoRequest++; input('home-logo-file').value = ''; homeBusy(false); });
input('home-background').addEventListener('input', () => { homeDraft.background = value('home-background'); renderHomePreview(); });
element('home-background-default').addEventListener('click', () => { homeDraft.background = null; renderHomePreview(); });
element('home-logo-default').addEventListener('click', () => { homeDraft.logoDataUrl = null; element('home-appearance-error').textContent = ''; renderHomePreview(); });
element('home-logo-choose').addEventListener('click', () => input('home-logo-file').click());
input('home-logo-file').addEventListener('change', () => {
  const file = input('home-logo-file').files?.[0]; if (!file) return;
  const request = ++homeLogoRequest; homeBusy(true); element('home-appearance-error').textContent = '';
  void (async () => {
    try { const logo = await readHomeLogo(file); if (request === homeLogoRequest) { homeDraft.logoDataUrl = logo; renderHomePreview(); } }
    catch (error) { if (request === homeLogoRequest) element('home-appearance-error').textContent = tr((error as Error).message); }
    finally { if (request === homeLogoRequest) { input('home-logo-file').value = ''; homeBusy(false); } }
  })();
});
element('home-appearance-form').addEventListener('submit', event => {
  event.preventDefault(); if (homeSaving) return; homeSaving = true; homeBusy(true); element('home-appearance-error').textContent = '';
  void (async () => {
    try { applyHomeAppearance(await api.setHomeAppearance(homeDraft)); element<HTMLDialogElement>('home-appearance-dialog').close(); }
    catch (error) { element('home-appearance-error').textContent = tr((error as Error).message); }
    finally { homeSaving = false; homeBusy(false); }
  })();
});
element('theme-select').addEventListener('change', () => { void run(() => changeTheme(value('theme-select') as Theme)); });
element('open-display-settings').addEventListener('click', () => openTerminalSettings());
for (const id of ['terminal-settings-close', 'terminal-settings-cancel']) element(id).addEventListener('click', () => closeTerminalSettings(true));
element<HTMLDialogElement>('terminal-settings-dialog').addEventListener('cancel', event => { event.preventDefault(); closeTerminalSettings(true); });
element<HTMLDialogElement>('terminal-settings-dialog').addEventListener('close', () => { element('terminal-settings-error').textContent = ''; });
for (const id of ['display-font', 'display-size', 'display-line-height', 'display-scrollback']) input(id).addEventListener('input', previewDisplay);
for (const id of ['display-cursor', 'display-cursor-blink']) element(id).addEventListener('change', previewDisplay);
element('terminal-settings-form').addEventListener('submit', event => { event.preventDefault(); void run(saveTerminalSettings); });
element('highlight-apply').addEventListener('click', () => applyHighlightEditor());
element('highlight-new').addEventListener('click', () => resetHighlightEditor());
input('highlight-pattern').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); applyHighlightEditor(); } });
for (const id of ['new-serial', 'empty-serial']) element(id).addEventListener('click', () => showDialog('serial'));
for (const id of ['new-ssh', 'empty-ssh']) element(id).addEventListener('click', () => showDialog('ssh'));
element('new-local').addEventListener('click', () => { void run(local); });
element('new-local-profile').addEventListener('click', () => showDialog('local'));
element('empty-local').addEventListener('click', () => { void run(local); });
element('empty-palette').addEventListener('click', () => openCommandPalette());
const newSessionDialog = element<HTMLDialogElement>('new-session-dialog');
element('tab-add').addEventListener('click', () => newSessionDialog.showModal());
for (const kind of ['serial', 'ssh'] as const) {
  element(`new-session-${kind}`).addEventListener('click', () => {
    newSessionDialog.close();
    showDialog(kind);
  });
}
element('new-session-local').addEventListener('click', () => {
  newSessionDialog.close();
  void run(local);
});
function showTools(visible: boolean): void {
  document.body.classList.toggle('minimal', !visible);
  syncNativeMenu();
  element('tools-toggle').setAttribute('aria-expanded', String(visible));
  element('tools-toggle').title = visible ? tr('도구 접기') : tr('메뉴와 터미널 도구 표시');
}
showTools(localStorage.getItem('terminal-tools') === 'open');
element('tools-toggle').addEventListener('click', () => {
  const open = document.body.classList.contains('minimal');
  showTools(open);
  localStorage.setItem('terminal-tools', open ? 'open' : 'closed');
  if (!homeSelected && activeId) views.get(activeId)?.term.focus();
});
element('side-toggle').addEventListener('click', () => sidebarExpanded(document.body.classList.contains('sidebar-collapsed')));
element('show-sessions').addEventListener('click', toggleSessions);
element('rail-sessions').addEventListener('click', toggleSessions);
element('rail-files').addEventListener('click', () => { void run(() => showFiles()); });
element('rail-ports').addEventListener('click', () => { sidebarMode('sessions'); element('ports').scrollIntoView(); });
element('toolbar-files').addEventListener('click', () => { void run(() => showFiles()); });
element('toolbar-log').addEventListener('click', () => { const view = activeId ? views.get(activeId) : undefined; if (view) view.logButton.click(); });
element('home-tab').addEventListener('click', () => { homeSelected = true; renderWorkspace(); });
element('refresh-ports').addEventListener('click', () => { void run(refreshPorts); });
input('profile-filter').addEventListener('input', renderProfiles);
element('dialog-close').addEventListener('click', () => element<HTMLDialogElement>('connection-dialog').close());
element<HTMLDialogElement>('connection-dialog').addEventListener('close', event => {
  if ((event.currentTarget as HTMLDialogElement).open) return;
  input('ssh-password').value = ''; input('ssh-passphrase').value = '';
  const finish = workspaceConnection; workspaceConnection = undefined; finish?.();
});
element('workspaces-open').addEventListener('click', () => { void run(openWorkspaces); });
element('workspaces-close').addEventListener('click', () => element<HTMLDialogElement>('workspaces-dialog').close());
element('workspaces-list').addEventListener('change', renderWorkspaces);
element('workspaces-form').addEventListener('submit', event => { event.preventDefault(); void run(saveWorkspace); });
element('workspace-open-saved').addEventListener('click', () => {
  const workspace = workspaces.find(item => item.id === value('workspaces-list'));
  if (workspace) void run(() => restoreWorkspace(workspace));
});
element('workspace-delete').addEventListener('click', () => { void run(async () => {
  const workspace = workspaces.find(item => item.id === value('workspaces-list'));
  if (workspace && confirm(formatUi('“{0}” 작업 공간을 삭제할까요?', workspace.name))) {
    workspaces = await api.deleteWorkspace(workspace.id); workspaceTabs.delete(workspace.id); renderWorkspaces();
  }
}); });
element('ssh-auth').addEventListener('change', authFields);
element('choose-key').addEventListener('click', () => { void run(async () => { const key = await api.chooseKey(); if (key) set('ssh-key', key); }); });
element('connection-form').addEventListener('submit', event => { event.preventDefault(); void submit(true); });
element('save-only').addEventListener('click', () => { void submit(false); });
const splitButton = element<HTMLButtonElement>('split');
const splitMenu = element('split-menu');
splitMenu.addEventListener('toggle', () => splitButton.setAttribute('aria-expanded', String(splitMenu.matches(':popover-open'))));
splitButton.addEventListener('click', () => {
  for (const option of splitMenu.querySelectorAll<HTMLButtonElement>('button')) {
    const count = Number(option.dataset.panes);
    option.disabled = count > views.size;
    option.setAttribute('aria-pressed', String(count === (splitPaneIds.length || 1)));
  }
  splitMenu.showPopover();
  const rect = (splitButton.offsetWidth ? splitButton : element('tools-toggle')).getBoundingClientRect();
  splitMenu.style.left = Math.max(0, Math.min(rect.left, innerWidth - splitMenu.offsetWidth)) + 'px';
  splitMenu.style.top = rect.bottom + 'px';
  splitMenu.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
});
for (const option of splitMenu.querySelectorAll<HTMLButtonElement>('button')) {
  option.addEventListener('click', () => { splitMenu.hidePopover(); split(Number(option.dataset.panes)); });
}
element('files-close').addEventListener('click', () => { sidebarMode('sessions'); sidebarExpanded(false); filesId = undefined; });
element('files-form').addEventListener('submit', event => { event.preventDefault(); void run(() => loadFiles(value('remote-path'))); });
element('files-refresh').addEventListener('click', () => { void run(() => loadFiles(value('remote-path'))); });
element('files-up').addEventListener('click', () => { void run(() => loadFiles(`${value('remote-path')}/..`)); });
input('remote-path').addEventListener('input', () => { element<HTMLButtonElement>('files-upload').disabled = listedPath !== value('remote-path'); });
element('files-upload').addEventListener('click', () => { if (filesId) void run(() => uploadFile(filesId!)); });
api.onMenu(action => {
  const current = !homeSelected && activeId ? views.get(activeId) : undefined;
  const controls = { zen: 'zen', 'pop-terminal': 'pop-terminal', serial: 'new-serial', ssh: 'new-ssh', local: 'new-local', 'local-profile': 'new-local-profile', home: 'home-tab', sessions: 'show-sessions', workspaces: 'workspaces-open', split: 'split', files: 'toolbar-files', log: 'toolbar-log', refresh: 'refresh-ports' };
  if (action === 'palette') openCommandPalette();
  else if (action === 'display') openTerminalSettings();
  else if (action === 'clipboard') void run(openClipboard);
  else if (action === 'copy' || action === 'paste') {
    const target = clipboardView();
    if (target) void run(() => action === 'copy' ? copyTerminal(target) : pasteTerminal(target));
  }
  else if (action in controls) element(controls[action as keyof typeof controls]).click();
  else if (action === 'disconnect' && current) void run(() => api.disconnect(current.id));
  else if (action === 'clear' && current) clearTerminal(current);
  else if (action === 'search' && current) { showTools(true); current.searchInput.focus(); }
  else if (action === 'theme-light' || action === 'theme-dark') void run(() => changeTheme(action === 'theme-dark' ? 'dark' : 'light'));
});
window.addEventListener('keydown', event => {
  if (event.ctrlKey && event.shiftKey && event.code === 'KeyP') { event.preventDefault(); openCommandPalette(); return; }
  const dialog = element<HTMLDialogElement>('command-palette-dialog');
  if (!dialog.open || event.isComposing) return;
  const inFilter = event.target === input('command-palette-filter');
  const row = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('.command-palette-row') : null;
  if (!inFilter && !row) return;
  const rows = [...dialog.querySelectorAll<HTMLButtonElement>('.command-palette-row')];
  if (!rows.length) return;
  const index = row ? rows.indexOf(row) : commandPaletteSelection;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const next = rows[(index + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length];
    next.click();
    next.scrollIntoView({ block: 'nearest' });
    if (row) next.focus();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    const id = rows[index]?.dataset.commandId;
    if (id) void run(() => executeCommand(id));
  }
});
for (const id of ['command-palette-close', 'command-palette-cancel']) element(id).addEventListener('click', () => element<HTMLDialogElement>('command-palette-dialog').close());
element('command-palette-manage').addEventListener('click', () => { element<HTMLDialogElement>('command-palette-dialog').close(); openCommandLibrary(); });
input('command-palette-filter').addEventListener('input', () => { commandPaletteSelection = 0; renderCommandPaletteList(); });
for (const id of ['command-library-close', 'command-library-cancel']) element(id).addEventListener('click', () => element<HTMLDialogElement>('command-library-dialog').close());
element('command-library-form').addEventListener('submit', event => { event.preventDefault(); void submitCommand(); });
element('command-library-delete').addEventListener('click', () => { void deleteCurrentCommand(); });
element('command-library-new').addEventListener('click', () => openCommandLibrary());
// 작은 도구 아이콘은 자체 SVG로 만들고 MobaXterm 자산을 포함하지 않는다.
const icons: Record<string, { color: string; body: string }> = {
  serial: { color: '#cf964c', body: '<rect x="6" y="7" width="20" height="15" rx="3"/><path d="M10 7V3m6 4V3m6 4V3M10 22v5m6-5v5m6-5v5"/><path d="M10 12h12M10 17h12" stroke="#fff"/>' },
  ssh: { color: '#65a261', body: '<rect x="4" y="3" width="24" height="10" rx="3"/><rect x="4" y="18" width="24" height="10" rx="3"/><path d="M8 8h3m-3 15h3m6-15h7m-7 15h7" stroke="#fff" stroke-width="2"/>' },
  terminal: { color: '#5b91bd', body: '<rect x="2" y="4" width="28" height="20" rx="2"/><path d="M7 11l5 4-5 4m10 0h6" stroke="#fff"/><path d="M10 28h12m-6-4v4"/>' },
  sessions: { color: '#d7ac39', body: '<path d="M16 2l4 9 10 1-8 7 2 10-8-5-8 5 2-10-8-7 10-1z"/>' },
  split: { color: '#4d9fbb', body: '<rect x="2" y="5" width="28" height="20" rx="1"/><path d="M16 5v20M2 11h28" stroke="#fff"/>' },
  files: { color: '#bd9455', body: '<path d="M2 8V5h11l3 4h14v18H2z"/><path d="M3 12h26M16 15v8m-4-4l4 4 4-4" stroke="#fff"/>' },
  log: { color: '#9a7ca9', body: '<path d="M6 2h14l6 6v21H6z"/><path d="M20 2v7h6M10 14h12m-12 5h12m-12 5h8" stroke="#fff"/>' },
  refresh: { color: '#5c9eaf', body: '<path d="M26 11a11 11 0 10 0 12" fill="none" stroke-width="4"/><path d="M22 3l7 10-12-1z"/>' }
};
for (const tool of document.querySelectorAll<HTMLElement>('[data-icon]')) {
  const icon = icons[tool.dataset.icon!]; const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 32 32'); svg.setAttribute('fill', icon.color); svg.setAttribute('stroke', icon.color); svg.setAttribute('stroke-width', '1.6'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true'); svg.innerHTML = icon.body; tool.prepend(svg);
}
void run(async () => {
  const [currentTheme, appearance, currentDisplay, currentHighlights] = await Promise.all([api.theme(), api.homeAppearance(), api.display(), api.highlights()]);
  applyTheme(currentTheme); applyHomeAppearance(appearance); display = currentDisplay; highlights = currentHighlights;
  profiles = await api.profiles(); renderProfiles(); await refreshPorts(); renderWorkspace(); void loadCommands();
  const backup = localStorage.getItem(resumeKey + '.previous');
  const saved = localStorage.getItem(resumeKey) || backup;
  if (saved && input('auto-resume').checked && !views.size) {
    try {
      const resume = await decodeResume(saved, api).catch(async error => {
        if (!backup || saved === backup || !confirm(tr('마지막 복구 정보를 읽지 못했습니다. 직전 작업 배치를 복원할까요?'))) throw error;
        return decodeResume(backup, api);
      });
      if (!views.size && input('auto-resume').checked) await restoreWorkspace(resume);
    }
    catch { toast(tr('저장된 작업 공간을 복원하지 못했습니다. 설정과 사용자 계정을 확인하세요.')); return; }
  }
  readyForSnapshot = true;
  snapshot();
});
