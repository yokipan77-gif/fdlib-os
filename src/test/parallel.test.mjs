import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {browserPath} from '../browser.mjs';
import {loadConfig,SITE,validatePolling} from '../config.mjs';
import {parseMode} from '../book.mjs';
import {Stop} from '../policy.mjs';
import {openBoundStudy,inspectStudy} from '../flow.mjs';
import {createWorkers,runParallel,isAuthUrl} from '../parallel.mjs';
import {BatchGate,executeBatch} from '../parallel-batch.mjs';

const seats=['039','037','038','040'];
const config={...loadConfig(),page_timeout_ms:8000};
const fixture=fs.readFileSync(new URL('./fixtures/study.html',import.meta.url),'utf8');
let browser;
before(async()=>{browser=await chromium.launch({executablePath:browserPath(),headless:true,args:['--no-proxy-server']});});
after(async()=>{await browser?.close();});
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}

test('parallel submission is rejected before configuration, refresh or browser work',async()=>{
 await assert.rejects(runParallel(['--parallel','--submit'],'submit'),{code:'READ_ONLY'});
 await assert.rejects(runParallel(['--parallel','--submit'],'check'),{code:'READ_ONLY'});
 await assert.rejects(executeBatch([],new BatchGate(seats),{mode:'submit'}),{code:'READ_ONLY'});
});

test('read-only batches require unique seats within the worker limit',()=>{
 assert.throws(()=>new BatchGate(['038','038']));
 assert.throws(()=>new BatchGate(['1','2','3','4','5','6']));
});

async function setup(t,{rateLimit=false,releaseAfterMs=0,singleSeat=false,select=false}={}){
 const candidates=singleSeat?[seats[0]]:seats;
 const batch=new BatchGate(candidates),writes=[];
 let firstDetailAt;
 const snapshot={storageState:{cookies:[],origins:[{origin:SITE.origin,localStorage:[{name:'bootstrap',value:'offline-config'}]}]},
   sessionStorage:{token:'offline-token',pageConfig:'offline-config'}};
 const workers=await createWorkers(browser,snapshot,config,candidates,batch,{configure:async(context,seat)=>{
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.pathname==='/h5/index.html')return route.fulfill({contentType:'text/html; charset=utf-8',body:fixture});
   if(u.pathname==='/api/Study/StudyAreaDetail'){
    const now=Date.now();firstDetailAt??=now;
    return route.fulfill({status:rateLimit?429:200,json:{code:1,
     areainfo:{nameMerge:'理科馆-二层-研习空间(203)'},data:seats.map((name,i)=>({id:100+i,name,status:now-firstDetailAt>=releaseAfterMs?1:2,in_label:1}))}});
   }
   if(u.pathname==='/api/Study/StudyAreaBook'){
    writes.push(seat);
    return route.abort();
   }
   return route.fulfill({status:404,body:'offline only'});
  });
 }});
 t.after(async()=>{await Promise.allSettled(workers.map(w=>w.context.close()));});
 const refresh=w=>openBoundStudy(w.page,w.config,w.observer,{area:'10'},'2026-11-09');
 const inspect=w=>inspectStudy(w.page,w.config,w.observer,'2026-11-09',{select});
 return {workers,batch,writes,refresh,inspect};
}

test('four isolated workers read distinct seats in one browser without selecting',async t=>{
 const s=await setup(t);
 assert.equal(new Set(s.workers.map(w=>w.context)).size,4);
 assert.ok(s.workers.every(w=>w.context.browser()===browser));
 await Promise.all(s.workers.map(s.refresh));
 for(const w of s.workers){
  assert.equal(await w.page.evaluate(()=>sessionStorage.getItem('pageConfig')),'offline-config');
  assert.equal(await w.page.evaluate(()=>localStorage.getItem('bootstrap')),'offline-config');
  await w.page.evaluate(seat=>sessionStorage.setItem('worker',seat),w.seat);
 }
 for(const w of s.workers)assert.equal(await w.page.evaluate(()=>sessionStorage.getItem('worker')),w.seat);
 assert.equal(s.writes.length,0);
 const result=await executeBatch(s.workers,s.batch,{...s,mode:'check',deadlineMs:10000});
 assert.equal(result.status,'ready');assert.equal(s.writes.length,0);
 assert.ok(s.workers.every(w=>!w.report.selected&&w.guard.sent===0));
});

test('parallel dry run selects four independent seats but sends zero writes',async t=>{
 const s=await setup(t,{select:true});
 const result=await executeBatch(s.workers,s.batch,{...s,mode:'dry-run',deadlineMs:10000});
 assert.equal(result.status,'ready');assert.equal(s.writes.length,0);
 assert.deepEqual(s.workers.map(w=>w.report.candidate),seats);
 await Promise.all(s.workers.map(async w=>{
   const failed=w.page.waitForEvent('requestfailed',{predicate:req=>req.url().endsWith('/api/Study/StudyAreaBook')});
   await w.page.locator('.confirm').click();
   await failed;
 }));
 assert.equal(s.writes.length,0);assert.ok(s.workers.every(w=>w.guard.blocked===1));
});

test('HTTP 429 stops the batch with no booking or retry',async t=>{
 const s=await setup(t,{rateLimit:true});
 const result=await executeBatch(s.workers,s.batch,{...s,mode:'check',deadlineMs:10000});
 assert.equal(result.stopReason,'RATE_LIMITED');assert.equal(result.status,'stopped');assert.equal(s.writes.length,0);
});

test('expired session bouncing through login/CAS stops the batch as AUTH_EXPIRED',async t=>{
 const s=await setup(t);
 await s.refresh(s.workers[0]);assert.equal(s.batch.reason,null);
 await s.workers[1].page.goto(SITE.origin+'/h5/index.html#/pageVerify');
 assert.equal(s.batch.reason,'AUTH_EXPIRED');assert.equal(s.writes.length,0);
 for(const url of ['https://id.fudan.edu.cn/idp/authCenter/authenticate?x=1',SITE.origin+'/h5/index.html#/login',SITE.origin+'/h5/index.html#/cas/?cas=1'])
  assert.equal(isAuthUrl(url),true,url);
 for(const url of [SITE.origin+'/h5/index.html#/home?from=cas',SITE.origin+'/h5/index.html#/SeatScreening/1/studySelect?area=10','about:blank'])
  assert.equal(isAuthUrl(url),false,url);
});

function mockWorkers(){return seats.map(seat=>({seat,context:{close:async()=>{}},guard:{sent:0,blocked:0}}));}
test('authentication failure stops peers before submission',async()=>{
 const workers=mockWorkers(),batch=new BatchGate(seats),slow=deferred();
 const result=await executeBatch(workers,batch,{mode:'check',deadlineMs:1000,
  refresh:async w=>{if(w.seat==='039'){setTimeout(()=>slow.resolve(),20);throw new Stop('AUTH_EXPIRED','expired');}await slow.promise;},
  inspect:async()=>{throw new Error('must not inspect');}});
 assert.equal(result.stopReason,'AUTH_EXPIRED');assert.ok(result.results.every(r=>r.sent===0));
});
test('interrupt prevents pending workers from sending',async()=>{
 const controller=new AbortController();controller.abort();let refreshed=0;
 const workers=mockWorkers();
 const result=await executeBatch(workers,new BatchGate(seats),{mode:'check',signal:controller.signal,
  refresh:async()=>{refreshed++;},inspect:async()=>({})});
 assert.equal(refreshed,0);assert.equal(result.status,'stopped');assert.equal(result.stopReason,'INTERRUPTED');
 assert.ok(result.results.every(r=>r.sent===0));
});

const fastPoll={intervalMs:20,jitterMs:0,globalGapMs:15};
test('read-only room monitor keeps refreshing after availability, never selecting or writing',async t=>{
 const s=await setup(t,{singleSeat:true});
 const controller=new AbortController(),samples=[];
 const result=await executeBatch(s.workers,s.batch,{mode:'check',monitor:true,refresh:s.refresh,
  deadlineMs:8000,poll:fastPoll,signal:controller.signal,
  inspect:async w=>{
   const report=await inspectStudy(w.page,w.config,w.observer,'2026-11-09',{onAvailability:sample=>samples.push(sample)});
   assert.equal(report.selected,false);
   if(samples.length===2)controller.abort();
   return report;
  }});
 assert.equal(result.stopReason,'INTERRUPTED');assert.equal(s.writes.length,0);
 assert.equal(samples.length,2);assert.equal(samples[0].free,4);assert.equal(samples[0].total,4);
 assert.deepEqual(samples[0].available,seats);
});
test('unpublished period and disabled booking are polled until ready',async()=>{
 const w=mockWorkers()[0];let reads=0;
 const result=await executeBatch([w],new BatchGate([w.seat]),{mode:'check',poll:fastPoll,deadlineMs:1000,
  refresh:async()=>{reads++;},inspect:async()=>{
   if(reads===1)throw new Stop('PERIOD_UNAVAILABLE','not published');
   return {status:reads===2?'not_open':'ready',submitReady:reads>=3};
  }});
 assert.equal(result.status,'ready');assert.equal(reads,3);assert.equal(result.results[0].sent,0);
});

test('time spent rendering progress cannot shorten the gap between actual refresh starts',async t=>{
 t.mock.timers.enable({apis:['Date'],now:10000});
 const workers=mockWorkers().slice(0,2),batch=new BatchGate(workers.map(w=>w.seat)),starts=[];
 batch.pause=async ms=>{t.mock.timers.tick(Math.max(ms,0));};
 await executeBatch(workers,batch,{mode:'check',poll:{intervalMs:1,jitterMs:0,globalGapMs:15},deadlineMs:1000,
  onProgress:({refreshes})=>{if(refreshes===3)t.mock.timers.tick(12);},
  refresh:async w=>{w.reads=(w.reads||0)+1;if(w.reads>1)starts.push(Date.now());},
  inspect:async w=>({status:w.reads>1?'available':'full'})});
 assert.equal(starts.length,2);
 assert.ok(starts[1]-starts[0]>=15,JSON.stringify(starts));
});

test('repeat refreshes share a global rate limit and never overlap within a worker',async()=>{
 const workers=mockWorkers(),starts=[],active=new Set();let overlap=false;
 const result=await executeBatch(workers,new BatchGate(seats),{mode:'check',poll:fastPoll,deadlineMs:1000,
  refresh:async w=>{
   if(active.has(w.seat))overlap=true;active.add(w.seat);
   w.reads=(w.reads||0)+1;if(w.reads>1)starts.push(Date.now());
   await new Promise(r=>setTimeout(r,5));active.delete(w.seat);
  },inspect:async w=>({status:w.reads<3?'full':'available',submitReady:false})});
 assert.equal(overlap,false);assert.equal(result.status,'ready');assert.equal(starts.length,8);
 for(let i=1;i<starts.length;i++)assert.ok(starts[i]-starts[i-1]>=fastPoll.globalGapMs);
});

test('rate limiting during polling stops all further reads and submissions',async()=>{
 const w=mockWorkers()[0];let reads=0;
 const result=await executeBatch([w],new BatchGate([w.seat]),{mode:'check',poll:fastPoll,deadlineMs:1000,
  refresh:async()=>{if(++reads===2)throw new Stop('RATE_LIMITED','stop');},inspect:async()=>({status:'full'})});
 assert.equal(reads,2);assert.equal(result.stopReason,'RATE_LIMITED');assert.equal(result.results[0].sent,0);
});

test('full polling window expires without any write',async()=>{
 const w=mockWorkers()[0],batch=new BatchGate([w.seat]);
 const result=await executeBatch([w],batch,{mode:'check',poll:fastPoll,deadlineMs:120,
  refresh:async()=>{},inspect:async()=>({status:'allowed_full'})});
 assert.ok(result.results[0].refreshCount>=2);assert.equal(result.results[0].sent,0);
 assert.equal(result.status,'stopped');assert.equal(batch.waiters.size,0);
});

test('watch is explicit for read-only runs and polling configuration is bounded',()=>{
 assert.equal(parseMode(['--parallel','--watch']),'check');
 assert.equal(parseMode(['--parallel','--watch','--dry-run']),'dry-run');
 assert.throws(()=>parseMode(['--watch']));
 assert.throws(()=>parseMode(['--parallel','--continuous','--submit','--now']),{code:'READ_ONLY'});
 assert.equal(parseMode(['--parallel','--continuous','--check']),'check');
 assert.throws(()=>parseMode(['--continuous']));
 validatePolling(config);
 for(const values of [{poll_window_ms:30001},{poll_interval_ms:0},{poll_global_gap_ms:249},{poll_jitter_ms:-1}]){
  assert.throws(()=>validatePolling({...config,...values}));
 }
});

test('continuous polling survives the old thirty-second deadline and stops on user cancellation',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout']});
 const controller=new AbortController(),w=mockWorkers()[0],batch=new BatchGate([w.seat]);let reads=0;
 const running=executeBatch([w],batch,{mode:'check',deadlineMs:null,poll:fastPoll,signal:controller.signal,
  refresh:async()=>{reads++;},inspect:async()=>({status:'full'})});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(batch.deadline,Infinity);t.mock.timers.tick(31000);
 await new Promise(resolve=>setImmediate(resolve));
 assert.ok(reads>=2);assert.equal(batch.reason,null);
 controller.abort();const result=await running;assert.equal(result.stopReason,'INTERRUPTED');
});

test('browser polling dry run waits for delayed availability and sends zero writes',async t=>{
 const s=await setup(t,{releaseAfterMs:1200,select:true});
 const result=await executeBatch(s.workers,s.batch,{...s,mode:'dry-run',poll:{intervalMs:500,jitterMs:0,globalGapMs:250},deadlineMs:10000});
 assert.equal(result.status,'ready');assert.equal(s.writes.length,0);
 assert.ok(result.results.every(r=>r.refreshCount>=2&&r.sent===0));
});

test('Ctrl+C during polling waits cancels timers and never starts another refresh',async()=>{
 const controller=new AbortController(),batch=new BatchGate(['039']),w=mockWorkers()[0];let reads=0;
 const result=await executeBatch([w],batch,{mode:'check',signal:controller.signal,poll:{...fastPoll,intervalMs:5000},deadlineMs:1000,
  refresh:async()=>{reads++;},inspect:async()=>{setTimeout(()=>controller.abort(),20);return {status:'full'};}});
 assert.equal(reads,1);assert.equal(result.stopReason,'INTERRUPTED');assert.equal(batch.waiters.size,0);
});
