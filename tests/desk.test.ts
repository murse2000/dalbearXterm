import test from 'node:test';
import assert from 'node:assert/strict';
import { roles, checkRole, importHosts, suggestion } from '../src/desk-model';
test('desk imports only named SSH hosts and ignores commands',()=>{
  const hosts=importHosts('Host *\n User common\nHost dev lab\n Hostname localhost\n Port 2222\n User tester\n IdentityFile "~/file name"\n ProxyCommand dummy\nMatch all\n User bad','C:\\test');
  assert.equal(hosts.length,2);assert.equal(hosts[0].username,'tester');assert.equal(hosts[1].port,2222);
  assert.equal(hosts[0].privateKeyPath,'C:\\test\\file name');
});
test('client roles separate review and test actions',()=>{
  roles.set('A','review');roles.set('B','test');
  assert.throws(()=>checkRole('A','run_command'));checkRole('B','run_command');checkRole('A','list_tabs');
  assert.throws(()=>checkRole('B','send_text'));checkRole('C','send_text');
});
test('suggestion prefers latest exact prefix',()=>{
  assert.equal(suggestion(['git status','git log'],'git '),'git log');
  assert.equal(suggestion(['secret'],''),'');
});
