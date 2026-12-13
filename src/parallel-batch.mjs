// One booking write per attempt; only a confirmed rejection can reopen a seat.
export class BatchGate {
  constructor(seats){
    if(!seats.length||seats.length>5||new Set(seats).size!==seats.length)throw new Error('并发座位必须唯一，数量1至5。');
    this.seats=new Set(seats);this.sent=new Set();this.spaces=new Set();
    this.reason=null;this.opened=false;this.notBefore=Infinity;this.deadline=0;this.waiters=new Set();
  }
  begin(notBefore,deadline){this.notBefore=notBefore;this.deadline=deadline;this.opened=true;}
  stop(reason){this.reason??=reason;for(const wake of this.waiters)wake();}
  async pause(ms){
    if(this.reason||ms<=0)return;
    await new Promise(resolve=>{
      const wake=()=>{clearTimeout(timer);this.waiters.delete(wake);resolve();};
      const timer=setTimeout(wake,ms);this.waiters.add(wake);
    });
  }
  admit(seat,body,now=Date.now()){
    const key=String(body.space)+'|'+body.begdate+'|'+body.enddate;
    if(!this.opened||this.reason||now<this.notBefore||now>=this.deadline||!this.seats.has(seat)||this.sent.has(seat)||this.spaces.has(key))return false;
    this.sent.add(seat);this.spaces.add(key);return true;
  }
  releaseRejected(seat,body){
    const key=String(body.space)+'|'+body.begdate+'|'+body.enddate;
    if(this.reason||!this.sent.has(seat)||!this.spaces.has(key))return false;
    this.sent.delete(seat);this.spaces.delete(key);return true;
  }
}

// Serialize admission of repeat refreshes, not the refresh requests themselves.
// Measuring actual starts prevents overdue timers from producing a catch-up burst.
export class RefreshPacer {
  constructor(gapMs){this.gapMs=gapMs;this.last=Date.now();this.queue=Promise.resolve();}
  acquire(batch){
    const ticket=this.queue.then(async()=>{
      while(!batch.reason&&Date.now()-this.last<this.gapMs)await batch.pause(this.gapMs-(Date.now()-this.last));
      if(batch.reason||Date.now()>=batch.deadline)return false;
      this.last=Date.now();return true;
    });
    this.queue=ticket.catch(()=>{});return ticket;
  }
}

export function summarize(results){
  const winners=results.filter(r=>r.status==='success').map(r=>r.seat);
  const uncertain=results.filter(r=>r.status==='RESULT_UNKNOWN'&&r.sent>0).map(r=>r.seat);
  const needsReview=winners.length>1||uncertain.length>0;
  return {status:needsReview?'needs_review':winners.length?'success':
    results.some(r=>!['success','failed','cancelled','ready','available','full','allowed_full','not_open'].includes(r.status))?'stopped':
    results.every(r=>r.status==='full'||r.status==='allowed_full')?'unavailable':
    results.some(r=>r.status==='ready'||r.status==='available')?'ready':'no_success',winners,uncertain,needsReview};
}

// Keep one summary row per seat and retain the page that actually won for the receipt.
function seatResults(lanes){
  const bySeat=new Map();
  for(const lane of lanes){
    if(!bySeat.has(lane.seat))bySeat.set(lane.seat,[]);
    bySeat.get(lane.seat).push(lane);
  }
  return [...bySeat.values()].map(group=>{
    if(group.length===1)return group[0];
    const main=group.find(r=>r.status==='RESULT_UNKNOWN')??group.find(r=>r.status==='success')??
      group.find(r=>r.status==='failed')??group.find(r=>r.status!=='cancelled')??group[0];
    const sum=key=>group.reduce((n,r)=>n+(r[key]||0),0);
    return {...main,refreshCount:sum('refreshCount'),sent:sum('sent'),blocked:sum('blocked'),
      rejectedCount:sum('rejectedCount'),lanes:group};
  });
}

const retryDelay=count=>Math.min(10000,1000*2**Math.min(count-1,4));
const temporaryReadFailure=error=>['DATA_TIMEOUT','ETIMEDOUT','ECONNRESET'].includes(error.code)||
  error.name==='TimeoutError'||/net::ERR_(?:TIMED_OUT|CONNECTION_RESET|NETWORK_CHANGED|INTERNET_DISCONNECTED|CONNECTION_CLOSED)/.test(error.message);

export async function executeBatch(workers,batch,{mode,refresh,inspect,submit,deadlineMs=30000,notBefore=Date.now(),log=()=>{},signal,poll=null,retryRejected=false,monitor=false,liveDisplay=false,onProgress}={}){
  const started=Date.now();batch.begin(notBefore,deadlineMs===null?Infinity:started+deadlineMs);
  const pacer=poll?new RefreshPacer(poll.globalGapMs):null;
  let refreshes=0,lastProgress=0,rejected=0;
  // Each seat owns its submission and retry window. Incrementing version also
  // invalidates slow reads that began before another lane attempted a booking.
  const groups=new Map([...batch.seats].map(seat=>[seat,{
    version:0,active:null,retryAt:0,rejections:0,finished:false,
  }]));
  // Report the whole batch. A slower seat must not overwrite a pending submission.
  const progress=(phase='refreshing')=>{
    if(!onProgress)return;
    const attempts=[...groups.values()].map(group=>group.active).filter(Boolean);
    const pending=attempts.filter(w=>w.guard.sent).map(w=>w.seat);
    const submitted=rejected+workers.reduce((sum,w)=>sum+w.guard.sent,0);
    if(batch.reason||phase==='finishing')phase='finishing';
    else if(pending.length)phase='pending';
    else if(attempts.length)phase='submitting';
    onProgress({phase,refreshes,submitted,pending,preparing:attempts.map(w=>w.seat)});
  };
  const closeAll=reason=>{
    batch.stop(reason);
    // Unanswered writes become unknown; closing a context cannot undo a server write.
    for(const worker of workers)void worker.context.close().catch(()=>{});
  };
  const abort=()=>closeAll('INTERRUPTED');
  signal?.addEventListener('abort',abort,{once:true});
  if(signal?.aborted)abort();
  const timer=deadlineMs===null?null:setTimeout(()=>closeAll('DEADLINE'),deadlineMs);
  try{
    const lanes=await Promise.all(workers.map(async worker=>{
      const group=groups.get(worker.seat);
      const result={seat:worker.seat,lane:worker.lane??1,status:'starting',sent:0,refreshCount:0};
      let rejectedSent=0,delay=0,readErrors=0;
      if(onProgress)worker.guard.onSent=()=>progress();
      try{
       while(true){
        if(batch.reason||group.finished){result.status='cancelled';return result;}
        if(Date.now()>=batch.deadline){result.status='window_exhausted';return result;}
        if(result.refreshCount){
          if(!poll){result.status='cancelled';return result;}
          await batch.pause(Math.max(poll.intervalMs,delay,group.retryAt-Date.now())+Math.floor(Math.random()*(poll.jitterMs+1)));
          delay=0;
          if(group.active||group.finished||Date.now()<group.retryAt)continue;
          if(!await pacer.acquire(batch)){result.status=batch.reason?'cancelled':'window_exhausted';return result;}
        }
        // A sibling may finish while this worker resumes from its pacing wait.
        if(batch.reason||group.finished){result.status='cancelled';return result;}
        if(Date.now()>=batch.deadline){result.status='window_exhausted';return result;}
        if(group.active||Date.now()<group.retryAt)continue;
        const version=group.version;
        result.refreshedAt=new Date().toISOString();
        result.refreshCount++;refreshes++;
        progress();
        if(poll&&!liveDisplay&&Date.now()-lastProgress>=2000){lastProgress=Date.now();log('持续查询：已启动 '+refreshes+' 次刷新'+(deadlineMs===null?'，等待可预约座位。':'，剩余约 '+Math.max(0,Math.ceil((batch.deadline-Date.now())/1000))+' 秒。'));}
        let report;
        try{
          await refresh(worker);
          if(batch.reason){result.status='cancelled';return result;}
          if(group.version!==version)continue;
          report=await inspect(worker);worker.report=report;
          readErrors=0;
        }catch(error){
          if(poll&&error.code==='PERIOD_UNAVAILABLE'&&!batch.reason){result.status='not_open';result.lastObservedStatus='not_open';continue;}
          if(poll&&retryRejected&&!batch.reason&&!worker.guard.sent&&temporaryReadFailure(error)){
            delay=retryDelay(++readErrors);
            if(readErrors===1)log(worker.seat+' 查询暂时失败，未提交，正在退避重试。');
            progress('retrying');
            continue;
          }
          throw error;
        }
        result.period=report.period;result.status=report.status;result.free=report.free;
        result.lastObservedStatus=report.status;
        if(monitor&&mode==='check'&&poll&&report.status==='available')continue;
        if(poll&&['full','allowed_full','not_open'].includes(report.status)&&!report.submitReady){
          if(report.status==='not_open')progress('not_open');
          continue;
        }
        if(mode!=='submit'||!report.submitReady)return result;
        if(batch.reason){result.status='cancelled';return result;}
        // This check and claim are synchronous. Only one page may click per seat.
        if(version!==group.version||group.active||group.finished)continue;
        group.version++;
        group.active=worker;
        result.submitStartedAt=new Date().toISOString();
        progress();
        let response;
        try{
          response=await submit(worker,report);
        }catch(error){
          // The button may have become unavailable between selection and final validation.
          if(poll&&retryRejected&&error.code==='NOT_READY'&&!worker.guard.sent&&!batch.reason){
            group.active=null;
            progress('not_open');
            continue;
          }
          throw error;
        }
        group.active=null;
        result.status=response.status;
        if(response.status==='success'){
          batch.stop('SUCCESS');
          // Release lagging reads, but preserve all in-flight responses for review.
          for(const peer of workers){
            if(peer!==worker&&!peer.guard.sent)void peer.context.close().catch(()=>{});
          }
          progress();log('预约成功：'+worker.seat+'。停止尚未发出的请求。');
        }
        if(response.status==='failed'&&retryRejected&&poll&&worker.guard.sent===1&&
          report.expected&&batch.releaseRejected(worker.seat,report.expected)){
          rejectedSent+=worker.guard.sent;worker.guard.sent=0;worker.guard.armed=false;worker.guard.expected=null;
          result.rejectedCount=(result.rejectedCount||0)+1;
          rejected++;
          delay=retryDelay(++group.rejections);
          group.retryAt=Date.now()+delay;
          progress('retrying');
          log(worker.seat+'：网站明确拒绝本次预约，'+delay/1000+' 秒后重新查询并校验。');
          continue;
        }
        group.finished=true;
        return result;
       }
      }catch(e){
        result.status=worker.guard.sent>0?'RESULT_UNKNOWN':batch.reason==='DEADLINE'?'DEADLINE':
          batch.reason?'cancelled':e.code||'ERROR';
        if(['RESULT_UNKNOWN','AUTH_EXPIRED','RATE_LIMITED'].includes(result.status))batch.stop(result.status);
        if(!batch.reason&&retryRejected)log(worker.seat+' 页面或座位校验失败，该路已停止。');
      }finally{
        if(group.active===worker){group.active=null;group.finished=true;}
        delete worker.guard.onSent;
        result.sent=rejectedSent+worker.guard.sent;result.blocked=worker.guard.blocked;result.finishedAt=new Date().toISOString();
      }
      return result;
    }));
    const results=seatResults(lanes);
    const summary=summarize(results);
    progress('finishing');
    if(!summary.needsReview&&!summary.winners.length&&['AUTH_EXPIRED','RATE_LIMITED','DEADLINE','INTERRUPTED'].includes(batch.reason))summary.status='stopped';
    return {...summary,results,stopReason:batch.reason};
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);batch.opened=false;}
}
