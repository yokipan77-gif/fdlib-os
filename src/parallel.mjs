// CLI: node src/book.mjs --parallel --check [--headless]
import fs from 'node:fs';
import path from 'node:path';
import {STUDY_READ_ONLY} from './catalog.mjs';
import {PATHS,SITE,loadConfig,readJson,targetDate,localTimestamp} from './config.mjs';
import {launchBrowser,launchSnapshotBrowser,openReservation,captureWorkerSession,restoreWorkerSession} from './browser.mjs';
import {observeStudy,installSubmissionGuard,enterStudy,openBoundStudy,inspectStudy,readCurrentStudy} from './flow.mjs';
import {Stop} from './policy.mjs';
import {BatchGate,executeBatch} from './parallel-batch.mjs';
import {roomKey,roomLabel} from './preferences.mjs';

// Explicit UIS accounts never read or overwrite the default user's disk session.
function storeSnapshot(account,snapshot){
  if(account)account.snapshot=snapshot;
  else fs.writeFileSync(PATHS.parallelSession,JSON.stringify(snapshot),'utf8');
}

// An expired token makes the site bounce through pageVerify/login/CAS and land on #/home,
// so the final URL alone cannot reveal that the session expired. Watch every navigation.
export const isAuthUrl=url=>/id\.fudan\.edu\.cn|#\/(login|cas|pageVerify)(?:[/?]|$)/.test(String(url));
function watchAuthBounce(page,onBounce){
  page.on('framenavigated',frame=>{if(frame===page.mainFrame()&&isAuthUrl(frame.url()))onBounce();});
}

export async function createWorkers(browser,snapshot,config,seats,batch,{configure=async()=>{}}={}){
  const contexts=[];
  const settled=await Promise.allSettled(seats.map(async seat=>{
    const context=await browser.newContext({storageState:snapshot.storageState,viewport:{width:1440,height:1000},
      locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
    contexts.push(context);
    await restoreWorkerSession(context,snapshot);await configure(context,seat);
    const guard=await installSubmissionGuard(context);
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

export async function prepareParallelSession(config,{log=console.log,signal,account=null}={}){
  let seed;
  const abort=()=>{void seed?.close().catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  try{
    signal?.throwIfAborted();
    seed=await launchBrowser({...config,headless:false},{isolated:Boolean(account)});
    signal?.throwIfAborted();
    await installSubmissionGuard(seed.context);
    const observer=observeStudy(seed.page);
    await openReservation(seed.page,{...config,headless:false},log,{account});
    const binding=await enterStudy(seed.page,config,observer);
    signal?.throwIfAborted();
    const snapshot={...await captureWorkerSession(seed.context,seed.page),binding,
      scope:roomKey(config),savedAt:new Date().toISOString()};
    storeSnapshot(account,snapshot);
    log('登录完成，已核验 '+roomLabel(config)+'。');
  }finally{signal?.removeEventListener('abort',abort);if(seed)await seed.close().catch(()=>{});}
}

export async function runParallel(args,mode,{signal,log:emit=console.log,setExitCode=true,settings,account=null,monitor=false,onAvailability,onProgress}={}){
  if(!['check','dry-run'].includes(mode)||args.includes('--submit'))throw new Stop('READ_ONLY',STUDY_READ_ONLY);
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
    const config=settings?{...settings}:loadConfig(),continuous=args.includes('--continuous');
    const polling=args.includes('--watch')||continuous;
    const seatArg=args.find(a=>a.startsWith('--seat='));
    if(monitor&&mode!=='check')throw new Stop('INVALID_MODE','余量监测仅支持只读模式。');
    const seats=(seatArg?[seatArg.slice(7)]:config.seat_priority).slice(0,monitor?1:config.parallel_workers);
    if(monitor)config.poll_interval_ms=Math.max(5000,config.poll_interval_ms);
    if(args.includes('--headless'))config.headless=true;
    const target=targetDate(config);
    record.seats=seats;record.headless=Boolean(config.headless);record.target=target;
    record.workerCount=seats.length;
    record.polling=polling;record.continuous=continuous;record.pollWindowMs=continuous?null:config.poll_window_ms;
    record.poll=polling?{intervalMs:config.poll_interval_ms,jitterMs:config.poll_jitter_ms,globalGapMs:config.poll_global_gap_ms}:null;
    log(mode==='check'?(monitor?'正在监测区域余量，只查询，不选座。':'正在只读检查登录和目标座位。'):
      seats.join(' / ')+' · '+seats.length+' 路并发演练，不提交。');
    let snapshot,binding;
    if(config.headless){
      try{snapshot=account?account.snapshot:readJson(PATHS.parallelSession);}catch{throw new Stop('SESSION_REQUIRED','请先运行 node src/book.mjs --parallel --check 保存完整登录态，再使用 --headless。');}
      if(snapshot?.scope!==roomKey(config)||!snapshot.sessionStorage?.token)
        throw new Stop('SESSION_REQUIRED','并发登录态不完整，请先运行不带 --headless 的并发检查。');
      binding=snapshot.binding;
      seed=await launchSnapshotBrowser(config,snapshot);
      watchAuthBounce(seed.page,()=>{authBounce=true;});
      signal?.throwIfAborted();
      await installSubmissionGuard(seed.context);
      await openBoundStudy(seed.page,config,observeStudy(seed.page),binding,target);
    }else{
      seed=await launchBrowser(config,{isolated:Boolean(account)});
      signal?.throwIfAborted();
      await installSubmissionGuard(seed.context);
      const observer=observeStudy(seed.page);
      await openReservation(seed.page,config,log,{account});
      binding=await enterStudy(seed.page,config,observer);
    }
    snapshot={...await captureWorkerSession(seed.context,seed.page),binding,
      scope:roomKey(config),savedAt:new Date().toISOString()};
    storeSnapshot(account,snapshot);
    batch=new BatchGate(seats);
    workers=await createWorkers(seed.context.browser(),snapshot,config,seats,batch);
    signal?.throwIfAborted();
    const refresh=worker=>openBoundStudy(worker.page,worker.config,worker.observer,binding,target);
    const prepared=await Promise.allSettled(workers.map(refresh));
    if(prepared.some(r=>r.status==='rejected')||batch.reason)throw new Stop('PREPARE_FAILED','至少一路未能通过房间数据校验，整批停止。');
    log(workers.length+' 路已核验 '+roomLabel(config)+'。');
    record.triggeredAt=new Date().toISOString();
    if(polling)log('持续查询已启用：每路完成后间隔至少 '+config.poll_interval_ms+'ms；后续刷新全局间隔至少 '+config.poll_global_gap_ms+'ms；'+(continuous?'立即执行，无自动截止时间。':'窗口 '+config.poll_window_ms/1000+' 秒。'));
    signal?.throwIfAborted();
    Object.assign(record,await executeBatch(workers,batch,{mode,refresh,deadlineMs:record.pollWindowMs,signal,
      poll:record.poll,monitor,liveDisplay:Boolean(onAvailability),onProgress,
      log,
      inspect:async worker=>{
        try{
          return await inspectStudy(worker.page,worker.config,worker.observer,target,{
            select:mode==='dry-run',onAvailability:sample=>{
              if(!batch.reason&&!signal?.aborted)onAvailability?.(sample);
            },
          });
        }catch(error){
          if(error.code==='PERIOD_UNAVAILABLE'&&!batch.reason)onAvailability?.({observedAt:Date.now(),pending:true});
          throw error;
        }
      },
    }));
    if(record.stopReason==='AUTH_EXPIRED'){record.needsLogin=true;log('登录态已失效，已停止刷新。');}
    if(record.stopReason==='RATE_LIMITED')log('网站限流，已停止刷新，请稍后再试。');
    if(mode==='check'&&!monitor&&!polling&&!batch.reason&&!signal?.aborted){
      record.currentBooking=await readCurrentStudy(seed.page,config,target).catch(()=>null);
      const current=record.currentBooking;
      if(current)log('官网当前预约已核实：'+roomLabel(config)+' · '+current.seat+' · '+current.start+' 至 '+current.end+'。');
      else if(!signal?.aborted)log('未从首页核实本区域的当前预约，详情请查看研习座位预约记录。');
    }
    const labels={available:'有余量',full:'已满',allowed_full:'当前不可用',ready:'演练就绪',not_open:'暂未开放',cancelled:'已停止'};
    if(!monitor)for(const result of record.results)log(result.seat+'  '+(labels[result.status]??result.status)+' · 刷新 '+result.refreshCount+' 次 · 提交 '+result.sent+' 次');
    if(record.stopReason==='DEADLINE')log('查询窗口已结束，停止刷新。');
    if(setExitCode&&record.status==='stopped')process.exitCode=1;
  }catch(error){
    record.status=signal?.aborted?'INTERRUPTED':error.code||'ERROR';
    record.stopReason=batch?.reason||record.status;
    record.needsLogin=record.stopReason!=='RATE_LIMITED'&&(error.code==='SESSION_REQUIRED'||error.code==='AUTH_EXPIRED'||batch?.reason==='AUTH_EXPIRED'||
      Boolean(record.headless&&authBounce)||Boolean(record.headless&&seed&&!seed.page.isClosed()&&isAuthUrl(seed.page.url())));
    record.message=signal?.aborted?'任务已停止。':
      record.stopReason==='RATE_LIMITED'?'网站限流，已停止刷新，请稍后再试。':
      record.needsLogin?'登录态已失效，需要重新登录。':
      error instanceof Stop?error.message:'并发准备或页面校验失败。请检查登录态和网络。';
    log(record.message);if(setExitCode)process.exitCode=1;
  }finally{
    signal?.removeEventListener('abort',abort);
    record.submitted=workers.reduce((sum,w)=>sum+w.guard.sent,0);
    await Promise.allSettled(workers.map(w=>w.context.close()));
    if(seed)await seed.close().catch(()=>{});
    record.finishedAt=new Date().toISOString();
    fs.writeFileSync(path.join(PATHS.logs,'latest-parallel.json'),JSON.stringify(record,null,2),'utf8');
    fs.writeFileSync(path.join(PATHS.logs,'run-parallel-'+localTimestamp()+'.json'),JSON.stringify(record,null,2),'utf8');
    log('并发结束；预约请求共 '+record.submitted+' 次。报告：logs/latest-parallel.json。');
  }
  return record;
}
