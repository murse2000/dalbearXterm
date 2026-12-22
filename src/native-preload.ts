import type { Api, AppEvent, MenuAction, SavedCommand, Theme } from './model';
import type { AiRequest, AiStatus, AiStartup } from './ai-panel';

const bridge = (window as unknown as { chrome: { webview: { postMessage(message: unknown): void; addEventListener(name: string, listener: (event: MessageEvent) => void): void } } }).chrome.webview;
let sequence = 0;
const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
const events = new Set<(event: AppEvent) => void>();
const menus = new Set<(action: MenuAction) => void>();
const themes = new Set<(theme: Theme) => void>();
const aiRequests = new Set<(request: AiRequest | { id: string }) => void>();
function invoke<T>(action: string, body?: unknown, host = false): Promise<T> {
  return new Promise((resolve, reject) => {
    const requestId = ++sequence;
    const request = { kind: 'invoke', requestId, action, body };
    const message = host ? JSON.stringify(request) : request;
    if (typeof message === 'string' && JSON.stringify(message).length > 1024 * 1024) {
      reject(new Error('클립보드 텍스트가 너무 깁니다. 범위를 줄여 다시 복사하세요.'));
      return;
    }
    pending.set(requestId, { resolve: resolve as (value: unknown) => void, reject });
    bridge.postMessage(message);
  });
}
bridge.addEventListener('message', ({ data }) => {
  if (data.kind === 'reply') {
    const request = pending.get(data.requestId); if (!request) return; pending.delete(data.requestId);
    if (data.ok) request.resolve(data.value); else request.reject(new Error(data.error));
  } else if (data.kind === 'event') {
    const event = data.event;
    if (event.type === 'data') { const raw = atob(event.base64); event.bytes = Uint8Array.from(raw, char => char.charCodeAt(0)); delete event.base64; }
    for (const listener of events) listener(event);
  } else if (data.kind === 'update-state') window.dispatchEvent(new CustomEvent('update-state', { detail: data.status }));
  else if (data.kind === 'menu') for (const listener of menus) listener(data.action);
  else if (data.kind === 'theme') for (const listener of themes) listener(data.theme);
  else if (data.kind === 'mcp-request' || data.kind === 'mcp-request-end') for (const listener of aiRequests) listener(data);
});
const api: Api = {
  clipboardRead: () => invoke('clipboard-read', undefined, true),
  clipboardWrite: text => invoke('clipboard-write', text, true),
  ai: Object.freeze({
    clients: () => invoke<import('./monitor').Clients>('mcp-clients'),
    profile: () => invoke<Awaited<ReturnType<import('./ai-panel').AiApi['profile']>>>('tool-profile'),
    saveProfilePolicy: (name: string, enabled: string[]) => invoke('tool-profile-set', { name, enabled }),
    workflowStep: (body: object) => invoke<Awaited<ReturnType<import('./ai-panel').AiApi['workflowStep']>>>('workflow-step', body),
    snapshot: (filter?: object) => invoke<import('./monitor').Snapshot>('process-snapshot', filter),
    sshExec: (id: string, command: string, timeoutMs: number) => invoke<{ output: string; exitCode: number; truncated: boolean }>('ssh-exec', { id, command, timeoutMs }),
    fileOperation: (id: string, operation: string, args: object) => invoke<unknown>('file-operation', { ...args, id, operation }),
    status: () => invoke<AiStatus>('mcp-status'),
    startup: () => invoke<AiStartup>('ai-startup'),
    saveStartup: (settings: AiStartup) => invoke<AiStartup>('ai-startup-set', settings),
    enable: (enabled: boolean, startup?: AiStartup) => invoke<AiStatus>(enabled ? 'mcp-enable' : 'mcp-disable', startup),
    approveActions: (enabled: boolean) => invoke<AiStatus>('mcp-approve-actions', { enabled }),
    approveSends: (enabled: boolean) => invoke<AiStatus>('mcp-approve-sends', { enabled }),
    share: (output: { title: string; text: string } | null) => invoke<AiStatus>(output ? 'mcp-share' : 'mcp-clear', output),
    watch: (id: string, enabled: boolean) => invoke<AiStatus>('mcp-watch', { id, enabled }),
    watchAll: (enabled: boolean) => invoke<AiStatus>('mcp-watch-all', { enabled }),
    renameTab: (id: string, title: string) => invoke<AiStatus>('mcp-tab-rename', { id, title }),
    forgetTab: (id: string) => invoke<AiStatus>('mcp-tab-close', { id }),
    claim: (id: string, immediate: boolean) => invoke<boolean>('mcp-claim', { id, immediate }),
    resolve: (id: string, accepted: boolean, message: string, output?: string, exitCode?: number, truncated?: boolean) => invoke<AiStatus>('mcp-resolve', { id, accepted, message, output, exitCode, truncated }),
    onRequest: (listener: (request: AiRequest | { id: string }) => void) => { aiRequests.add(listener); }
  }),
  homeAppearance: () => invoke('home-appearance'), setHomeAppearance: appearance => invoke('home-appearance-set', appearance),
  theme: () => invoke('theme'), setTheme: theme => invoke('theme-set', theme),
  onTheme: listener => { themes.add(listener); return () => { themes.delete(listener); }; },
  profiles: () => invoke('profiles'), saveProfile: profile => invoke('profile-save', profile), deleteProfile: id => invoke('profile-delete', { id }), ports: () => invoke('ports'),
  workspaces: () => invoke('workspaces'), saveWorkspace: workspace => invoke('workspace-save', workspace), deleteWorkspace: id => invoke('workspace-delete', { id }),
  connect: (id, profile, credentials, cols, rows, showIpv4) => invoke('connect', { id, profile, credentials, cols, rows, showIpv4 }), disconnect: id => invoke('disconnect', { id }),
  write: (id, bytes) => invoke('write', { id, bytes: Array.from(bytes) }), resize: (id, cols, rows) => invoke('resize', { id, cols, rows }),
  ack: (id, count) => bridge.postMessage({ kind: 'invoke', action: 'ack', body: { id, count } }), serialSignals: (id, dtr, rts, brk) => invoke('signals', { id, dtr, rts, brk }),
  logStart: id => invoke('log-start', { id }), logStop: id => invoke('log-stop', { id }),
  listFiles: (id, path) => invoke('files', { id, path }), upload: (id, path) => invoke('upload', { id, path }), download: (id, path) => invoke('download', { id, path }),
  cancelTransfer: transferId => invoke('transfer-cancel', { transferId }), chooseKey: () => invoke('choose-key'),
  commands: () => invoke<SavedCommand[]>('commands'), saveCommand: command => invoke<SavedCommand[]>('command-save', command), deleteCommand: id => invoke<SavedCommand[]>('command-delete', { id }), runCommand: (commandId, targetId) => invoke('command-run', { id: targetId, commandId }),
  display: () => invoke('display'), setDisplay: display => invoke('display-set', display), highlights: () => invoke('highlights'), saveHighlight: highlight => invoke('highlight-save', highlight), deleteHighlight: id => invoke('highlight-delete', { id }),
  onEvent: listener => { events.add(listener); return () => { events.delete(listener); }; }, onMenu: listener => { menus.add(listener); return () => { menus.delete(listener); }; }
};
Object.defineProperty(window, 'terminal', { value: Object.freeze(api), writable: false });
