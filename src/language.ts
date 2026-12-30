import { setLanguage, tr, type Language } from './i18n';

const storageKey = 'ui.language';
const updates = new WeakMap<HTMLElement, (() => void)[]>();

// Capture only the original UI template, before session data or terminal output is added.
export function bindMarkup(root: HTMLElement) {
  const bindings: (() => void)[] = [];
  const version = document.documentElement.dataset.version;
  function bind(get: () => string, put: (text: string) => void) {
    let previous = get();
    if (!/[가-힣]/.test(previous)) return;
    const source = version ? previous.replace(version, '__APP_VERSION__') : previous;
    bindings.push(() => {
      if (get() !== previous) return;
      previous = tr(source).replace('__APP_VERSION__', version ?? '');
      put(previous);
    });
  }
  for (const el of [root, ...root.querySelectorAll<HTMLElement>('*')]) {
    if (el.closest('script,svg,.details,.terminal-wrap,[translate=no] option')) continue;
    if (el instanceof HTMLOptionElement && !el.hasAttribute('value')) el.setAttribute('value', el.value);
    for (const attr of ['aria-label','title','alt','placeholder']) {
      if (el.hasAttribute(attr)) bind(() => el.getAttribute(attr) ?? '', text => el.setAttribute(attr, text));
    }
    if (el.matches('textarea,pre')) continue;
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) bind(() => node.nodeValue ?? '', text => { node.nodeValue = text; });
    }
  }
  updates.set(root, bindings);
  refreshMarkup(root);
}

export function refreshMarkup(root: HTMLElement) {
  for (const update of updates.get(root) ?? []) update();
}

export function initLanguage(send: (value: Language) => void) {
  const select = document.querySelector<HTMLSelectElement>('#language-select')!;
  function apply(value: unknown) {
    const language = setLanguage(value);
    document.documentElement.lang = select.value = language;
    send(language);
  }
  apply(localStorage.getItem(storageKey));
  bindMarkup(document.body);
  select.onchange = () => {
    apply(select.value);
    localStorage.setItem(storageKey, select.value);
    refreshMarkup(document.body);
    window.dispatchEvent(new Event('languagechange-ui'));
  };
}
