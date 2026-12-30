import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {PATHS,loadConfig} from './config.mjs';
import {bookFromMenu} from './cli.mjs';
import {menuServices} from './ordered.mjs';
import {jobStore,planFor,withBookingLock} from './background.mjs';

const phases={
  waiting:'等待放位',login:'正在核验登录，如需验证请在浏览器完成',relogin:'登录过期，正在重新认证',
  refreshing:'正在按序查找空座',retrying:'稍后重新查询',not_open:'等待官网开放',
  submitting:'正在核验座位',pending:'已发出预约，等待回执',
};
const review='结果待核对，请先查看官网预约记录，避免重复预约。';
function outcome(result,job,halt){
  const seat=result?.winners?.[0];
  if(result?.status==='success'&&job.submitted>0&&job.target.seat_priority.includes(seat))
    return '预约成功 · '+seat+' 号';
  if(result?.needsReview||result?.status==='needs_review'||result?.status==='success'||
     job.submitted>(result?.results?.[0]?.rejectedCount??0))return review;
  if(halt)return halt;
  if(result?.needsLogin)return '登录失效，请重新登录。';
  if(result?.stopReason==='RATE_LIMITED')return '官网限流，已停止。';
  if(result?.status==='no_success')return '官网拒绝预约，已停止。';
  if(job.message===phases.login||job.message===phases.relogin)return '登录未完成，请在前台用 6 核验。';
  return '任务已停止，请核对页面、日期和网络。';
}

// The IPC message is the sole launch input. Never replay a job from disk.
export async function runBackground({id,target,credentials},ack,{dir=PATHS.local,book=bookFromMenu}={}){
  if(!/^[a-f0-9-]{36}$/.test(id))throw Error('Invalid job ID');
  const settings={...loadConfig(),...planFor(target)};
  const account=credentials?{credentials}:null;
  return withBookingLock(async()=>{
    const store=jobStore(dir),marker=store.marker(id);
    const job={id,pid:process.pid,target:planFor(settings),temporary:Boolean(account),
      refreshes:0,submitted:0,message:'正在启动',done:false};
    const controller=new AbortController();
    const deadline=Date.parse(settings.target_date+'T00:00:00+08:00')+86400000;
    let halt;
    const allowSend=()=>{
      if(Date.now()>=deadline)halt='目标日期已结束，已停止。';
      else if(fs.existsSync(marker))halt='后台任务已停止。';
      if(halt)controller.abort();
      return !controller.signal.aborted;
    };
    const save=()=>{job.updated=Date.now();store.write(job);};
    const progress=({phase,refreshes,submitted})=>{
      const message=phases[phase]??'正在处理';
      if(refreshes!=null)job.refreshes=refreshes;
      if(submitted!=null)job.submitted=submitted;
      if(job.message===message&&Date.now()-job.updated<3000)return;
      job.message=message;
      try{save();}catch{halt='无法保存进度，已停止。';controller.abort();}
    };
    // A cached session can expire during a multi-day wait. Prepare a fresh session
    // in the normal login window just before release, using the selected account.
    const services={...menuServices,hasSession:()=>false,prepare:async(config,options)=>{
      progress({phase:'login'});
      await menuServices.prepare(config,options);
    }};
    const timer=setInterval(allowSend,500);
    let result;
    try{
      save();
      await ack();
      if(allowSend())result=await book({settings,account,signal:controller.signal,allowSend,
        onProgress:progress,log:()=>{}},services);
    }catch{
      // Do not copy browser diagnostics, URLs or credentials into the job record.
    }finally{
      clearInterval(timer);
      if(result?.submitted!=null)job.submitted=result.submitted;
      job.message=outcome(result,job,halt);
      job.done=true;
      save();
      fs.rmSync(marker,{force:true});
    }
  },dir);
}

if(process.send&&process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  process.once('message',async request=>{
    const reply=fields=>new Promise((resolve,reject)=>process.send({id:request.id,...fields},
      error=>error?reject(error):resolve()));
    try{await runBackground(request,()=>reply({ready:true}));}
    catch(error){if(process.connected)await reply({busy:error.code==='BUSY'}).catch(()=>{});}
    finally{if(process.connected)process.disconnect();}
  });
}
