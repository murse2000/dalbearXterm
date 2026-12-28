import type { SearchAddon } from '@xterm/addon-search';
import type { Terminal } from '@xterm/xterm';

interface SearchView {
  term: Terminal; search: SearchAddon; searchInput: HTMLInputElement; searchCount: HTMLElement;
  searchOptions: { caseSensitive: boolean; regex: boolean };
}
interface History { history: string[]; historyIndex: number; historyDraft: string }

// 터미널 검색: 테마에 맞는 강조색을 쓰고, 결과 개수를 함께 보여 준다.
function searchDecorations(): { matchBackground: string; matchBorder: string; matchOverviewRuler: string; activeMatchBackground: string; activeMatchBorder: string; activeMatchColorOverviewRuler: string } {
  return document.documentElement.dataset.theme === 'dark'
    ? { matchBackground: '#5a4a1a', matchBorder: '#8a6a10', matchOverviewRuler: '#c9a227', activeMatchBackground: '#8a5a00', activeMatchBorder: '#d99a00', activeMatchColorOverviewRuler: '#ffb300' }
    : { matchBackground: '#ffe082', matchBorder: '#f0c040', matchOverviewRuler: '#e0a800', activeMatchBackground: '#ffb300', activeMatchBorder: '#d18b00', activeMatchColorOverviewRuler: '#ef6c00' };
}
function clearSearch(view: SearchView): void {
  view.search.clearDecorations();
  view.searchCount.textContent = '';
}
export function findNext(view: SearchView, incremental = false): void {
  const term = view.searchInput.value;
  if (!term) { clearSearch(view); return; }
  view.search.findNext(term, { ...view.searchOptions, incremental, decorations: searchDecorations() });
}
function findPrevious(view: SearchView): void {
  const term = view.searchInput.value;
  if (!term) { clearSearch(view); return; }
  view.search.findPrevious(term, { ...view.searchOptions, decorations: searchDecorations() });
}
function toggleSearchOption(view: SearchView, name: 'caseSensitive' | 'regex', control: HTMLButtonElement): void {
  view.searchOptions[name] = !view.searchOptions[name];
  control.setAttribute('aria-pressed', String(view.searchOptions[name]));
  findNext(view);
}
export function refreshSearchColors(view: SearchView): void {
  if (view.searchInput.value) findNext(view);
}
export function buildSearchBar(view: SearchView, button: (text: string, action: () => unknown, title: string) => HTMLButtonElement): HTMLElement {
  const bar = document.createElement('div'); bar.className = 'search-bar';
  const searchBox = view.searchInput;
  searchBox.className = 'search-box'; searchBox.placeholder = '출력 검색'; searchBox.ariaLabel = '터미널 출력 검색'; searchBox.autocomplete = 'off';
  const caseButton = button('Aa', () => toggleSearchOption(view, 'caseSensitive', caseButton), '대소문자 구분');
  caseButton.setAttribute('aria-pressed', 'false'); caseButton.classList.add('search-toggle');
  const regexButton = button('.*', () => toggleSearchOption(view, 'regex', regexButton), '정규식 사용');
  regexButton.setAttribute('aria-pressed', 'false'); regexButton.classList.add('search-toggle');
  const previousButton = button('↑', () => findPrevious(view), '이전 결과 (Shift+Enter)');
  const nextButton = button('↓', () => findNext(view), '다음 결과 (Enter)');
  const count = view.searchCount; count.className = 'search-count'; count.ariaLive = 'polite';
  view.search.onDidChangeResults(({ resultIndex, resultCount }) => {
    count.textContent = resultCount > 0 ? `${resultIndex + 1}/${resultCount}` : (searchBox.value ? '없음' : '');
    count.classList.toggle('no-result', resultCount === 0 && !!searchBox.value);
  });
  searchBox.addEventListener('input', () => findNext(view, true));
  searchBox.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); if (event.shiftKey) findPrevious(view); else findNext(view); }
    else if (event.key === 'Escape') { event.preventDefault(); clearSearch(view); view.term.focus(); }
  });
  bar.append(searchBox, caseButton, regexButton, previousButton, nextButton, count);
  return bar;
}
// 송신 기록: 세션 안에서만 유지하고, 재연결 후 자동 재전송하지 않는다.
export function recordHistory(view: History, value: string): void {
  if (!value) return;
  view.historyIndex = -1; view.historyDraft = '';
  if (view.history.at(-1) === value) return;
  view.history.push(value);
  if (view.history.length > 100) view.history.shift();
}
export function browseHistory(view: History, command: HTMLInputElement, direction: -1 | 1): boolean {
  if (!view.history.length) return false;
  if (direction === -1) {
    if (view.historyIndex === -1) { view.historyDraft = command.value; view.historyIndex = view.history.length - 1; }
    else if (view.historyIndex > 0) view.historyIndex--;
    command.value = view.history[view.historyIndex];
    return true;
  }
  if (view.historyIndex === -1) return false;
  if (view.historyIndex < view.history.length - 1) { view.historyIndex++; command.value = view.history[view.historyIndex]; }
  else { view.historyIndex = -1; command.value = view.historyDraft; }
  return true;
}
