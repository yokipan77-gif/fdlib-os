import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {createBackground,jobStore,planFor,withBookingLock} from '../background.mjs';
import {runBackground} from '../background-worker.mjs';
import {rooms,menuDates,releaseAt} from '../catalog.mjs';
import {bookFromMenu} from '../cli.mjs';
import {executeOrdered} from '../ordered.mjs';

function sandbox(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fdlib-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
  return root;
}
const target={...rooms.find(r=>r.area.includes('(201室)')),seat_priority:['042','043'],target_date:'today'};
const next=room=>({...room,seat_priority:[room.kind==='b1'?'B001':room.kind==='medical'?'2078':'002'],
  target_date:menuDates(room).at(-1)});

test('freeze a specific day, canonical room and priority without copying credentials or switching rooms',()=>{
  const now=new Date('2026-12-31T23:59:59+08:00');
  const saved=planFor({...target,password:'never-save'},now);
  assert.equal(saved.target_date,'2026-12-31');
  assert.deepEqual(saved.seat_priority,['042','043']);
  assert.ok(!('password' in saved));
  assert.throws(()=>planFor(saved,new Date(+now+2000)),{code:'BAD_DATE'});
  assert.throws(()=>planFor({...target,area:'other'}),{code:'UNKNOWN_ROOM'});
  assert.throws(()=>planFor({...target,seat_priority:['124']}),{code:'BAD_SEATS'});
});

test('203 is blocked before preview, spawn or worker acknowledgement, even with a saved target',async t=>{
  const dir=sandbox(t),api=createBackground(dir);
  const study={...target,area:'研习空间（203）'};
  const denied={code:'READ_ONLY'};
  assert.throws(()=>api.preview(study),denied);
  await assert.rejects(api.start(study),denied);
  await assert.rejects(runBackground({id:randomUUID(),target:study},()=>assert.fail('unexpected start'),
    {dir,book:()=>assert.fail('unexpected booking')}),denied);
  assert.equal(api.status(),'');
});

test('all other rooms including 201 retain background scheduling',()=>{
  const bookable=rooms.filter(room=>room.kind!=='study');
  assert.equal(bookable.length,30);
  for(const room of bookable){
    const seat=(room.kind==='b1'?'B':'')+String(room.ranges[0][0]).padStart(3,'0');
    const plan=planFor({...room,seat_priority:[seat],target_date:'today'});
    assert.equal(plan.area,room.area);
    assert.deepEqual(plan.seat_priority,[seat]);
  }
});

for(const kind of ['daily','medical','b1']){
  test('background '+kind+' waits for Beijing release, then sends exactly one simulated request',async t=>{
    const dir=sandbox(t);
    const room=rooms.find(r=>r.kind===kind);
    const now=Date.parse('2026-12-30T10:00:00+08:00');
    t.mock.timers.enable({apis:['Date','setTimeout'],now});
    const plan=planFor(next(room)),when=releaseAt(room,plan.target_date);
    assert.ok(when>now);
    const calls=[];
    const services={hasSession:()=>false,prepare:async()=>calls.push(['prepare',Date.now()]),
      run:async(args,mode,opts)=>{
        assert.equal(mode,'submit');
        assert.equal(opts.settings.target_date,plan.target_date);
        return executeOrdered({...opts,seats:plan.seat_priority,notBefore:when,
          delay:async ms=>t.mock.timers.setTime(Date.now()+ms),
          read:async seats=>{calls.push(['read',Date.now()]);return {candidate:seats[0]};},
          send:async(report,sent)=>{calls.push(['send',Date.now()]);sent();return {status:'success'};}});
      }};
    t.mock.timers.setTime(when-(kind==='b1'?1000:61000));
    let waiting;
    const reachedWait=new Promise(resolve=>{waiting=resolve;});
    const run=runBackground({id:randomUUID(),target:plan},()=>{},{
      dir,book:opts=>bookFromMenu({...opts,onProgress:event=>{
        opts.onProgress(event);
        if(event.phase==='waiting')waiting();
      }},services),
    });
    await reachedWait;
    t.mock.timers.tick(999);
    assert.deepEqual(calls,[]);
    t.mock.timers.tick(1);
    await run;
    assert.deepEqual(calls,[['prepare',kind==='b1'?when:when-60000],['read',when],['send',when]]);
    assert.match(createBackground(dir).status(),/预约成功/);
  });
}

test('duplicate starts cannot enter, stop blocks dispatch immediately, a pending request requires review',async t=>{
  const dir=sandbox(t),api=createBackground(dir);
  const credentials={username:'private-id',password:'private-pass'};
  let error;
  await runBackground({id:randomUUID(),target,credentials},()=>{},{dir,book:async opts=>{
    try{
      assert.equal(api.busy(),true);
      await assert.rejects(withBookingLock(()=>assert.fail('second writer'),dir),{code:'BUSY'});
      await assert.rejects(api.start(target),{code:'BUSY'});
      assert.equal(opts.account.credentials.password,credentials.password);
      opts.onProgress({phase:'pending',submitted:1,refreshes:4});
      assert.match(api.stop(),/已请求/);
      assert.equal(opts.allowSend(),false);
      assert.equal(opts.signal.aborted,true);
    }catch(e){error=e;}
    throw new Error('private-browser-url');
  }});
  if(error)throw error;
  assert.equal(api.busy(),false);
  assert.match(api.status(),/待核对/);
  assert.doesNotMatch(JSON.stringify(jobStore(dir).read()),/private-|credentials|password/);
  assert.doesNotMatch(api.status(),/预约成功/);
});

test('invalid result, expired target, rate limit and authentication failures never claim success',async t=>{
  const dir=sandbox(t),api=createBackground(dir);
  for(const [result,expected] of [
    [{status:'success',winners:['999'],submitted:1},/待核对/],
    [{status:'stopped',stopReason:'RATE_LIMITED'},/限流/],
    [{status:'stopped',needsLogin:true},/登录失效/],
  ]){
    await runBackground({id:randomUUID(),target},()=>{},{dir,book:async()=>result});
    assert.match(api.status(),expected);
    assert.doesNotMatch(api.status(),/预约成功/);
  }
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-31T23:59:59+08:00')});
  let sent=0;
  await runBackground({id:randomUUID(),target},()=>{},{dir,book:async opts=>{
    t.mock.timers.tick(1000);
    if(opts.allowSend())sent++;
  }});
  assert.equal(sent,0);assert.match(api.status(),/日期已结束/);
});

// Copy only the process boundary into an isolated folder. No browser, live
// credentials, user settings or submission code exist in the child fixture.
test('real detached process continues after its launcher exits, reports progress and stops from a new client',async t=>{
  const root=sandbox(t),src=path.join(root,'src'),dir=path.join(root,'.local');
  fs.mkdirSync(src);
  for(const name of ['background','background-worker','config','catalog','policy','preferences','cli','pet']){
    fs.copyFileSync(new URL('../'+name+'.mjs',import.meta.url),path.join(src,name+'.mjs'));
  }
  fs.copyFileSync(new URL('../config.example.json',import.meta.url),path.join(src,'config.example.json'));
  fs.writeFileSync(path.join(src,'ordered.mjs'),`
    import {setTimeout as wait} from 'node:timers/promises';
    export const waitUntil=async()=>{};
    export const menuServices={
      prepare:async()=>{},
      async run(args,mode,{signal,onProgress}){
        await wait(300);
        onProgress({phase:'refreshing',refreshes:2,submitted:0});
        await wait(7000,null,{signal});
      }
    };
  `);
  const cli=input=>{
    const parent=spawnSync(process.execPath,['src/cli.mjs'],{cwd:root,timeout:5000,encoding:'utf8',input,windowsHide:true});
    assert.equal(parent.status,0,parent.stderr);
    return parent.stdout;
  };
  // A monitor in another terminal already owns the shared browser.
  const client=createBackground(dir,path.join(src,'background-worker.mjs'));
  await withBookingLock(async()=>{
    await assert.rejects(client.start(target),{code:'BUSY'});
    assert.equal(client.status(),'');
  },dir);
  assert.match(cli('/bg\n2\n'),/203.*仅支持查询和监测/);
  assert.equal(fs.existsSync(path.join(dir,'background.json')),false);
  assert.match(cli('5\n2\n7\n42\n/bg\ny\n2\n'),/后台任务已启动[\s\S]*已退出/);
  const api=createBackground(dir);
  assert.equal(api.busy(),true);
  for(let i=0;i<50&&!api.status().includes('刷新 2 次');i++)await sleep(50);
  const resumed=cli('/jobs\n1\n/bgstop\n2\n');
  assert.match(resumed,/刷新 2 次[\s\S]*已有后台任务[\s\S]*已请求停止/);
  for(let i=0;i<50&&api.busy();i++)await sleep(50);
  assert.match(api.status(),/已停止/);
  assert.equal(api.busy(),false);
  assert.match(cli('/jobs\n2\n'),/最近后台任务[\s\S]*后台任务已停止/);
});
