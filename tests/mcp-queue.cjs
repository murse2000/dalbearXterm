// Exercise both the stdio bridge and the app's named pipe without a live terminal.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dalbear-queue-'));
  const env = { ...process.env, DALBEAR_TEST_DATA:root };
  const exe = path.join(path.dirname(process.env.DALBEAR_NATIVE_EXE || 'release/native-win-x64/dalbearXterm.exe'), 'dalbear-backend.exe');
  const backend = spawn(exe, [], {env,windowsHide:true,stdio:['pipe','pipe','inherit']});
  const exited = once(backend,'exit');
  const replies = new Map(), cards = new Map();
  let seq=0;
  const client = new Client({ name:'queue-test',version:'1' });
  function invoke(action,body={}) {
    const requestId=++seq;
    return new Promise((resolve,reject)=>{
      replies.set(requestId,{resolve,reject});
      backend.stdin.write(JSON.stringify({kind:'invoke',action,requestId,body})+'\n');
    });
  }
  async function respond(event,accept) {
    if(accept) assert.equal(await invoke('mcp-claim',{id:event.id,immediate:event.immediate}),true);
    await invoke('mcp-resolve',{id:event.id,accepted:accept,message:event.action});
  }
  createInterface({input:backend.stdout}).on('line',line=>{
    const e=JSON.parse(line);
    if(e.kind==='reply'){
      const d=replies.get(e.requestId);replies.delete(e.requestId);
      if(e.ok)d.resolve(e.value);else d.reject(Error(e.error));
    } else if(e.kind==='mcp-request'){
      if(e.immediate && e.action!=='wait_for_job')void respond(e,true);
      else cards.set(e.id,e);
    } else if(e.kind==='mcp-request-end')cards.delete(e.id);
  });
  async function until(fn) {
    for(let i=0;i<200;i++){if(fn())return;await delay(15);}
    assert.fail('waiting for queue state; cards: '+cards.size);
  }
  const call=(name,args={},signal)=>client.callTool({name,arguments:args},undefined,{timeout:8000,signal});
  const accepted=async promise=>{
    const r=await promise;
    assert.ok(!r.isError,r.content[0].text);
    return JSON.parse(r.content[0].text).accepted;
  };
  try {
    const {command}=await invoke('mcp-enable');
    await client.connect(new StdioClientTransport({command,args:['--mcp'],env}));
    const approvals=Array.from({length:3},()=>call('get_command_history'));
    await until(()=>cards.size===3);
    assert.equal(await accepted(call('list_tabs')),true);
    assert.equal(await accepted(call('list_jobs')),true);
    const extra=call('get_last_error');
    await until(()=>cards.size===4);
    const more=Array.from({length:4},()=>call('get_command_history'));
    await until(()=>cards.size===8);
    assert.equal((await invoke('mcp-clients')).approvals,8);
    const overflow=await call('get_command_history');
    assert.equal(overflow.isError,true);
    assert.match(overflow.content[0].text,/승인 대기 8건/);
    assert.equal(await accepted(call('list_jobs')),true);
    const cancel=call('cancel_command',{tabId:require('node:crypto').randomUUID()});
    await until(()=>cards.size===9);
    for(const event of cards.values())assert.equal(event.immediate,false);
    await Promise.all([...cards.values()].map(e=>respond(e,false)));
    assert.ok((await Promise.all([...approvals,extra,...more,cancel].map(accepted))).every(v=>!v));
    await until(()=>!cards.size);
    const controller=new AbortController();
    const cancelled=call('get_command_history',{},controller.signal);
    await until(()=>cards.size===1);
    const stale=[...cards.keys()][0];
    controller.abort();
    await assert.rejects(cancelled);
    await until(()=>!cards.size);
    assert.equal(await invoke('mcp-claim',{id:stale,immediate:false}),false);
    assert.equal((await invoke('mcp-clients')).pending,0);
    // A serialized request cancelled while waiting behind another must never reach the UI.
    const first=call('request_app_action',{action:'set_theme',value:'dark'});
    await until(()=>cards.size===1);
    const queuedController=new AbortController();
    const queued=call('request_app_action',{action:'set_theme',value:'light'},queuedController.signal);
    await delay(80);
    queuedController.abort();
    await assert.rejects(queued);
    assert.equal(cards.size,1);
    await respond([...cards.values()][0],false);
    assert.equal(await accepted(first),false);
    await until(()=>!cards.size);
    const last=call('request_app_action',{action:'set_theme',value:'dark'});
    await until(()=>cards.size===1);
    assert.equal([...cards.values()][0].value,'dark');
    await respond([...cards.values()][0],false);
    assert.equal(await accepted(last),false);
    await until(()=>!cards.size);

    // Each new approval replaces a completed card; repeated cancellations free both limits.
    for(let i=0;i<12;i++){
      const abort=new AbortController();
      const active=call('get_command_history',{},abort.signal);
      await until(()=>cards.size===1);
      abort.abort();
      await assert.rejects(active);
      await until(()=>!cards.size);
    }
    assert.equal((await invoke('mcp-clients')).approvals,0);
    const disconnected=call('get_command_history').catch(()=>{});
    await until(()=>cards.size===1);
    await client.close();
    await disconnected;
    await until(()=>!cards.size);
    assert.equal((await invoke('mcp-clients')).pending,0);
    console.log('MCP approval isolation, rejection, cancellation and disconnect passed');
  } finally {
    await invoke('mcp-disable');
    await client.close();
    backend.stdin.end();
    await exited;
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
