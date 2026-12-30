import { tr } from './i18n';
export function mountLayout() {
  const el = (id: string) => document.getElementById(id)!;
  const header = document.querySelector<HTMLElement>('.app-header')!;
  const panel = el('ai-panel');
  const grip = el('ai-grip');
  const width = el('layout-width') as HTMLInputElement;
  const icons = el('layout-icons') as HTMLInputElement;
  const tools = [...header.querySelectorAll<HTMLElement>('.tool-button, .theme-control')];
  const modes = [...el('layout-modes').querySelectorAll('button')];
  const presets = [[], ['toolbar-files'], ['new-serial','refresh-ports'], ['toolbar-files','toolbar-log','refresh-ports','theme-select','open-display-settings']];
  const key = 'developer-layout';
  const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
  const boxes = tools.map(tool => {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = tool.id || 'theme-select';
    const text = document.createTextNode('');
    const useCaption = tool.dataset.icon && !tool.title;
    function refreshLabel() {
      text.data = tool.id ? tool.textContent!.trim() : tr('테마');
      if (tool.dataset.icon) tool.setAttribute('aria-label', text.data);
      if (useCaption) tool.title = text.data;
    }
    refreshLabel();
    window.addEventListener('languagechange-ui', refreshLabel);
    label.append(box, text);
    el('layout-tools').append(label);
    box.checked = !saved.hidden?.includes(box.value);
    box.onchange = () => apply();
    return box;
  });
  width.value = String(saved.width ?? 300);
  icons.checked = !!saved.icons;
  function apply(persist = true) {
    const hidden = boxes.filter(b => !b.checked).map(b => b.value);
    tools.forEach((t,i) => t.hidden = !boxes[i].checked);
    header.classList.toggle('icons-only', icons.checked);
    header.querySelectorAll<HTMLElement>('.toolbar-divider').forEach(divider => {
      let next = divider.nextElementSibling;
      while (next instanceof HTMLElement && next.hidden) next = next.nextElementSibling;
      divider.hidden = !next?.matches('[data-icon]');
    });
    modes.forEach((button,i) => button.setAttribute('aria-pressed', String(hidden.length === presets[i].length &&
      hidden.every(id => presets[i].includes(id)) && icons.checked === (i === 3))));
    panel.style.setProperty('--ai-width', width.value + 'px');
    el('layout-size').textContent = width.value + ' px';
    grip.setAttribute('aria-valuenow', width.value);
    if (persist) localStorage.setItem(key, JSON.stringify({ hidden, icons: icons.checked, width: width.valueAsNumber }));
  }
  modes.forEach((button,i) => button.onclick = () => {
    boxes.forEach(box => box.checked = !presets[i].includes(box.value));
    icons.checked = i === 3;
    apply();
  });
  icons.onchange = () => apply();
  width.oninput = () => apply();
  el('layout-reset').onclick = () => { width.value = '300'; modes[0].click(); };
  grip.setAttribute('aria-valuemin', width.min);
  grip.setAttribute('aria-valuemax', width.max);
  grip.onpointerdown = e => { if (e.button === 0) grip.setPointerCapture(e.pointerId); };
  grip.onpointermove = e => {
    if (!grip.hasPointerCapture(e.pointerId)) return;
    width.value = String(panel.getBoundingClientRect().right - e.clientX);
    apply(false);
  };
  grip.onlostpointercapture = () => apply();
  grip.ondblclick = () => { width.value = '300'; apply(); };
  grip.onkeydown = e => {
    if (!['ArrowLeft','ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    width.valueAsNumber += e.key === 'ArrowLeft' ? 12 : -12;
    apply();
  };
  apply(false);
  const pages = [...el('ai-pages').querySelectorAll('button')];
  el('monitor-summary').tabIndex = -1;
  for (const button of pages) button.onclick = () => {
    const page = button.dataset.page!;
    panel.dataset.page = page;
    pages.forEach(b => b.setAttribute('aria-pressed', String(button === b)));
    (el('ai-monitor') as HTMLDetailsElement).open = page === 'monitor';
    (el('ai-studio') as HTMLDetailsElement).open = page === 'tools' || page === 'flow';
    el('ai-feedback').textContent = '';
    panel.scrollTop = 0;
  };
}
