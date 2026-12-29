import {setTimeout as sleep} from 'node:timers/promises';
import {PATHS,SITE,readJson,targetDate} from './config.mjs';
import {MEDICAL,findRoom,isMedical,releaseAt,beijingMinute,checkDay} from './catalog.mjs';
import {roomKey,seatList} from './preferences.mjs';
import {Stop} from './policy.mjs';
import {launchBrowser,launchSnapshotBrowser,loadCredentials,tryAutoLogin,openReservation,captureWorkerSession} from './browser.mjs';
import {installSubmissionGuard,observeStudy,openBoundStudy,inspectStudy,readCurrentStudy,submitOnce} from './flow.mjs';
import {guardDaily,readDaily,selectDaily,submitDaily} from './daily.mjs';
import {isAuthUrl,prepareParallelSession} from './parallel.mjs';

const defaults=new Map();
function snapshotFor(settings,account){
  if(account)return account.snapshot;
  const room=findRoom(settings);
  if(!room)return null;
  if(room.kind!=='study'&&defaults.has(room.campus))return defaults.get(room.campus);
  if(!isMedical(room))try{
    const saved=readJson(PATHS.parallelSession);
    if(saved.sessionStorage?.token&&(room.kind!=='study'||saved.scope===roomKey(settings)))return saved;
  }catch{/* First login. */}
  return null;
}

async function openMedical(page,settings,account,log){
  const credentials=account?.credentials??loadCredentials();
  const end=Date.now()+settings.login_timeout_ms;
  let submitted=false;
  // Use the library's published entry so it can choose its current H5 landing page.
  await page.goto(MEDICAL+'/',{waitUntil:'commit'}).catch(()=>{
    throw new Stop('MEDICAL_OFFLINE','医科馆入口未加载，请检查网络或稍后重新查询。');
  });
  while(Date.now()<end){
    const u=new URL(page.url());
    if(u.origin===MEDICAL&&u.hash.startsWith('#/home')&&
       await page.getByText('座位预约',{exact:true}).first().isVisible())return;
    if(u.origin==='https://id.fudan.edu.cn'&&!submitted&&(account||settings.auto_login)){
      submitted=await tryAutoLogin(page,credentials,Boolean(account));
      if(submitted)log('已提交一次 UIS 登录，等待医科馆认证。');
    }
    await page.waitForTimeout(300);
  }
  throw new Stop('AUTH_EXPIRED','医科馆页面或认证超时，请检查网络，并在 UIS 窗口完成登录或验证。');
}

export async function prepareSession(settings,{account,log,signal}){
  const room=findRoom(settings);
  if(!room)throw new Stop('UNKNOWN_ROOM','请用 5 选择已核验的校区和区域。');
  if(room.kind==='study')return prepareParallelSession(settings,{account,log,signal});
  signal?.throwIfAborted();
  const seed=await launchBrowser(settings,{isolated:Boolean(account)});
  const abort=()=>void seed.page.close().catch(()=>{});
  signal?.addEventListener('abort',abort,{once:true});
  try{
    signal?.throwIfAborted();
    await installSubmissionGuard(seed.context);
    if(isMedical(room)){
      log('请在医科馆的复旦 UIS 窗口完成登录及必要的验证。');
      await openMedical(seed.page,settings,account,log);
    }else await openReservation(seed.page,settings,log,{account});
    const snapshot=await captureWorkerSession(seed.context,seed.page,isMedical(room)?MEDICAL:SITE.origin);
    snapshot.scope=roomKey(settings);
    if(account)account.snapshot=snapshot;
    else defaults.set(room.campus,snapshot);
  }finally{
    signal?.removeEventListener('abort',abort);
    await seed.close();
  }
}

const pause=(ms,signal)=>sleep(ms,undefined,{signal});
export async function waitUntil(when,signal,now=Date.now,delay=pause){
  while(when>now()){
    signal?.throwIfAborted();
    await delay(Math.min(30000,when-now()),signal);
  }
  signal?.throwIfAborted();
}

// Only one page reads a whole room at a time. A definitive seat conflict advances
// the cursor, but a lost response may already be a success and stops the task.
export async function executeOrdered({seats,read,send,check=false,monitor=false,signal,
  interval=1000,delay=pause,onProgress,onAvailability,log=()=>{},notBefore=0,now=Date.now}){
  const excluded=new Set();
  let refreshes=0,submitted=0,rejectedCount=0,errors=0;
  const progress=(phase,seat)=>onProgress?.({phase,refreshes,submitted,
    preparing:seat?[seat]:[],pending:seat?[seat]:[]});
  const result=(status,extra={})=>({status,submitted,results:[{refreshCount:refreshes,rejectedCount}],...extra});
  const readOnly=check||monitor;
  try{
    if(now()<notBefore){
      onAvailability?.({pending:true,observedAt:now()});
      if(check&&!monitor)return result('not_open');
      progress('waiting');
      await waitUntil(notBefore,signal,now,delay);
    }
    for(;;){
      signal?.throwIfAborted();
      const priority=seats.filter(s=>!excluded.has(s));
      refreshes++;progress('refreshing');
      let report;
      try{
        report=await read(priority,onAvailability);
        errors=0;
      }catch(error){
        if((monitor||!readOnly)&&error.code==='PERIOD_UNAVAILABLE'){
          onAvailability?.({pending:true,observedAt:now()});progress('not_open');
          await delay(interval,signal);continue;
        }
        if((monitor||!readOnly)&&(error.code==='DATA_TIMEOUT'||error.name==='TimeoutError')&&++errors<=3){
          progress('retrying');await delay(Math.max(interval,1000*2**(errors-1)),signal);continue;
        }
        throw error;
      }
      signal?.throwIfAborted();
      if(check&&!monitor)return result(report.status,{currentBooking:report.currentBooking});
      if(readOnly||!report.candidate||report.status==='not_open'){
        if(report.status==='not_open')progress('not_open');
        await delay(monitor?Math.max(interval,5000):interval,signal);
        excluded.clear();continue;
      }
      const seat=report.candidate;
      if(!priority.includes(seat)||now()<notBefore)throw new Stop('MISMATCH','候选座位或放位时间异常。');
      progress('submitting',seat);
      const before=submitted;
      const response=await send(report,()=>{submitted++;progress('pending',seat);});
      if(response.status==='not_open'&&submitted===before){
        progress('not_open');await delay(interval,signal);continue;
      }
      if(submitted!==before+1)throw new Stop('MISMATCH','提交计数异常。');
      if(response.status==='success')return result('success',{winners:[seat]});
      if(response.status!=='failed')throw new Stop('RESULT_UNKNOWN','缺少确定回执。');
      rejectedCount++;
      if(!/座位(已被预约|已被占用|不可用)/.test(response.message)){
        log('官网明确拒绝了本次预约，停止尝试，请检查预约限制。');
        return result('no_success');
      }
      excluded.add(seat);if(excluded.size===seats.length)excluded.clear();
      log(seat+' 已不可用，将按顺序重新检查。');progress('retrying');
      await delay(Math.max(interval,Math.min(10000,1000*2**(rejectedCount-1))),signal);
    }
  }catch(error){
    if(submitted>rejectedCount)return result('needs_review',{stopReason:'RESULT_UNKNOWN',needsReview:true});
    const stopReason=signal?.aborted?'INTERRUPTED':error.code??'ERROR';
    if(!signal?.aborted)log(error instanceof Stop?error.message:'未能核对官网页面，请检查登录状态、网络或预约日期。');
    return result('stopped',{stopReason,needsLogin:stopReason==='AUTH_EXPIRED'});
  }
}

export async function runOrdered(args,mode,{settings,account,signal,log=console.log,monitor=false,onProgress,onAvailability}){
  const room=findRoom(settings),day=targetDate(settings);
  if(!room)throw new Stop('UNKNOWN_ROOM','未核验该区域，请用 5 从校区目录选择。');
  checkDay(room,day);
  const seats=seatList(settings.seat_priority.join(','),room);
  const snapshot=snapshotFor(settings,account);
  if(!snapshot||(snapshot.origin??SITE.origin)!==(isMedical(room)?MEDICAL:SITE.origin)||
     (account&&snapshot.scope!==roomKey(settings)))throw new Stop('SESSION_REQUIRED','登录会话与预约站点不匹配。');
  const study=room.kind==='study',check=mode!=='submit'||monitor,notBefore=releaseAt(room,day);
  if(study&&String(snapshot.binding?.area)!==room.id)throw new Stop('WRONG_ROOM','研习空间绑定失效，请重新登录。');
  const seed=await launchSnapshotBrowser(settings,snapshot);
  let page=seed.page,guard,stopped;
  const abort=()=>void page.close().catch(()=>{});
  const stop=(code,message)=>{stopped??=new Stop(code,message);abort();};
  const canSend=()=>{
    if(stopped||signal?.aborted||check||Date.now()<notBefore)return false;
    try{checkDay(room,day);return true;}catch{return false;}
  };
  signal?.addEventListener('abort',abort,{once:true});
  try{
    signal?.throwIfAborted();
    if(study)guard=await installSubmissionGuard(seed.context,{submit:!check,batch:{admit:canSend}});
    const read=async(priority,emit)=>{
      checkDay(room,day);
      if(stopped)throw stopped;
      if(page.isClosed()||page.url()!=='about:blank'){
        await page.close().catch(()=>{});
        page=await seed.context.newPage();
      }
      signal?.throwIfAborted();
      const current=page;
      current.setDefaultTimeout(settings.page_timeout_ms);
      current.on('framenavigated',f=>{
        if(current===page&&f===current.mainFrame()&&isAuthUrl(f.url()))stop('AUTH_EXPIRED','登录已失效。');
      });
      current.on('response',r=>{
        if(current!==page||new URL(r.url()).origin!==(isMedical(room)?MEDICAL:SITE.origin))return;
        if(r.status()===429)stop('RATE_LIMITED','网站限流，已停止。');
        if([401,403].includes(r.status()))stop('AUTH_EXPIRED','登录已失效。');
      });
      try{
        if(study){
          const observer=observeStudy(page);
          await openBoundStudy(page,settings,observer,snapshot.binding,day);
          const report=await inspectStudy(page,{...settings,seat_priority:priority},observer,day,
            {select:!check,onAvailability:emit});
          if(check&&!monitor)report.currentBooking=await readCurrentStudy(page,settings,day).catch(()=>null);
          return report;
        }
        guard=await guardDaily(page,room,day,{submit:!check,canSend,onSent:()=>guard.onSent?.()});
        const report=await readDaily(page,room,day);
        if(seats.some(s=>!report.names.includes(s)))throw new Stop('NO_SEAT','本次座位图缺少所选编号，请用 3 重新选择。');
        emit?.(report.sample);
        report.candidate=priority.find(s=>report.sample.available.includes(s));
        report.status=report.candidate?'available':report.sample.free?'allowed_full':'full';
        return report;
      }catch(error){throw stopped??error;}
    };
    const send=async(report,onSent)=>{
      if(!canSend())throw stopped??new Stop('INTERRUPTED','目标已过期或任务停止。');
      guard.onSent=onSent;
      if(study){
        guard.sent=0;
        return submitOnce(page,settings,report,guard,{timeout:settings.page_timeout_ms});
      }
      if(!await selectDaily(page,report))return {status:'not_open'};
      return submitDaily(page,report,guard,settings.page_timeout_ms);
    };
    return await executeOrdered({seats,read,send,check,monitor,signal,log,notBefore,onProgress,onAvailability,
      interval:Math.max(settings.poll_interval_ms,settings.poll_global_gap_ms,1000)});
  }finally{signal?.removeEventListener('abort',abort);await seed.close().catch(()=>{});}
}
export const menuServices={hasSession:settings=>Boolean(snapshotFor(settings)),prepare:prepareSession,run:runOrdered};
