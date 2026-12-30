import { bindMarkup, refreshMarkup } from './language';
import { tr } from './i18n';
import type { Api, Profile } from './model';
import type { Terminal } from '@xterm/xterm';
import { clean, type Records } from './ai-records';
import { importHosts, roles, suggestion } from './desk-model';

interface Tab { id:string; label:string; profile:Profile; term:Terminal; history:string[]; cwd?:string; state:string }
export const tags = new Map<string,{group:string;icon:string;color:string}>();
export const resumeShell = new Set<string>();
export function palette() {
  switch(localStorage.getItem('dx.palette')) {
    case '墨': return {background:'#111317', foreground:'#dee4ee',cursor:'#83c9ff',selectionBackground:'#35425b'};
    case '海': return {background:'#082936',foreground:'#ccebe6',cursor:'#ffc96b',selectionBackground:'#345b67'};
    case '紙': return {background:'#faf5e9',foreground:'#383025',cursor:'#763a25',selectionBackground:'#dbcfae'};
    default:return {};
  }
}
export function enhance(tab:Tab, input:HTMLInputElement, api:Api) {
  const holder=document.createElement('div'), ghost=document.createElement('span');
  holder.className='dx-suggest'; input.replaceWith(holder); holder.append(ghost,input);
   ghost.setAttribute('aria-hidden','true');
  const refresh=()=>{ const next=suggestion(tab.history,input.value);
    ghost.textContent=next && clean(next)===next && !input.scrollLeft && input.selectionStart===input.value.length ? next : ''; };
  input.addEventListener('input',refresh); input.addEventListener('focus',refresh);
  input.onblur=()=>{ghost.textContent='';};
  input.addEventListener('keydown',e=>{
    if(e.key==='ArrowRight' && !e.isComposing && ghost.textContent?.startsWith(input.value) && ghost.textContent && input.selectionStart===input.value.length) {
      e.preventDefault(); input.value=ghost.textContent; input.dispatchEvent(new Event('input'));
    }
    ghost.textContent='';
  });
  if(tab.profile.kind==='local' && api.desktop) tab.term.registerLinkProvider({provideLinks(y,done) {
    const row=tab.term.buffer.active.getLine(y-1);
    if(!row)return done([]);
    const links=[];
    for(const m of row.translateToString(true).matchAll(/[A-Za-z]:[\\/][^<>|"*?\s:]+/g)){
      const text=m[0].replace(/[.,;)]+$/,'');
      let start=0, pos=0;
      while(pos<m.index! && start<row.length) pos+=row.getCell(start++)?.getChars().length||0;
      let end=start;
      while(pos<m.index!+text.length && end<row.length) pos+=row.getCell(end++)?.getChars().length||0;
      links.push({text,range:{start:{x:start+1,y},end:{x:end,y}},activate:(e:MouseEvent)=>{
        if(e.ctrlKey)void api.desktop!('reveal',text).catch(err=>alert(String(err)));
      }});
    }
    done(links);
  }});
}

export function mountDesk(api:Api, records:Records, tabs:()=>Tab[], current:()=>string|undefined,
  activate:(id:string)=>void, refresh:()=>void, open:(p:Profile)=>void) {
  const dialog=document.createElement('dialog'); dialog.id='desk';dialog.setAttribute('aria-labelledby','dx-title'); document.body.append(dialog);
  dialog.innerHTML='<header><button id="dx-close" aria-label="닫기">×</button><strong id="dx-title">작업실</strong><nav aria-label="작업실 보기"></nav></header><main></main><footer role="status"></footer>';
  const main=dialog.querySelector('main')!, status=dialog.querySelector('footer')!;
  const active=()=>tabs().find(t=>t.id===current());
  const make=<K extends keyof HTMLElementTagNameMap>(parent:HTMLElement,kind:K,text='')=>{
    const el=document.createElement(kind); el.textContent=text; parent.append(el); return el;
  };
  function button(parent:HTMLElement,title:string,fn:()=>unknown) {
    const b=make(parent,'button',title);
    b.onclick=async()=>{b.disabled=true;status.textContent='';
      try{await fn();}catch(e){status.textContent=String(e);}finally{b.disabled=false;}};
    return b;
  }
  function field(parent:HTMLElement,title:string,value='',long=false) {
    const label=make(parent,'label',title);
    const el=long?make(label,'textarea'):make(label,'input'); el.value=value; return el;
  }
  function check(parent:HTMLElement,title:string,on=false) {
    const l=make(parent,'label');l.className='dx-check';
    const el=make(l,'input');el.type='checkbox';el.checked=on;l.append(title);return el;
  }
  const row=(p:HTMLElement)=>{const r=make(p,'div');r.className='dx-row';return r;};
  function choices(p:HTMLElement,list:string[],value:string) {
    const el=make(p,'select'); for(const item of list)el.add(new Option(item,item));el.value=value;return el;
  }
  const copy=async(text:string)=>{await api.clipboardWrite(text);status.textContent=tr('복사했습니다.');};
  const pages=new Map<string,HTMLElement>();
  function page(title:string) {
    const el=make(main,'section');el.hidden=pages.size>0;
    const b=button(dialog.querySelector('nav')!,title,()=>{
      for(const [key,p] of pages)p.hidden=key!==title;
      for(const item of dialog.querySelectorAll('nav button'))item.setAttribute('aria-pressed',String(item===b));
      main.scrollTop=0;
    });
    b.setAttribute('aria-pressed',String(!el.hidden));pages.set(title,el);return el;
  }
  const hand=page('인수인계'), search=page('통합 검색'), monitor=page('프로세스'), ssh=page('SSH'), config=page('탭·환경');
  config.className='dx-settings';
  const goal=field(hand,'목표'), pair=row(hand), done=field(pair,'완료한 작업'), next=field(pair,'남은 작업');
  const files=field(hand,'관련 파일'), include=check(hand,'현재 탭의 작업 폴더와 최근 AI 명령 5개 포함 (출력 제외)');
  const draft=field(hand,'전달할 내용 · 민감한 정보가 없는지 확인하세요','',true); draft.id='dx-draft';draft.maxLength=16000;
  const actions=row(hand);
  const generate=button(actions,'초안 만들기',()=>{
    const t=active();
    const lines=[goal,done,next,files].map((v,i)=>[tr('목표'),tr('완료'),tr('다음 작업'),tr('파일')][i]+' · '+clean(v.value));
    if(include.checked && t)lines.push(clean(t.label+' '+(t.cwd??'')),...records.list().filter(r=>r.sessionId===t.id).slice(0,5).reverse().map(r=>(r.failed?tr('실패 '):tr('실행 '))+clean(r.command)));
    draft.value=lines.join('\n').slice(0,16000);
  });
  generate.className='primary';
  button(actions,'복사',()=>copy(draft.value));
  button(actions,'MCP 공유',async()=>{
    const text=draft.value.trim();
    if(!text || text.length>16000 || !api.ai || !(await api.ai.status()).enabled)throw Error(tr('전달할 내용을 입력하고 AI 패널에서 MCP를 켜세요.'));
    if(!confirm(tr('기존 공유를 교체합니다. 연결된 모든 MCP 클라이언트가 읽을 수 있습니다.\n\n')+text.slice(0,500)))return;
    await api.ai.share({title:tr('작업 인수인계'),text});
    const shared=document.getElementById('ai-shared')!;shared.textContent=tr('작업 인수인계');shared.hidden=false;
    status.textContent=tr('새 대화에서 read_shared_output을 요청하세요. 전달 후 공유를 지우세요.');
  });
  button(actions,'공유 지우기',async()=>{await api.ai!.share(null);document.getElementById('ai-shared')!.hidden=true;status.textContent=tr('공유를 지웠습니다.');});
  const checkpoints=make(hand,'div');
  function points(){checkpoints.replaceChildren();for(const p of records.checkpoints())button(checkpoints,p.name,()=>{draft.value=p.note;});}
  button(actions,'체크포인트 저장',()=>{
    if(!draft.value || draft.value.length>2000)throw Error(tr('체크포인트는 1~2000자입니다.'));
    records.query('save_checkpoint',{name:goal.value.slice(0,60)||new Date().toLocaleString(),note:draft.value},tabs().map(t=>t.label));points();
  });
  const query=field(search,'모든 탭의 화면·전송 기록 및 AI 명령 검색'), results=make(search,'div');
  results.className='dx-results';
  function find(){
    results.replaceChildren();const q=query.value.trim().toLowerCase();
    const match=(s:string)=>s.toLowerCase().includes(q);
    let n=0;
    const entries=records.list();
    make(results,'p',tr('AI 명령 ')+entries.length+tr('건 · 실패 ')+entries.filter(r=>r.failed).length+tr('건 · 최근 기록 기준'));
    for(const r of entries){
      if(!match(r.command+'\n'+r.output))continue;
      const d=make(results,'details');make(d,'summary',new Date(r.time).toLocaleTimeString()+' · '+(r.agent??'AI')+' · '+(r.failed?tr('실패 '):'')+r.command);
      make(d,'pre',r.output);button(d,tr('출력 복사'),()=>copy(r.output));
    }
    for(const t of tabs().filter(t=>t.profile.kind==='local')){
      const b=t.term.buffer.active;
      let output:string[]=[];
      for(let i=b.length-1;i>=Math.max(0,b.length-2000)&&n<100;i--){
        const line=b.getLine(i)?.translateToString(true)??'';
        if(/^PS [a-z]:[\\/][^>]*>/i.test(line)){
          const command=line.match(promptLine)?.[1];
          const text=output.reverse().join('\n').trim();output=[];
          if(!command || !text || !match(command+'\n'+text))continue;
          const d=make(results,'details');make(d,'summary',t.label+' · '+clean(command));
          make(d,'pre',text);button(d,tr('출력 복사'),()=>copy(text));n++;
        }else if(line || output.length)output.push(line);
      }
    }
    if(!q)return;
    for(const t of tabs()){
      for(const cmd of t.history.filter(match))if(n++<100)button(results,t.label+' · '+clean(cmd),()=>copy(clean(cmd)));
      const buf=t.term.buffer.active;
      for(let i=buf.length-1;i>=0 && n<100;i--){
        const line=buf.getLine(i)?.translateToString(true)??'';
        if(match(line)){n++;button(results,t.label+' · '+clean(line),()=>{dialog.close();activate(t.id);t.term.scrollToLine(i);});}
      }
    }
    if(n>=100)make(results,'p',tr('탭 검색 결과를 100건까지 표시합니다.'));
  }
  query.oninput=find;
  const proc=make(monitor,'div');
  proc.className='dx-processes';
  async function snapshot(){
    const {rows}=await api.ai!.snapshot();proc.replaceChildren();
    const seen=new Set<number>();
    function show(r:typeof rows[number],level:number){
      if(seen.has(r.pid))return;seen.add(r.pid);
      const line=row(proc);line.style.paddingLeft=Math.min(level,8)*14+'px';
      make(line,'span',(tabs().find(t=>t.id===r.tab)?.label??tr('앱'))+' · '+r.name+' #'+r.pid+' · '+(r.ram===null?'–':Math.round(r.ram/1048576))+tr(' MB · 핸들 ')+(r.handles??'–'));
      if(r.tab && api.desktop && rows.some(parent=>parent.pid===r.parent && parent.tab===r.tab))button(line,tr('종료'),async()=>{
        if(!confirm(r.name+' #'+r.pid+tr(' 종료 시 저장하지 않은 작업이 사라질 수 있습니다.')))return;
        await api.desktop!('child-stop',{id:r.tab,pid:r.pid,start:r.start});await snapshot();
      });
      for(const child of rows.filter(c=>c.parent===r.pid))show(child,level+1);
    }
    for(const r of rows.filter(r=>!rows.some(p=>p.pid===r.parent)))show(r,0);
    for(const r of rows)show(r,0);
  }
  button(monitor,'프로세스 새로고침',snapshot);
  button(monitor,'진단 정보 복사',async()=>copy(JSON.stringify({sessions:tabs().map(t=>[t.profile.kind,t.state]),processes:(await api.ai!.snapshot()).rows.map(({name,ram,threads,handles})=>({name,ram,threads,handles}))},null,2)));
  const clients=make(monitor,'div');
  button(monitor,'AI별 호출 통계·역할 조회',async()=>{
    const state=await api.ai!.clients();clients.replaceChildren();
    make(clients,'p',tr('현재 앱의 요청 처리에만 적용됩니다. 테스트 역할은 셸 명령을 실행할 수 있습니다. 직접 공유한 자료에는 적용되지 않습니다.'));
    for(const c of state.clients){
      const l=row(clients);make(l,'span',c.label+' · '+c.calls+tr('회 · ')+(c.ms??'–')+' ms');
      const codes=['','review','test'], role=choices(l,[tr('기본'),tr('조회'),tr('테스트')],tr('기본'));role.selectedIndex=codes.indexOf(roles.get(c.id)??'');
      role.onchange=()=>{roles.set(c.id,codes[role.selectedIndex]);};
    }
  });
  monitor.append(proc);

  const live=()=>tabs().filter(t=>t.profile.kind==='ssh'&&t.state==='connected');
  function target(){
    const t=live().find(t=>t.id===current());if(!t)throw Error(tr('연결된 SSH 탭을 선택하세요.'));return t;
  }
  const selected=make(ssh,'div'), cmd=field(ssh,'선택한 서버에서 실행할 명령'), runRow=row(ssh), output=make(ssh,'pre');
  button(runRow,'서버 상태 명령 채우기',()=>{cmd.value='uptime; free -h; df -h /';});
  button(runRow,'선택 서버에서 실행',async()=>{
    const ids=Array.from(selected.querySelectorAll<HTMLInputElement>('input:checked'),e=>e.value);
    const list=live().filter(t=>ids.includes(t.id)), command=cmd.value.trim();
    if(!list.length || !command)throw Error(tr('대상 서버와 명령을 확인하세요.'));
    if(!confirm(list.map(t=>t.label+' · '+(t.profile.kind==='ssh'?t.profile.host:'')).join('\n')+'\n\n'+command+tr('\n출력이 세션에 표시됩니다.')))return;
    output.textContent='';
    for(const t of list)try{
      const result=await api.ai!.sshExec(t.id,command,15000);
      output.textContent+=t.label+' ('+result.exitCode+')\n'+result.output.slice(-8000)+'\n';
    }catch(e){output.textContent+=t.label+' '+String(e)+'\n';}
  });
  if(!api.desktop) {
    make(ssh,'p','이 기능은 Windows 네이티브 빌드에서 사용할 수 있습니다.');
    for(const b of runRow.querySelectorAll('button'))b.disabled=true;
  }
  const tmux=check(ssh,'현재 탭 연결 오류 시 키로 한 번 재접속하고 tmux dalbear 열기');
  tmux.onchange=()=>{const t=active();if(!t)return;if(tmux.checked)resumeShell.add(t.id);else resumeShell.delete(t.id);};
  button(ssh,'현재 셸에서 tmux 시작·복귀',async()=>{
    const t=target();if(confirm(t.label+tr(' 셸 프롬프트에 tmux 명령을 보낼까요?')))await api.write(t.id,new TextEncoder().encode('tmux new-session -A -s dalbear\r'));
  });
  make(ssh,'h3','현재 SSH 탭 · 포트 전달 (127.0.0.1)');
  const ports=row(ssh), direction=choices(ports,['로컬 → 서버','서버 → 로컬'],'로컬 → 서버'), port=field(ports,'수신 포트'),dest=field(ports,'목적지 포트'), routes=make(ssh,'div');
  async function tunnel(op:string,remote=!!direction.selectedIndex,n=Number(port.value),id=target().id){
    const list=await api.desktop!<{port:number;dest:number;remote:boolean}[]>('tunnel',{id,op,remote,port:n,dest:Number(dest.value)});
    routes.replaceChildren();
    for(const r of list)button(routes,tr(r.remote?'서버 ':'로컬 ')+r.port+' → '+r.dest+tr(' 중지'),()=>tunnel('stop',r.remote,r.port,id));
    if(!list.length)routes.textContent=tr('활성 터널 없음');
  }
  button(ports,'시작',()=>tunnel('start'));button(ports,'목록',()=>tunnel('list'));
  const path=field(ssh,'SFTP 원격 파일 · UTF-8 절대 경로'), editor=field(ssh,'편집 (최대 256 KiB)','',true);
  let source:{id:string;path:string;original:string}|undefined;
  button(ssh,'열기',async()=>{
    if(source && editor.value!==source.original.replace(/\r\n?/g,'\n')&&!confirm(tr('편집 중인 내용을 버릴까요?')))return;
    const id=target().id,name=path.value, original=await api.desktop!<string>('remote-editor',{op:'read',id,path:name});
    source={id,path:name,original};editor.value=original;
  });
  button(ssh,'저장',async()=>{
    if(!source || source.id!==target().id || source.path!==path.value)throw Error(tr('현재 서버에서 파일을 먼저 여세요.'));
    const file=source, text=file.original.includes('\r\n')?editor.value.replace(/\n/g,'\r\n'):editor.value;
    if(!confirm(file.path+tr(' 파일을 교체합니다. 소유자나 추가 권한이 변경될 수 있습니다.')))return;
    await api.desktop!('remote-editor',{op:'save',...file,text});file.original=text;status.textContent=tr('저장했습니다.');
  });
  const hosts=make(ssh,'div');
  button(ssh,'~/.ssh/config 읽기 · 개별 Host만 지원',async()=>{
    const {home,text}=await api.desktop!<{home:string;text:string}>('ssh-config',{});hosts.replaceChildren();
    make(hosts,'p','HostName, Port, User, IdentityFile만 반영합니다. 연결 전 설정을 확인하세요.');
    for(const h of importHosts(text,home))button(hosts,h.name+' · '+h.host,()=>{dialog.close();open(h);});
  });ssh.append(hosts);
  if(!api.desktop)for(const b of ssh.querySelectorAll('button'))b.disabled=true;
  const tag=row(config), group=field(tag,'현재 탭 그룹'), icon=field(tag,'아이콘'), color=field(tag,'표시색') as HTMLInputElement;color.type='color';
  button(tag,'적용',()=>{const t=active();if(t){tags.set(t.id,{group:group.value.slice(0,20),icon:icon.value.slice(0,6),color:color.value});refresh();}});
  const prefs=row(config);make(prefs,'span','터미널 색상');
  const theme=choices(prefs,['기본','墨','海','紙'],localStorage.getItem('dx.palette')??'기본');
  theme.onchange=()=>{localStorage.setItem('dx.palette',theme.value);refresh();};
  for(const [name,title] of [['hide','터미널 클릭 시 사이드바 접기'],['preview','탭에 마우스를 올리면 최근 출력 표시'],['daily','로그 날짜별 분할 (UTC)'],['quake','Ctrl + 백틱으로 창 열기·숨기기']]){
    if(!api.desktop && (name==='quake'||name==='daily'))continue;
    const key='dx.'+name, box=check(config,title,localStorage.getItem(key)==='true');
    const apply=async()=>{try{if(name==='quake')await api.desktop!('quake',box.checked);localStorage.setItem(key,String(box.checked));}
      catch(e){box.checked=false;status.textContent=String(e);}};
    box.onchange=apply;if(name==='quake' && box.checked)void apply();
  }
  for(const [name,title,min,max,fallback] of [['logSize','새 로그 분할 크기 (MiB, 0은 끄기)',0,4096,0],['context','AI 새 출력 분량 (문자)',256,3500,3500]] as const){
    if(!api.desktop && name==='logSize')continue;
    const key='dx.'+name,box=field(config,title,localStorage.getItem(key)??String(fallback)) as HTMLInputElement;
    box.type='number';box.min=String(min);box.max=String(max);
    box.onchange=()=>{if(!box.checkValidity()||!box.value)box.value=String(fallback);localStorage.setItem(key,box.value);};
  }
  const retention=field(config,'이번 실행 중 새 로그에 유지할 분할 파일 쌍 수 (0은 모두 보관)',sessionStorage.getItem('dx.keep')??'0') as HTMLInputElement;
  if(!api.desktop)retention.parentElement!.hidden=true;
  retention.type='number';retention.min='0';retention.max='64';
  retention.onchange=()=>{
    if(!retention.checkValidity()||!retention.value||(Number(retention.value)>0&&!confirm(tr('새로 기록하는 각 로그에서 지정한 개수를 넘으면 가장 오래된 원본 및 텍스트 조각이 자동 삭제됩니다. 적용할까요?'))))retention.value='0';
    sessionStorage.setItem('dx.keep',retention.value);
  };
  document.getElementById('dx-close')!.onclick=()=>dialog.close();
  bindMarkup(dialog);
  window.addEventListener('languagechange-ui', () => refreshMarkup(dialog));
  function show(){
    if(document.querySelector('dialog[open]'))return;
    const t=active(),style=tags.get(t?.id??'');
    group.value=style?.group??'';icon.value=style?.icon??'';color.value=style?.color??'#5687bb';
    tmux.disabled=t?.profile.kind!=='ssh'||t.profile.auth!=='key'||t.state!=='connected';tmux.checked=!!t&&resumeShell.has(t.id);
    routes.replaceChildren();selected.replaceChildren();proc.replaceChildren();clients.replaceChildren();
    for(const v of live())check(selected,v.label,t===v).value=v.id;
    points();find();status.textContent=t?.label??'';dialog.showModal();
  }
  document.getElementById('desk-open')!.onclick=show;
  document.addEventListener('keydown',e=>{if(e.ctrlKey&&e.shiftKey&&e.code==='KeyK'){e.preventDefault();show();}},true);
}

// Use rendered PowerShell prompts only. Never store raw keystrokes or hidden password input.
const promptLine=/^PS [a-z]:[\\/][^>]*> (.+)$/i;
export function shellSuggestions(term:Terminal,host:HTMLElement) {
  const seen:string[]=[];
  const overlay=document.createElement('span');
  overlay.className='dx-shell-suggestion';overlay.ariaHidden='true';
  host.querySelector('.xterm-screen')?.append(overlay);
  let suffix='',previous='';
  function hide(){suffix='';overlay.textContent='';}
  function current(){
    const b=term.buffer.active;
    if(b.type!=='normal'||b.viewportY!==b.baseY)return '';
    const line=b.getLine(b.baseY+b.cursorY);
    if(!line || line.translateToString(true,b.cursorX))return '';
    return line.translateToString(false,0,b.cursorX).match(promptLine)?.[1]??'';
  }
  term.onKey(({domEvent})=>{
    if(domEvent.key==='Enter'){
      const text=current();
      if(text && clean(text)===text && seen.at(-1)!==text && text.length<=500){
        seen.push(text);if(seen.length>100)seen.shift();
      }
    }
    hide();
  });
  term.onScroll(hide);term.onResize(hide);
  term.onWriteParsed(()=>{
    hide();previous=current();
    if(previous.length<2)return;
    suffix=suggestion(seen,previous).slice(previous.length);
    if(!suffix)return;
    const b=term.buffer.active;
    overlay.style.left=(100*b.cursorX/term.cols)+'%';
    overlay.style.top=(100*b.cursorY/term.rows)+'%';
    overlay.style.fontFamily=term.options.fontFamily??'monospace';
    overlay.style.fontSize=term.options.fontSize+'px';
    overlay.style.lineHeight=(overlay.parentElement!.clientHeight/term.rows)+'px';
    overlay.textContent=suffix;
  });
  return ()=>{
    if(!suffix || previous!==current() || term.hasSelection())return false;
    term.input(suffix,true);hide();return true;
  };
}
