import type { SSHProfile } from './model';

export function importHosts(text:string,home:string): SSHProfile[] {
  const result: SSHProfile[] = [];
  let hosts: SSHProfile[] = [];
  for (const row of text.split(/\r?\n/)) {
    const match = row.trim().match(/^(\w+)(?:\s*=\s*|\s+)("[^"]*"|[^#]+?)(?:\s*#.*)?$/);
    if (!match) continue;
    const key = match[1].toLowerCase(), value = match[2].trim().replace(/^"|"$/g,'');
    if (key === 'match') hosts = [];
    if (key === 'host') {
      hosts = value.split(/\s+/).filter(v=>/^[\w.-]+$/.test(v)).slice(0,256-result.length).map(name=>({
        kind:'ssh',id:crypto.randomUUID(),host:name,name,port:22,username:'',auth:'password',privateKeyPath:''
      }));
      result.push(...hosts);
    }
    for (const h of hosts) {
      if (key==='hostname') h.host=value;
      if (key==='user') h.username=value;
      if (key==='port') h.port=Number(value);
      if (key==='identityfile') { h.auth='key'; h.privateKeyPath=value.replace(/^~[\\/]/,()=>home+'\\'); }
    }
  }
  return result;
}

export const roles = new Map<string,string>();
export function checkRole(client:string|undefined, action:string) {
  const role = roles.get(client??'');
  if (!role || /^(get_|list_|read_output$|load_checkpoint$|wait_for_job$)/.test(action)) return;
  if (role==='test' && ['run_command','run_command_async','run_ssh_command'].includes(action)) return;
  throw new Error('이 AI의 작업실 역할에서 허용하지 않는 요청입니다.');
}
export function suggestion(history:string[],prefix:string) {
  return prefix ? [...history].reverse().find(v=>v.startsWith(prefix)&&v.length>prefix.length) ?? '' : '';
}
