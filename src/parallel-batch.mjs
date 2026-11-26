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

export async function executeBatch(workers,batch,{mode,refresh,inspect,submit,deadlineMs=30000,notBefore=Date.now(),log=()=>{},signal,poll=null,retryRejected=false}={}){
  const started=Date.now();batch.begin(notBefore,deadlineMs===null?Infinity:started+deadlineMs);
  const pacer=poll?new RefreshPacer(poll.globalGapMs):null;
  let refreshes=0,lastProgress=0;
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
    const results=await Promise.all(workers.map(async worker=>{
      const result={seat:worker.seat,status:'starting',sent:0,refreshCount:0};
      let rejectedSent=0,rejectionDelay=0;
      try{
       while(true){
        if(batch.reason){result.status='cancelled';return result;}
        if(Date.now()>=batch.deadline){result.status='window_exhausted';return result;}
        if(result.refreshCount){
          await batch.pause(Math.max(poll.intervalMs,rejectionDelay)+Math.floor(Math.random()*(poll.jitterMs+1)));
          rejectionDelay=0;
          if(!await pacer.acquire(batch)){result.status=batch.reason?'cancelled':'window_exhausted';return result;}
        }
        // A sibling may finish while this worker resumes from its pacing wait.
        if(batch.reason){result.status='cancelled';return result;}
        if(Date.now()>=batch.deadline){result.status='window_exhausted';return result;}
        result.refreshedAt=new Date().toISOString();
        result.refreshCount++;refreshes++;
        if(poll&&Date.now()-lastProgress>=2000){lastProgress=Date.now();log('持续查询：已启动 '+refreshes+' 次刷新'+(deadlineMs===null?'，等待可预约座位。':'，剩余约 '+Math.max(0,Math.ceil((batch.deadline-Date.now())/1000))+' 秒。'));}
        let report;
        try{
        await refresh(worker);
        if(batch.reason){result.status='cancelled';return result;}
        report=await inspect(worker);worker.report=report;
        }catch(error){
          if(poll&&error.code==='PERIOD_UNAVAILABLE'&&!batch.reason){result.status='not_open';result.lastObservedStatus='not_open';continue;}
          throw error;
        }
        result.period=report.period;result.status=report.status;result.free=report.free;
        result.lastObservedStatus=report.status;
        if(poll&&['full','allowed_full','not_open'].includes(report.status)&&!report.submitReady)continue;
        if(mode!=='submit'||!report.submitReady)return result;
        if(batch.reason){result.status='cancelled';return result;}
        result.submitStartedAt=new Date().toISOString();
        const response=await submit(worker,report);
        result.status=response.status;
        if(response.status==='success'){batch.stop('SUCCESS');log('预约成功：'+worker.seat+'；停止尚未发出的请求。');}
        if(response.status==='failed'&&retryRejected&&poll&&worker.guard.sent===1&&
          report.expected&&batch.releaseRejected(worker.seat,report.expected)){
          rejectedSent+=worker.guard.sent;worker.guard.sent=0;worker.guard.armed=false;worker.guard.expected=null;
          result.rejectedCount=(result.rejectedCount||0)+1;
          rejectionDelay=Math.min(10000,1000*2**Math.min(result.rejectedCount-1,4));
          log(worker.seat+'：网站明确拒绝本次预约，'+rejectionDelay/1000+' 秒后重新查询并校验。');
          continue;
        }
        return result;
       }
      }catch(e){
        result.status=worker.guard.sent>0?'RESULT_UNKNOWN':batch.reason==='DEADLINE'?'DEADLINE':
          batch.reason?'cancelled':e.code||'ERROR';
        if(['RESULT_UNKNOWN','AUTH_EXPIRED','RATE_LIMITED'].includes(result.status))batch.stop(result.status);
      }finally{result.sent=rejectedSent+worker.guard.sent;result.blocked=worker.guard.blocked;result.finishedAt=new Date().toISOString();}
      return result;
    }));
    const summary=summarize(results);
    if(!summary.needsReview&&!summary.winners.length&&['AUTH_EXPIRED','RATE_LIMITED','DEADLINE','INTERRUPTED'].includes(batch.reason))summary.status='stopped';
    return {...summary,results,stopReason:batch.reason};
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);batch.opened=false;}
}
