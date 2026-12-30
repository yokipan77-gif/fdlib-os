import fs from 'node:fs';
import path from 'node:path';
import {createServer} from 'node:net';
import {fork} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {PATHS,targetDate} from './config.mjs';
import {STUDY_READ_ONLY,findRoom,checkDay,menuDates,releaseAt,beijingMinute} from './catalog.mjs';
import {menuTarget,roomLabel} from './preferences.mjs';
import {Stop} from './policy.mjs';

const worker=fileURLToPath(new URL('./background-worker.mjs',import.meta.url));
const busyMessage='已有预约、查询或监测任务在运行。输入 /jobs 查看后台，或检查其他窗口。';
const startupError='未确认后台启动，请先输入 /jobs 核对，避免重复预约。';

// One lease covers the entire wait, including the interval before a browser exists.
// The OS releases it on exit, even if the worker crashes.
export async function withBookingLock(run,dir=PATHS.local){
  const key=createHash('sha256').update(path.resolve(dir).toLowerCase()).digest('hex').slice(0,24);
  const pipe=process.platform==='win32'?'\\\\.\\pipe\\fdlib-'+key:path.join(dir,'booking.sock');
  if(process.platform!=='win32')fs.mkdirSync(dir,{recursive:true});
  const server=createServer(socket=>socket.destroy());
  await new Promise((resolve,reject)=>{
    server.once('error',()=>reject(new Stop('BUSY',busyMessage)));
    server.listen(pipe,resolve);
  });
  try{return await run();}finally{server.close();}
}

export function planFor(settings,now=new Date()){
  const room=findRoom(settings);
  if(!room)throw new Stop('UNKNOWN_ROOM','请先用 5 选择已核验的区域。');
  if(room.kind==='study')throw new Stop('READ_ONLY',STUDY_READ_ONLY);
  const day=targetDate(settings,now);
  if(!(room.kind==='b1'&&menuDates(room,now)[1]===day))checkDay(room,day,now);
  let target;
  try{target=menuTarget(room,settings.seat_priority.join(','));}
  catch{throw new Stop('BAD_SEATS','座号不符合当前区域，请用 3 重新选择。');}
  return {...target,target_date:day};
}

function describe(target,temporary,preview=false){
  const when=releaseAt(findRoom(target),target.target_date);
  return roomLabel(target)+' · '+target.target_date+' · '+target.seat_priority.join(' → ')+
    '\n北京时间 '+beijingMinute(when)+' 放位'+(preview&&when<=Date.now()?'（已到放位时间，立即启动）':'')+
    ' · '+(temporary?'本次 UIS 账号':'默认登录');
}

export function jobStore(dir){
  const file=path.join(dir,'background.json');
  const marker=id=>path.join(dir,'stop-'+id);
  function read(){
    try{
      const job=JSON.parse(fs.readFileSync(file,'utf8'));
      if(!/^[a-f0-9-]{36}$/.test(job.id)||!Number.isInteger(job.pid)||job.pid<=0||
         !findRoom(job.target)||!Array.isArray(job.target.seat_priority)||!Number.isFinite(job.updated))throw Error();
      releaseAt(findRoom(job.target),job.target.target_date);
      if(!job.done){
        try{process.kill(job.pid,0);}
        catch(e){if(e.code==='ESRCH')return {...job,done:true,message:'进程已中断，请先核对官网记录。'};}
        if(fs.existsSync(marker(job.id)))job.message='正在停止，请等待清理完成。';
      }
      return job;
    }catch(e){return e.code==='ENOENT'?null:{done:true,message:'无法读取后台记录，请核对官网。'};}
  }
  return {
    read,marker,
    write(job){
      fs.mkdirSync(dir,{recursive:true});
      const temp=file+'.'+process.pid+'.tmp';
      fs.writeFileSync(temp,JSON.stringify(job),'utf8');
      fs.renameSync(temp,file);
    },
  };
}

export function createBackground(dir=PATHS.local,entry=worker){
  const store=jobStore(dir);
  const busy=()=>{const job=store.read();return Boolean(job&&!job.done);};
  return {
    busy,
    preview:(settings,account)=>describe(planFor(settings),Boolean(account),true),
    status(){
      const job=store.read();
      if(!job)return '';
      const heading=job.done?'最近后台任务':'后台任务';
      if(!job.target)return heading+' · '+job.message;
      return heading+' · '+describe(job.target,job.temporary)+'\n'+job.message+
        ' · 刷新 '+job.refreshes+' 次 · 提交 '+job.submitted+' 次 · 更新于 '+beijingMinute(job.updated);
    },
    stop(){
      const job=store.read();
      if(!job||job.done)return '当前没有运行中的后台预约。';
      try{fs.writeFileSync(store.marker(job.id),'');}
      catch{return '停止请求写入失败，请检查目录权限和 /jobs。';}
      return '已请求停止后台任务。输入 /jobs 核对结果，已发出的预约不会撤销。';
    },
    async start(settings,account){
      if(busy())throw new Stop('BUSY',busyMessage);
      const target=planFor(settings);
      const credentials=account?{username:account.credentials?.username,password:account.credentials?.password}:null;
      if(account&&(!credentials.username||!credentials.password))
        throw new Stop('ACCOUNT','请重新输入本次 UIS 账号，或用 /default 切回默认登录。');
      // No passwords, tokens or room data in the command line or environment.
      const id=randomUUID();
      const child=fork(entry,[],{detached:true,windowsHide:true,execArgv:[],
        stdio:['ignore','ignore','ignore','ipc']});
      return new Promise((resolve,reject)=>{
        let settled=false;
        const fail=()=>finish(new Stop('START_FAILED',startupError));
        const timer=setTimeout(fail,12000);
        function finish(error){
          if(settled)return;
          settled=true;
          clearTimeout(timer);
          child.off('exit',fail);
          if(child.connected)child.disconnect();
          child.unref();
          if(error)reject(error);
          else resolve('后台任务已启动，可以退出终端。输入 /jobs 看进度，/bgstop 停止后台。');
        }
        child.once('error',fail);
        child.once('exit',fail);
        child.once('message',reply=>{
          if(reply?.id!==id)return fail();
          if(reply.busy)return finish(new Stop('BUSY',busyMessage));
          if(!reply.ready)return fail();
          finish();
        });
        child.send({id,target,credentials},error=>{if(error)fail();});
      });
    },
  };
}

export const background=createBackground();
