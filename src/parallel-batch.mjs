import {Stop} from './policy.mjs';
import {STUDY_READ_ONLY} from './catalog.mjs';

// All read-only workers share cancellation, pacing and a deadline.
export class BatchGate {
  constructor(seats){
    if(!seats.length||seats.length>5||new Set(seats).size!==seats.length)throw new Error('并发座位必须唯一，数量1至5。');
    this.reason=null;this.waiters=new Set();
  }
  stop(reason){this.reason??=reason;for(const wake of this.waiters)wake();}
  async pause(ms){
    if(this.reason||ms<=0)return;
    await new Promise(resolve=>{
      const wake=()=>{clearTimeout(timer);this.waiters.delete(wake);resolve();};
      const timer=setTimeout(wake,ms);this.waiters.add(wake);
    });
  }
}

// Serialize admission of repeat refreshes, not the refresh requests themselves.
// Measuring actual starts prevents overdue timers from producing a catch-up burst.
export class RefreshPacer {
  constructor(gapMs){this.gapMs=gapMs;this.last=Date.now();this.queue=Promise.resolve();}
  start(refresh,worker){
    // Rendering/logging can take time after admission. Start the next gap at
    // dispatch, without waiting for the network response to finish.
    try{return refresh(worker);}finally{this.last=Date.now();}
  }
  acquire(batch){
    const ticket=this.queue.then(async()=>{
      while(!batch.reason&&Date.now()-this.last<this.gapMs)await batch.pause(this.gapMs-(Date.now()-this.last));
      if(batch.reason||Date.now()>=batch.deadline)return false;
      this.last=Date.now();return true;
    });
    this.queue=ticket.catch(()=>{});return ticket;
  }
}

function summarize(results){
  if(results.some(r=>!['ready','available','full','allowed_full','not_open'].includes(r.status)))return 'stopped';
  if(results.every(r=>r.status==='full'||r.status==='allowed_full'))return 'unavailable';
  return results.some(r=>r.status==='ready'||r.status==='available')?'ready':'not_open';
}

const retryDelay=count=>Math.min(10000,1000*2**Math.min(count-1,4));
const temporaryReadFailure=error=>['DATA_TIMEOUT','ETIMEDOUT','ECONNRESET'].includes(error.code)||
  error.name==='TimeoutError'||/net::ERR_(?:TIMED_OUT|CONNECTION_RESET|NETWORK_CHANGED|INTERNET_DISCONNECTED|CONNECTION_CLOSED)/.test(error.message);

export async function executeBatch(workers,batch,{mode,refresh,inspect,deadlineMs=30000,log=()=>{},signal,poll=null,monitor=false,liveDisplay=false,onProgress}={}){
  if(!['check','dry-run'].includes(mode))throw new Stop('READ_ONLY',STUDY_READ_ONLY);
  batch.deadline=deadlineMs===null?Infinity:Date.now()+deadlineMs;
  const pacer=poll?new RefreshPacer(poll.globalGapMs):null;
  let refreshes=0,lastProgress=0;
  const progress=(phase='refreshing')=>onProgress?.({phase,refreshes,submitted:0});
  const closeAll=reason=>{
    batch.stop(reason);
    for(const worker of workers)void worker.context.close().catch(()=>{});
  };
  const abort=()=>closeAll('INTERRUPTED');
  signal?.addEventListener('abort',abort,{once:true});
  if(signal?.aborted)abort();
  const timer=deadlineMs===null?null:setTimeout(()=>closeAll('DEADLINE'),deadlineMs);
  try{
    const results=await Promise.all(workers.map(async worker=>{
      const result={seat:worker.seat,status:'starting',sent:0,refreshCount:0};
      let delay=0,readErrors=0;
      try{
       while(true){
        if(batch.reason){result.status='cancelled';return result;}
        if(Date.now()>=batch.deadline){result.status='window_exhausted';return result;}
        if(result.refreshCount){
          await batch.pause(Math.max(poll.intervalMs,delay)+Math.floor(Math.random()*(poll.jitterMs+1)));
          delay=0;
          if(!await pacer.acquire(batch)){result.status=batch.reason?'cancelled':'window_exhausted';return result;}
          if(batch.reason){result.status='cancelled';return result;}
        }
        result.refreshedAt=new Date().toISOString();
        result.refreshCount++;refreshes++;
        progress();
        if(poll&&!liveDisplay&&Date.now()-lastProgress>=2000){lastProgress=Date.now();log('持续查询：已启动 '+refreshes+' 次刷新'+(deadlineMs===null?'，等待空位。':'，剩余约 '+Math.max(0,Math.ceil((batch.deadline-Date.now())/1000))+' 秒。'));}
        let report;
        try{
          if(pacer&&result.refreshCount>1)await pacer.start(refresh,worker);
          else await refresh(worker);
          if(batch.reason){result.status='cancelled';return result;}
          report=await inspect(worker);worker.report=report;
          readErrors=0;
        }catch(error){
          if(poll&&error.code==='PERIOD_UNAVAILABLE'&&!batch.reason){result.status='not_open';result.lastObservedStatus='not_open';continue;}
          if(poll&&deadlineMs===null&&!batch.reason&&temporaryReadFailure(error)){
            delay=retryDelay(++readErrors);
            if(readErrors===1)log(worker.seat+' 查询暂时失败，正在退避重试。');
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
        return result;
       }
      }catch(e){
        result.status=batch.reason?'cancelled':e.code||'ERROR';
        if(['AUTH_EXPIRED','RATE_LIMITED'].includes(result.status))batch.stop(result.status);
        if(!batch.reason)log(worker.seat+' 页面或座位校验失败，该路已停止。');
      }finally{
        result.sent=worker.guard.sent;result.blocked=worker.guard.blocked;result.finishedAt=new Date().toISOString();
      }
      return result;
    }));
    progress('finishing');
    return {status:batch.reason?'stopped':summarize(results),results,stopReason:batch.reason};
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
