import { tr } from './i18n';
const el = (id: string) => document.getElementById(id)!;
const popups = new Map<string, Window>();

export function notify(message: string) {
  const list = el('notice-items');
  const line = document.createElement('div');
  line.textContent = new Date().toLocaleTimeString('ko-KR') + ' · ' + message;
  list.prepend(line);
  if (list.childElementCount > 100) list.lastElementChild?.remove();
  if (!el('notice-center').matches(':popover-open')) el('notifications').classList.add('unread');
}

export function updatePopups(theme: string) {
  for (const win of popups.values()) if (!win.closed) win.document.documentElement.dataset.theme = theme;
}
export function popup(id: string) { return popups.get(id); }

export function detach(id: string, label: string, pane: HTMLElement, returned: () => void) {
  const existing = popup(id);
  if (existing) { existing.close(); return; }
  const win = window.open('about:blank', '_blank', 'popup,width=960,height=600');
  if (!win) throw new Error(tr('별도 창을 열 수 없습니다.'));
  popups.set(id, win);
  const doc = win.document;
  doc.title = label + ' · dalbearXterm';
  doc.documentElement.dataset.theme = document.documentElement.dataset.theme;
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')) {
    const style = doc.createElement('link');
    style.rel = 'stylesheet'; style.href = link.href; doc.head.append(style);
  }
  doc.body.className = 'detached';
  const handle=doc.createElement('button');
  handle.draggable=true;handle.textContent='↙ '+label;handle.title=tr('클릭하거나 원래 창 탭 줄로 끌어 합치기');
  handle.onclick=()=>win.close();
  handle.ondragstart=e=>e.dataTransfer?.setData('application/x-dalbear-tab',id);
  const caption=doc.createElement('header');
  caption.className='pop-caption';
  const bridge=(win as Window & {chrome?:{webview?:{postMessage(value:string):void}}}).chrome?.webview;
  if(bridge && document.documentElement.classList.contains('native-frame')){
    const lights=document.querySelector<HTMLElement>('.window-actions')!.cloneNode(true) as HTMLElement;
    for(const button of lights.querySelectorAll('button'))button.onclick=()=>bridge.postMessage(button.id);
    caption.append(lights);
    caption.onmousedown=e=>{if(e.button===0 && e.target===caption)bridge.postMessage('window-drag');};
    bridge.postMessage('caption-ready');
  }
  caption.append(handle);doc.body.append(caption,pane);
  pane.hidden = false;
  // 창을 닫아도 원래 PTY와 xterm 버퍼를 그대로 유지한다.
  const timer = setInterval(() => {
    if (!win.closed) return;
    clearInterval(timer);
    popups.delete(id);
    el('workspace').append(pane);
    returned();
  }, 250);
}

export const ratios = { x: 50, y: 50 };
export function resizePanes() {
  const grid = el('workspace');
  grid.style.setProperty('--col', ratios.x + '%');
  grid.style.setProperty('--row', ratios.y + '%');
}
export function syncNativeMenu(): void {
  const visible = !document.body.matches('.minimal, .zen');
  const host = window as unknown as { chrome?: { webview?: { postMessage(value: string): void } } };
  host.chrome?.webview?.postMessage(visible ? 'menu-show' : 'menu-hide');
}

export function mountWorkbench(changed: () => void) {
  const bar=document.querySelector<HTMLElement>('.workspace-bar')!;
  bar.addEventListener('dragover',e=>{if(e.dataTransfer?.types.includes('application/x-dalbear-tab'))e.preventDefault();});
  bar.addEventListener('drop',e=>{
    const id=e.dataTransfer?.getData('application/x-dalbear-tab');
    if(id && popups.has(id)){e.preventDefault();popup(id)?.close();}
  });
  el('notice-clear').onclick = () => el('notice-items').replaceChildren();
  el('notice-center').addEventListener('toggle', () => el('notifications').classList.remove('unread'));
  window.addEventListener('update-state', e => {
    const state = (e as CustomEvent<string>).detail;
    el('update-state').textContent = state;
    if (![tr('확인 중'), tr('최신 버전')].some(label => state.endsWith(label))) notify(state);
  });
  const zen = () => {
    const on = document.body.classList.toggle('zen');
    syncNativeMenu();
    el('zen').setAttribute('aria-pressed', String(on));
  };
  el('zen').onclick = zen;
  window.addEventListener('keydown', event => {
    if (event.key === 'F11' || (event.key === 'Escape' && document.body.classList.contains('zen') && !document.querySelector('dialog[open]'))) {
      event.preventDefault(); event.stopImmediatePropagation(); zen();
    }
  }, true);
  const grid = el('workspace');
  for (const axis of ['x','y'] as const) {
    const grip = document.createElement('div');
    grip.className = 'pane-grip grip-' + axis;
    grip.tabIndex = 0;
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', axis === 'x' ? 'vertical' : 'horizontal');
    grip.title = tr('드래그 또는 방향키로 크기 조절 · 두 번 클릭하면 균등 분할');
    const adjust = (n: number) => {
      ratios[axis] = Math.max(15, Math.min(85, n));
      resizePanes();
    };
    grip.onpointerdown = e => { e.preventDefault(); grip.setPointerCapture(e.pointerId); };
    grip.onpointermove = e => {
      if (!grip.hasPointerCapture(e.pointerId)) return;
      const box = grid.getBoundingClientRect();
      adjust(100 * (axis === 'x' ? (e.clientX - box.left) / box.width : (e.clientY - box.top) / box.height));
    };
    grip.onlostpointercapture = changed;
    grip.ondblclick = () => { adjust(50); changed(); };
    grip.onkeydown = e => {
      if (!e.key.startsWith('Arrow')) return;
      e.preventDefault();
      adjust(ratios[axis] + (['ArrowRight','ArrowDown'].includes(e.key) ? 2 : -2));
      changed();
    };
    grid.append(grip);
  }
}
