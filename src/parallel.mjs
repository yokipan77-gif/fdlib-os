// CLI: node src/book.mjs --parallel --check [--headless]
import fs from 'node:fs';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {PATHS,SITE,loadConfig,readJson,targetDate,scheduledRelease,localTimestamp} from './config.mjs';
import {launchBrowser,launchSnapshotBrowser,openReservation,captureWorkerSession,restoreWorkerSession,screenshot} from './browser.mjs';
import {observeStudy,installSubmissionGuard,enterStudy,openBoundStudy,inspectStudy,submitOnce} from './flow.mjs';
import {Stop} from './policy.mjs';
import {BatchGate,executeBatch} from './parallel-batch.mjs';

// An expired token makes the site bounce through pageVerify/login/CAS and land on #/home,
// so the final URL alone cannot reveal that the session expired. Watch every navigation.
export const isAuthUrl=url=>/id\.fudan\.edu\.cn|#\/(login|cas|pageVerify)(?:[/?]|$)/.test(String(url));
function watchAuthBounce(page,onBounce){
  page.on('framenavigated',frame=>{if(frame===page.mainFrame()&&isAuthUrl(frame.url()))onBounce();});
}

export async function createWorkers(browser,snapshot,config,seats,batch,{submit=false,configure=async()=>{}}={}){
  const contexts=[];
  const settled=await Promise.allSettled(seats.map(async seat=>{
    const context=await browser.newContext({storageState:snapshot.storageState,viewport:{width:1440,height:1000},
      locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
    contexts.push(context);
    await restoreWorkerSession(context,snapshot);await configure(context,seat);
    const guard=await installSubmissionGuard(context,{submit,batch,seat});
    const page=await context.newPage();
    page.setDefaultTimeout(config.page_timeout_ms);page.setDefaultNavigationTimeout(config.page_timeout_ms);
    page.on('response',response=>{
      if(new URL(response.url()).origin!==SITE.origin)return;
      if(response.status()===429)batch.stop('RATE_LIMITED');
      if([401,403].includes(response.status()))batch.stop('AUTH_EXPIRED');
    });
    watchAuthBounce(page,()=>batch.stop('AUTH_EXPIRED'));
    return {seat,context,page,guard,observer:observeStudy(page),config:{...config,seat_priority:[seat]}};
  }));
  if(settled.some(r=>r.status==='rejected')){
    await Promise.allSettled(contexts.map(context=>context.close()));
    throw new Stop('PREPARE_FAILED','并发上下文创建失败，未提交预约。');
  }
  return settled.map(r=>r.value);
}

export async function waitForRelease(timestamp,alive=()=>true){
  const deadline=performance.now()+Math.max(0,timestamp-Date.now());
  while(performance.now()<deadline){
    if(!alive())throw new Stop('PREPARE_FAILED','等待期间浏览器关闭或登录失效，已停止。');
    await new Promise(resolve=>setTimeout(resolve,Math.min(500,Math.max(1,deadline-performance.now()))));
  }
}

export async function prepareParallelSession(config,{log=console.log,signal}={}){
  let seed;
  const abort=()=>{void seed?.close().catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  try{
    signal?.throwIfAborted();
    seed=await launchBrowser({...config,headless:false});
    signal?.throwIfAborted();
    await installSubmissionGuard(seed.context);
    const observer=observeStudy(seed.page);
    await openReservation(seed.page,{...config,headless:false},log);
    const binding=await enterStudy(seed.page,config,observer);
    signal?.throwIfAborted();
    const snapshot={...await captureWorkerSession(seed.context,seed.page),binding,
      scope:[config.building,config.floor,config.area].join('|'),savedAt:new Date().toISOString()};
    fs.writeFileSync(PATHS.parallelSession,JSON.stringify(snapshot),'utf8');
    log('登录态已准备完成，四路任务将使用无头浏览器。');
  }finally{signal?.removeEventListener('abort',abort);if(seed)await seed.close().catch(()=>{});}
}

export async function runParallel(args,mode,{signal,log:emit=console.log,setExitCode=true}={}){
  fs.mkdirSync(PATHS.logs,{recursive:true});
  const record={version:3,mode,startedAt:new Date().toISOString(),submitted:0,status:'starting'};
  const log=message=>{const line='['+new Date().toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'] '+message;
    emit(line);fs.appendFileSync(path.join(PATHS.logs,'booking.log'),line+'\n','utf8');};
  let seed,workers=[],batch,authBounce=false;
  const abort=()=>{
    batch?.stop('INTERRUPTED');
    for(const worker of workers)void worker.context.close().catch(()=>{});
    void seed?.close().catch(()=>{});
  };
  signal?.addEventListener('abort',abort,{once:true});
  try{
    signal?.throwIfAborted();
    const config=loadConfig(),continuous=args.includes('--continuous');
    const scheduled=mode==='submit'&&!args.includes('--now')&&!continuous;
    const polling=mode==='submit'||args.includes('--watch')||continuous;
    const seatArg=args.find(a=>a.startsWith('--seat='));
    const seats=(seatArg?[seatArg.slice(7)]:config.seat_priority).slice(0,config.parallel_workers);
    if(args.includes('--headless'))config.headless=true;
    const release=scheduled?scheduledRelease(config):null,target=targetDate(config);
    if(scheduled&&config.target_date!=='today')throw new Stop('FIXED_DATE','定时并发要求 target_date 为 today。');
    record.seats=seats;record.headless=Boolean(config.headless);record.target=target;
    record.polling=polling;record.continuous=continuous;record.pollWindowMs=continuous?null:config.poll_window_ms;
    record.poll=polling?{intervalMs:config.poll_interval_ms,jitterMs:config.poll_jitter_ms,globalGapMs:config.poll_global_gap_ms}:null;
    log('并发 '+seats.length+' 路：'+seats.join(' / ')+'；模式 '+mode+'；'+(continuous?'每次尝试仅提交一次，明确拒绝后退避重查。':'每座位最多提交一次。'));
    let snapshot,binding;
    if(config.headless){
      try{snapshot=readJson(PATHS.parallelSession);}catch{throw new Stop('SESSION_REQUIRED','请先运行 node src/book.mjs --parallel --check 保存完整登录态，再使用 --headless。');}
      if(snapshot.scope!==[config.building,config.floor,config.area].join('|')||!snapshot.sessionStorage?.token)
        throw new Stop('SESSION_REQUIRED','并发登录态不完整，请先运行不带 --headless 的并发检查。');
      binding=snapshot.binding;
      seed=await launchSnapshotBrowser(config,snapshot);
      watchAuthBounce(seed.page,()=>{authBounce=true;});
      signal?.throwIfAborted();
      await installSubmissionGuard(seed.context);
      await openBoundStudy(seed.page,config,observeStudy(seed.page),binding,target);
    }else{
      seed=await launchBrowser(config);
      signal?.throwIfAborted();
      await installSubmissionGuard(seed.context);
      const observer=observeStudy(seed.page);
      await openReservation(seed.page,config,log);
      binding=await enterStudy(seed.page,config,observer);
    }
    snapshot={...await captureWorkerSession(seed.context,seed.page),binding,
      scope:[config.building,config.floor,config.area].join('|'),savedAt:new Date().toISOString()};
    fs.writeFileSync(PATHS.parallelSession,JSON.stringify(snapshot),'utf8');
    batch=new BatchGate(seats);
    workers=await createWorkers(seed.context.browser(),snapshot,config,seats,batch,{submit:mode==='submit'});
    signal?.throwIfAborted();
    const refresh=worker=>openBoundStudy(worker.page,worker.config,worker.observer,binding,target);
    // Warm every context before releasing any write; all failures are settled before cleanup.
    const prepared=await Promise.allSettled(workers.map(refresh));
    if(prepared.some(r=>r.status==='rejected')||batch.reason)throw new Stop('PREPARE_FAILED','至少一路未能通过房间数据校验；整批停止，未提交预约。');
    log(seats.length+' 路登录及203房间数据已核验。');
    if(scheduled){
      log('等待北京时间 '+config.release_time+'；到点同时刷新并各自校验提交。');
      await waitForRelease(release.getTime(),()=>!signal?.aborted&&!batch.reason&&workers.every(w=>!w.page.isClosed()));
      scheduledRelease(config);
      if(Date.now()-release.getTime()>=config.poll_window_ms)throw new Stop('MISSED_RELEASE','准备工作已超过开放后的查询窗口，停止本次预约。');
    }
    record.triggeredAt=new Date().toISOString();
    const remaining=continuous?null:scheduled?config.poll_window_ms-Math.max(0,Date.now()-release.getTime()):config.poll_window_ms;
    if(polling)log('持续查询已启用：每路完成后间隔至少 '+config.poll_interval_ms+'ms；后续刷新全局间隔至少 '+config.poll_global_gap_ms+'ms；'+(continuous?'立即执行，无自动截止时间。':'窗口 '+config.poll_window_ms/1000+' 秒。'));
    signal?.throwIfAborted();
    Object.assign(record,await executeBatch(workers,batch,{mode,refresh,deadlineMs:remaining,signal,
      poll:record.poll,retryRejected:continuous,
      notBefore:release?.getTime()??Date.now(),log,
      inspect:worker=>inspectStudy(worker.page,worker.config,worker.observer,target,{select:mode!=='check'}),
      submit:(worker,report)=>submitOnce(worker.page,worker.config,report,worker.guard,{timeout:Math.min(remaining??Infinity,config.page_timeout_ms)}),
    }));
    if(record.stopReason==='AUTH_EXPIRED'){record.needsLogin=true;log('登录态已失效，已停止刷新。');}
    for(const result of record.results)log(result.seat+'：'+result.status+'；刷新 '+result.refreshCount+' 次；预约请求 '+result.sent+' 次。');
    if(record.stopReason==='DEADLINE')log('查询窗口已结束，停止刷新；已发送的预约请求以返回结果或预约记录为准。');
    if(record.needsReview)log('存在多个成功或未确认结果，请核对预约记录；程序不会继续重试或自动取消预约。');
    if(setExitCode&&(record.status==='stopped'||record.needsReview||record.results.some(r=>r.status==='ERROR')))process.exitCode=1;
    if(setExitCode&&mode==='submit'&&record.status!=='success')process.exitCode=1;
    const winner=workers.find(w=>record.winners.includes(w.seat));
    if(winner)record.screenshot=await screenshot(winner.page,'parallel-success');
  }catch(error){
    record.status=signal?.aborted?'INTERRUPTED':error.code||'ERROR';
    record.needsLogin=error.code==='SESSION_REQUIRED'||error.code==='AUTH_EXPIRED'||batch?.reason==='AUTH_EXPIRED'||
      Boolean(record.headless&&authBounce)||Boolean(record.headless&&seed&&!seed.page.isClosed()&&isAuthUrl(seed.page.url()));
    record.message=signal?.aborted?'任务已停止；已发送的请求仍须以服务器结果为准。':
      record.needsLogin?'登录态已失效，需要重新登录。':
      error instanceof Stop?error.message:'并发准备或页面校验失败；未确认的结果不能当作成功。请检查登录态和网络。';
    log(record.message);if(setExitCode)process.exitCode=1;
  }finally{
    signal?.removeEventListener('abort',abort);
    if(batch)batch.opened=false;
    record.submitted=workers.reduce((sum,w)=>sum+(w.guard.totalSent??w.guard.sent),0);
    await Promise.allSettled(workers.map(w=>w.context.close()));
    if(seed)await seed.close().catch(()=>{});
    record.finishedAt=new Date().toISOString();
    fs.writeFileSync(path.join(PATHS.logs,'latest-parallel.json'),JSON.stringify(record,null,2),'utf8');
    fs.writeFileSync(path.join(PATHS.logs,'run-parallel-'+localTimestamp()+'.json'),JSON.stringify(record,null,2),'utf8');
    log('并发结束；预约请求共 '+record.submitted+' 次。报告：logs/latest-parallel.json。');
  }
  return record;
}
