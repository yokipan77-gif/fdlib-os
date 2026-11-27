import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {browserPath} from '../src/browser.mjs';
import {loadConfig,SITE,validatePolling} from '../src/config.mjs';
import {parseMode} from '../src/book.mjs';
import {Stop} from '../src/policy.mjs';
import {openBoundStudy,inspectStudy,submitOnce} from '../src/flow.mjs';
import {createWorkers,waitForRelease,isAuthUrl} from '../src/parallel.mjs';
import {BatchGate,executeBatch,summarize} from '../src/parallel-batch.mjs';

const seats=['039','037','038','040'];
const config={...loadConfig(),page_timeout_ms:8000};
const fixture=fs.readFileSync(new URL('./fixtures/study.html',import.meta.url),'utf8');
let browser;
before(async()=>{browser=await chromium.launch({executablePath:browserPath(),headless:true,args:['--no-proxy-server']});});
after(async()=>{await browser?.close();});
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}

test('batch blocks early, late, duplicate and stopped writes',()=>{
 const b=new BatchGate(seats),body={space:'1',begdate:'2026-11-23',enddate:'2026-11-29'};
 assert.equal(b.admit('039',body,100),false);
 b.begin(100,200);
 assert.equal(b.admit('039',body,99),false);
 assert.equal(b.admit('039',body,100),true);
 assert.equal(b.admit('039',{...body,space:2},101),false);
 assert.equal(b.admit('037',body,101),false);
 assert.equal(b.admit('038',{...body,space:3},200),false);
 b.stop('SUCCESS');assert.equal(b.admit('040',{...body,space:4},150),false);
 assert.throws(()=>new BatchGate(['038','038']));
 assert.throws(()=>new BatchGate(['1','2','3','4','5','6']));
});

async function setup(t,{doubleSubmit=false,allSucceed=false,rateLimit=false,submit:allowSubmit=true,releaseAfterMs=0,singleSeat=false,rejectFirst=false}={}){
 const batch=new BatchGate(seats),arrived=deferred(),writes=[],detailTimes=[];
 const candidates=singleSeat?[seats[0]]:seats;
 let firstDetailAt;
 const snapshot={storageState:{cookies:[],origins:[{origin:SITE.origin,localStorage:[{name:'bootstrap',value:'offline-config'}]}]},
   sessionStorage:{token:'offline-token',pageConfig:'offline-config'}};
 const workers=await createWorkers(browser,snapshot,config,candidates,batch,{submit:allowSubmit,configure:async(context,seat)=>{
  await context.addInitScript(opt=>{window.fixtureOptions=opt;},{doubleSubmit});
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.pathname==='/h5/index.html')return route.fulfill({contentType:'text/html; charset=utf-8',body:fixture});
   if(u.pathname==='/api/Study/StudyAreaDetail'){
    const now=Date.now();firstDetailAt??=now;detailTimes.push(now);
    return route.fulfill({status:rateLimit?429:200,json:{code:1,
     areainfo:{nameMerge:'理科馆-二层-研习空间(203)'},data:seats.map((name,i)=>({id:100+i,name,status:now-firstDetailAt>=releaseAfterMs?1:2,in_label:1}))}});
   }
   if(u.pathname==='/api/Study/StudyAreaBook'){
    writes.push({seat,body:route.request().postDataJSON()});
    if(writes.length>=candidates.length)arrived.resolve();
    // A serial implementation cannot complete this barrier.
    await arrived.promise;
    return route.fulfill({json:{code:rejectFirst&&writes.length===1?0:allSucceed||seat==='039'?1:0,msg:'offline result'}});
   }
   return route.fulfill({status:404,body:'offline only'});
  });
 }});
 t.after(async()=>{arrived.resolve();await Promise.allSettled(workers.map(w=>w.context.close()));});
 const refresh=w=>openBoundStudy(w.page,w.config,w.observer,{area:'10'},'2026-11-09');
 const inspect=w=>inspectStudy(w.page,w.config,w.observer,'2026-11-09',{select:true});
 const submit=(w,r)=>submitOnce(w.page,w.config,r,w.guard,{timeout:5000});
 return {workers,batch,writes,refresh,inspect,submit,detailTimes};
}

test('four isolated contexts in one browser send distinct requests before any response, once each',async t=>{
 const s=await setup(t,{doubleSubmit:true});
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
 const result=await executeBatch(s.workers,s.batch,{...s,mode:'submit',deadlineMs:10000});
 assert.equal(result.status,'success');assert.deepEqual(result.winners,['039']);
 assert.equal(s.writes.length,4);assert.equal(new Set(s.writes.map(w=>w.body.space)).size,4);
 assert.ok(s.writes.every(w=>w.body.begdate==='2026-11-09'&&w.body.enddate==='2026-11-15'));
 assert.ok(s.workers.every(w=>w.guard.sent===1&&w.guard.blocked===1));
});

test('parallel dry run selects four independent seats but sends zero writes',async t=>{
 const s=await setup(t,{submit:false});
 const result=await executeBatch(s.workers,s.batch,{...s,mode:'dry-run',deadlineMs:10000});
 assert.equal(result.status,'ready');assert.equal(s.writes.length,0);
 assert.deepEqual(s.workers.map(w=>w.report.candidate),seats);
 s.batch.begin(Date.now(),Date.now()+1000);
 for(const w of s.workers){w.guard.armed=true;w.guard.expected=w.report.expected;}
 await Promise.all(s.workers.map(w=>w.page.locator('.confirm').click()));
 await Promise.all(s.workers.map(w=>w.page.waitForTimeout(50)));
 assert.equal(s.writes.length,0);assert.ok(s.workers.every(w=>w.guard.blocked===1));
});

test('multiple in-flight successes are reported for review instead of assuming single booking',async t=>{
 const s=await setup(t,{allSucceed:true});
 const result=await executeBatch(s.workers,s.batch,{...s,mode:'submit',deadlineMs:10000});
 assert.equal(result.status,'needs_review');assert.equal(result.winners.length,4);
 assert.equal(s.writes.length,4);
});

test('HTTP 429 stops the batch with no booking or retry',async t=>{
 const s=await setup(t,{rateLimit:true});
 const result=await executeBatch(s.workers,s.batch,{...s,mode:'submit',deadlineMs:10000});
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
test('first success prevents slower workers from submitting, without cancelling in-flight results',async()=>{
 const workers=mockWorkers(),batch=new BatchGate(seats),slow=deferred(),submitted=[];
 const result=await executeBatch(workers,batch,{mode:'submit',deadlineMs:1000,
  refresh:async w=>{if(w.seat!=='039')await slow.promise;},inspect:async()=>({status:'ready',submitReady:true}),
  submit:async w=>{submitted.push(w.seat);w.guard.sent=1;return {status:'success'};},log:()=>slow.resolve()});
 assert.deepEqual(submitted,['039']);assert.equal(result.status,'success');
 assert.equal(result.results.filter(r=>r.status==='cancelled').length,3);
});
test('authentication failure stops peers before submission',async()=>{
 const workers=mockWorkers(),batch=new BatchGate(seats),slow=deferred();
 const result=await executeBatch(workers,batch,{mode:'submit',deadlineMs:1000,
  refresh:async w=>{if(w.seat==='039'){setTimeout(()=>slow.resolve(),20);throw new Stop('AUTH_EXPIRED','expired');}await slow.promise;},
  inspect:async()=>{throw new Error('must not inspect');},submit:async()=>{throw new Error('must not submit');}});
 assert.equal(result.stopReason,'AUTH_EXPIRED');assert.ok(result.results.every(r=>r.sent===0));
});
test('a success plus an unanswered sent request still needs review',()=>{
 assert.equal(summarize([{seat:'039',status:'success',sent:1},{seat:'038',status:'RESULT_UNKNOWN',sent:1}]).status,'needs_review');
});
test('deadline closes stuck contexts and does not retry an uncertain write',async()=>{
 const pending=deferred(),worker={seat:'038',guard:{sent:0,blocked:0},context:{close:async()=>pending.reject(new Error('closed'))}};
 const result=await executeBatch([worker],new BatchGate(['038']),{mode:'submit',deadlineMs:50,
  refresh:async()=>{},inspect:async()=>({status:'ready',submitReady:true}),submit:async()=>{worker.guard.sent=1;return pending.promise;}});
 assert.equal(result.status,'needs_review');assert.equal(result.results[0].status,'RESULT_UNKNOWN');
});
test('release wait does not return before the target',async()=>{
 const target=Date.now()+30;await waitForRelease(target);assert.ok(Date.now()>=target);
});
test('interrupt prevents pending workers from sending',async()=>{
 const controller=new AbortController();controller.abort();let refreshed=0;
 const workers=mockWorkers();
 const result=await executeBatch(workers,new BatchGate(seats),{mode:'submit',signal:controller.signal,
  refresh:async()=>{refreshed++;},inspect:async()=>({}),submit:async()=>({status:'success'})});
 assert.equal(refreshed,0);assert.equal(result.status,'stopped');assert.equal(result.stopReason,'INTERRUPTED');
 assert.ok(result.results.every(r=>r.sent===0));
});

const fastPoll={intervalMs:20,jitterMs:0,globalGapMs:15};
test('delayed release after three seconds is found by four browser workers without duplicate bookings',async t=>{
 const s=await setup(t,{releaseAfterMs:3000});
 const result=await executeBatch(s.workers,s.batch,{...s,mode:'submit',poll:{intervalMs:500,jitterMs:0,globalGapMs:250},deadlineMs:15000});
 assert.equal(result.status,'success');assert.equal(s.writes.length,4);
 assert.ok(result.results.every(r=>r.refreshCount>=2&&r.sent===1));
 assert.ok(s.detailTimes.at(-1)-s.detailTimes[0]>=3000);
});

test('unpublished period and disabled booking are polled until ready',async()=>{
 const w=mockWorkers()[0];let reads=0,submits=0;
 const result=await executeBatch([w],new BatchGate([w.seat]),{mode:'submit',poll:fastPoll,deadlineMs:1000,
  refresh:async()=>{reads++;},inspect:async()=>{
   if(reads===1)throw new Stop('PERIOD_UNAVAILABLE','not published');
   return {status:reads===2?'not_open':'ready',submitReady:reads>=3};
  },submit:async()=>{submits++;w.guard.sent++;return {status:'success'};}});
 assert.equal(result.status,'success');assert.equal(reads,3);assert.equal(submits,1);
});

test('repeat refreshes share a global rate limit and never overlap within a worker',async()=>{
 const workers=mockWorkers(),starts=[],active=new Set();let overlap=false;
 const result=await executeBatch(workers,new BatchGate(seats),{mode:'check',poll:fastPoll,deadlineMs:1000,
  refresh:async w=>{
   if(active.has(w.seat))overlap=true;active.add(w.seat);
   w.reads=(w.reads||0)+1;if(w.reads>1)starts.push(Date.now());
   await new Promise(r=>setTimeout(r,5));active.delete(w.seat);
  },inspect:async w=>({status:w.reads<3?'full':'available',submitReady:false}),
  submit:async()=>assert.fail('check cannot submit')});
 assert.equal(overlap,false);assert.equal(result.status,'ready');assert.equal(starts.length,8);
 for(let i=1;i<starts.length;i++)assert.ok(starts[i]-starts[i-1]>=fastPoll.globalGapMs);
});

test('success interrupts peer polling waits immediately',async()=>{
 const workers=mockWorkers(),batch=new BatchGate(seats);let submitted=0;
 const result=await executeBatch(workers,batch,{mode:'submit',poll:{...fastPoll,intervalMs:5000},deadlineMs:3000,
  refresh:async()=>{},inspect:async w=>({status:w.seat==='039'?'ready':'full',submitReady:w.seat==='039'}),
  submit:async w=>{await new Promise(r=>setTimeout(r,20));w.guard.sent++;submitted++;return {status:'success'};}});
 assert.equal(result.status,'success');assert.equal(submitted,1);
 assert.ok(result.results.every(r=>r.refreshCount===1));assert.equal(batch.waiters.size,0);
});

test('rate limiting during polling stops all further reads and submissions',async()=>{
 const w=mockWorkers()[0];let reads=0;
 const result=await executeBatch([w],new BatchGate([w.seat]),{mode:'submit',poll:fastPoll,deadlineMs:1000,
  refresh:async()=>{if(++reads===2)throw new Stop('RATE_LIMITED','stop');},inspect:async()=>({status:'full'}),
  submit:async()=>assert.fail('must not submit')});
 assert.equal(reads,2);assert.equal(result.stopReason,'RATE_LIMITED');assert.equal(result.results[0].sent,0);
});

test('full polling window expires without any write',async()=>{
 const w=mockWorkers()[0],batch=new BatchGate([w.seat]);
 const result=await executeBatch([w],batch,{mode:'submit',poll:fastPoll,deadlineMs:120,
  refresh:async()=>{},inspect:async()=>({status:'allowed_full'}),submit:async()=>assert.fail('no available seat')});
 assert.ok(result.results[0].refreshCount>=2);assert.equal(result.results[0].sent,0);
 assert.equal(result.status,'stopped');assert.equal(batch.waiters.size,0);
});

test('explicit rejection after submission is never retried by polling',async()=>{
 const w=mockWorkers()[0];let reads=0;
 const result=await executeBatch([w],new BatchGate([w.seat]),{mode:'submit',poll:fastPoll,deadlineMs:1000,
  refresh:async()=>{reads++;},inspect:async()=>({status:'ready',submitReady:true}),
  submit:async()=>{w.guard.sent++;return {status:'failed'};}});
 assert.equal(reads,1);assert.equal(result.results[0].sent,1);assert.equal(result.status,'no_success');
});

test('watch is explicit for read-only runs and polling configuration is bounded',()=>{
 assert.equal(parseMode(['--parallel','--watch']),'check');
 assert.equal(parseMode(['--parallel','--watch','--dry-run']),'dry-run');
 assert.throws(()=>parseMode(['--watch']));
 assert.equal(parseMode(['--parallel','--continuous','--submit','--now']),'submit');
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
 const running=executeBatch([w],batch,{mode:'submit',deadlineMs:null,poll:fastPoll,signal:controller.signal,
  refresh:async()=>{reads++;},inspect:async()=>({status:'full'}),submit:async()=>assert.fail('full')});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(batch.deadline,Infinity);t.mock.timers.tick(31000);
 await new Promise(resolve=>setImmediate(resolve));
 assert.ok(reads>=2);assert.equal(batch.reason,null);
 controller.abort();const result=await running;assert.equal(result.stopReason,'INTERRUPTED');
});

test('continuous browser flow refreshes after confirmed rejection and later reports success with total writes',async t=>{
 const s=await setup(t,{singleSeat:true,rejectFirst:true,doubleSubmit:true});
 const result=await executeBatch(s.workers,s.batch,{...s,mode:'submit',deadlineMs:null,poll:fastPoll,retryRejected:true});
 assert.equal(result.status,'success');assert.equal(result.results[0].rejectedCount,1);
 assert.equal(result.results[0].sent,2);assert.equal(s.writes.length,2);
 assert.equal(s.workers[0].guard.totalSent,2);assert.equal(s.workers[0].guard.blocked,2);
});

test('continuous mode never retries an unconfirmed sent request',async()=>{
 const w=mockWorkers()[0];let submits=0;
 const result=await executeBatch([w],new BatchGate([w.seat]),{mode:'submit',deadlineMs:null,poll:fastPoll,retryRejected:true,
  refresh:async()=>{},inspect:async()=>({status:'ready',submitReady:true}),submit:async()=>{
   submits++;w.guard.sent=1;throw new Stop('RESULT_UNKNOWN','no definitive result');
  }});
 assert.equal(result.status,'needs_review');assert.equal(submits,1);assert.equal(result.stopReason,'RESULT_UNKNOWN');
});

test('browser polling dry run waits for delayed availability and sends zero writes',async t=>{
 const s=await setup(t,{releaseAfterMs:1200,submit:false});
 const result=await executeBatch(s.workers,s.batch,{...s,mode:'dry-run',poll:{intervalMs:500,jitterMs:0,globalGapMs:250},deadlineMs:10000});
 assert.equal(result.status,'ready');assert.equal(s.writes.length,0);
 assert.ok(result.results.every(r=>r.refreshCount>=2&&r.sent===0));
});

test('Ctrl+C during polling waits cancels timers and never starts another refresh',async()=>{
 const controller=new AbortController(),batch=new BatchGate(['039']),w=mockWorkers()[0];let reads=0;
 const result=await executeBatch([w],batch,{mode:'submit',signal:controller.signal,poll:{...fastPoll,intervalMs:5000},deadlineMs:1000,
  refresh:async()=>{reads++;},inspect:async()=>{setTimeout(()=>controller.abort(),20);return {status:'full'};},
  submit:async()=>assert.fail('must not submit')});
 assert.equal(reads,1);assert.equal(result.stopReason,'INTERRUPTED');assert.equal(batch.waiters.size,0);
});
