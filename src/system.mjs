// Read-only system inspection and validated config updates for FDLIB OS.
import fs from 'node:fs';
import path from 'node:path';
import {PATHS,ALLOWED_SEATS,readJson,normalizeConfig} from './config.mjs';
import {browserPath} from './browser.mjs';

export function sessionInfo(file=PATHS.parallelSession,now=Date.now()){
  if(!fs.existsSync(file))return {exists:false,complete:false,savedAt:null,ageMs:null};
  try{
    const snapshot=readJson(file),savedAt=Date.parse(snapshot.savedAt);
    return {exists:true,complete:Boolean(snapshot.sessionStorage?.token),
      savedAt:Number.isFinite(savedAt)?savedAt:null,ageMs:Number.isFinite(savedAt)?now-savedAt:null};
  }catch{return {exists:true,complete:false,savedAt:null,ageMs:null};}
}

export function summarizeRun(record,file){
  const results=Array.isArray(record.results)?record.results:[];
  return {file,kind:record.version===3?'parallel':'single',mode:record.mode,status:record.status,
    startedAt:record.startedAt,finishedAt:record.finishedAt,winners:record.winners||[],
    submitted:Number(record.submitted)||0,needsReview:Boolean(record.needsReview),stopReason:record.stopReason||null,
    refreshes:results.reduce((sum,r)=>sum+(Number(r.refreshCount)||0),0),
    seats:results.map(r=>({seat:r.seat,status:r.status,free:r.free,refreshCount:r.refreshCount||0,sent:r.sent||0})),
    message:record.message||null};
}
export function lastRun(dir=PATHS.logs){
  try{return summarizeRun(readJson(path.join(dir,'latest-parallel.json')),'latest-parallel.json');}catch{return null;}
}
export function readRuns(dir=PATHS.logs,limit=10){
  let files;
  try{files=fs.readdirSync(dir).filter(f=>/^run-(parallel|v2)-\d{8}-\d{6}\.json$/.test(f));}catch{return [];}
  const stamp=f=>f.match(/(\d{8}-\d{6})\.json$/)[1];
  files.sort((a,b)=>stamp(b).localeCompare(stamp(a)));
  return files.slice(0,limit).map(file=>{
    try{return summarizeRun(readJson(path.join(dir,file)),file);}catch{return {file,status:'unreadable',winners:[],seats:[]};}
  });
}
// Reads only the tail of the log so a large booking.log never stalls the shell.
export function tailLog(file=path.join(PATHS.logs,'booking.log'),lines=20){
  let fd;
  try{
    fd=fs.openSync(file,'r');
    const size=fs.fstatSync(fd).size,length=Math.min(size,128*1024),buffer=Buffer.alloc(length);
    fs.readSync(fd,buffer,0,length,size-length);
    const all=buffer.toString('utf8').split(/\r?\n/).filter(Boolean);
    if(size>length)all.shift();
    return all.slice(-lines);
  }catch{return [];}
  finally{if(fd!==undefined)fs.closeSync(fd);}
}
export function browserInfo(){
  try{const file=browserPath();return {ok:true,name:/msedge/i.test(file)?'Microsoft Edge':/chrome/i.test(file)?'Google Chrome':path.basename(file),file};}
  catch{return {ok:false,name:null,file:null};}
}
export function systemStatus({loadConfig,now=Date.now(),paths=PATHS}={}){
  let config=null,configError=null;
  try{config=loadConfig();}catch(error){configError=error.message;}
  return {config,configError,session:sessionInfo(paths.parallelSession,now),browser:browserInfo(),
    credentials:fs.existsSync(paths.password),last:lastRun(paths.logs)};
}

const CONFIG_KEYS={
  workers:['parallel_workers','并发路数（1-5）'],interval:['poll_interval_ms','每路刷新间隔毫秒（500-10000）'],
  jitter:['poll_jitter_ms','随机抖动毫秒（0-1000）'],gap:['poll_global_gap_ms','全局刷新间隔毫秒（250-10000）'],
};
export const CONFIG_USAGE=[
  'config                         查看当前配置',
  'config seats 038 039 037 040   设置座位优先级（仅限 '+ALLOWED_SEATS.join('/')+'）',
  ...Object.entries(CONFIG_KEYS).map(([name,[,desc]])=>('config '+name+' <数值>').padEnd(31)+desc),
];
export function parseConfigCommand(args){
  const [name,...values]=args;
  if(name==='seats'){
    if(!values.length)throw new Error('请提供座位，例如：config seats 038 039 037 040');
    const seats=values.flatMap(v=>v.split(/[,，]/)).filter(Boolean).map(v=>/^\d{1,3}$/.test(v)?v.padStart(3,'0'):v);
    return {seat_priority:seats};
  }
  if(CONFIG_KEYS[name]){
    if(values.length!==1||!/^\d+$/.test(values[0]))throw new Error('请提供整数，例如：config '+name+' '+(name==='workers'?'4':'500'));
    return {[CONFIG_KEYS[name][0]]:Number(values[0])};
  }
  throw new Error('未知配置项：'+(name??'')+'。可用：seats、'+Object.keys(CONFIG_KEYS).join('、'));
}
// Validate the fully merged result before writing; write atomically so a crash never leaves half a file.
export function updateConfig(patch,{file=PATHS.config,example=PATHS.configExample}={}){
  const current=fs.existsSync(file)?readJson(file):{};
  const next={...current,...patch};
  normalizeConfig({...readJson(example),...next});
  const temp=file+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(next,null,2)+'\n','utf8');
  fs.renameSync(temp,file);
  return next;
}
