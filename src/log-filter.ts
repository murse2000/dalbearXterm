import { tr } from './i18n';
import type { IBuffer, Terminal } from '@xterm/xterm';

const errors = /\b(?:error|fatal|panic|assert(?:ion)?|exception|traceback|failed)\b|guru meditation/i;
const warnings = /\bwarn(?:ing)?\b/i;
const boots = /\b(?:boot(?:ing|loader)?|reboot(?:ing)?|restarting|reset|brownout)\b|\brst:|u-boot/i;

type LogRow = { row: number; end: number; text: string; kind: string };

function startRow(buffer: IBuffer, end: number, first: number): number {
  let row = end;
  while (row > first && buffer.getLine(row)?.isWrapped) row--;
  return row;
}

function readLine(buffer: IBuffer, row: number, end: number): string {
  let text = '';
  // xterm keeps typed spaces but drops empty cells before a wrapped wide character.
  for (let i = row; i <= end; i++) text += buffer.getLine(i)?.translateToString(true) ?? '';
  return text;
}

export function filterLog(buffer: IBuffer, scope: string, query: string) {
  const search = query.trim().toLowerCase();
  const rows: LogRow[] = [];
  let matches = 0;
  const first = Math.max(0, buffer.length - 2000);
  for (let end = buffer.length - 1; buffer.type === 'normal' && end >= first;) {
    const row = startRow(buffer, end, first);
    const last = end;
    end = row - 1;
    const text = readLine(buffer, row, last);
    if (!text.trim() || (search && !text.toLowerCase().includes(search))) continue;
    const kind = errors.test(text) ? 'error' : warnings.test(text) ? 'warning' : boots.test(text) ? 'boot' : '';
    if (scope !== 'all' && !(scope === 'events' ? kind : scope === kind)) continue;
    matches++;
    if (rows.length < 100) rows.push({ row, end: last, text, kind });
  }
  return { rows, matches };
}

export function createLogFilter(term: Terminal) {
  const panel = document.createElement('section'); panel.className = 'log-filter'; panel.hidden = true;
  panel.setAttribute('aria-label', '실시간 로그 필터');
  const header = document.createElement('div'); header.className = 'log-filter-controls';
  const scope = document.createElement('select'); scope.setAttribute('aria-label', '로그 유형');
  for (const [name, value] of [['장비 이벤트', 'events'], ['오류', 'error'], ['경고', 'warning'], ['부팅·재시작', 'boot'], ['모든 줄', 'all']]) {
    scope.add(new Option(name, value));
  }
  const query = document.createElement('input'); query.type = 'search'; query.placeholder = '결과에서 찾기'; query.setAttribute('aria-label', '로그 필터 검색');
  const count = document.createElement('span');
  const results = document.createElement('div'); results.className = 'log-filter-results';
  const toggle = document.createElement('button'); toggle.type = 'button'; toggle.textContent = '필터';
  toggle.title = '실시간 로그 필터'; toggle.setAttribute('aria-label', '실시간 로그 필터'); toggle.setAttribute('aria-pressed', 'false');
  header.append(scope, query, count); panel.append(header, results);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let shown: LogRow[] = [];
  function render(): void {
    const { rows, matches } = filterLog(term.buffer.active, scope.value, query.value);
    count.textContent = matches > rows.length ? `${rows.length}/${matches}${tr('줄')}` : `${matches}${tr('줄')}`;
    if (rows.length === shown.length && rows.every((line, index) => line.row === shown[index].row && line.end === shown[index].end && line.text === shown[index].text && line.kind === shown[index].kind)) return;
    shown = rows;
    results.replaceChildren(...rows.map(({ row, end, text, kind }) => {
      const jump = document.createElement('button'); jump.type = 'button';
      jump.dataset.kind = kind; jump.textContent = text; jump.title = text;
      jump.onclick = () => {
        const buffer = term.buffer.active;
        if (buffer.type !== 'normal' || !buffer.getLine(end) || buffer.getLine(end + 1)?.isWrapped ||
            startRow(buffer, end, Math.max(0, buffer.length - 2000)) !== row || readLine(buffer, row, end) !== text) {
          render(); return;
        }
        term.scrollToLine(row);
        term.selectLines(row, end);
        term.focus();
      };
      return jump;
    }));
  }
  function schedule(): void {
    if (panel.hidden || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!panel.hidden) render();
    }, 120);
  }
  toggle.onclick = () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-pressed', String(!panel.hidden));
    if (!panel.hidden) { render(); query.focus(); }
  };
  scope.onchange = render;
  query.oninput = render;
  term.onWriteParsed(schedule);
  term.onResize(schedule);
  term.buffer.onBufferChange(schedule);
  return { panel, toggle, schedule,
    settings: () => ({ scope: scope.value, query: query.value, open: !panel.hidden }),
    restore(state: { scope: string; query: string; open: boolean }) {
      scope.value = state.scope; query.value = state.query;
      panel.hidden = !state.open; toggle.setAttribute('aria-pressed', String(state.open)); schedule();
    },
    dispose: () => clearTimeout(timer) };
}
