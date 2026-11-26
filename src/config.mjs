import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PATHS = {
  root, config: path.join(root,'config.json'), configExample:path.join(root,'config.example.json'),
  local:path.join(root,'.local'), profile:path.join(root,'.local','browser-profile'),
  session:path.join(root,'.local','session.json'), credentials:path.join(root,'.local','credentials.json'),
  password:path.join(root,'.local','password.dpapi'), logs:path.join(root,'logs'),
  verified:path.join(root,'.local','verified-v2.json'), lock:path.join(root,'.local','browser-v2.lock'),
  parallelSession:path.join(root,'.local','parallel-session.json'),
};
export const SITE = {
  origin:'https://libsrs.fudan.edu.cn',
  login:'https://libsrs.fudan.edu.cn/h5/index.html#/login',
  home:'https://libsrs.fudan.edu.cn/h5/index.html#/home',
  seats:'https://libsrs.fudan.edu.cn/h5/index.html#/SeatScreening/1',
};
export const ALLOWED_SEATS = Object.freeze(['039','037','038','040']);
export function readJson(file) { return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')); }
export function ensureDirectories() {
  fs.mkdirSync(PATHS.local,{recursive:true});
  fs.mkdirSync(PATHS.logs,{recursive:true});
}
export function isDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
}
export function loadConfig() {
  return normalizeConfig({...readJson(PATHS.configExample),...(fs.existsSync(PATHS.config)?readJson(PATHS.config):{})});
}
// Validates a merged (example + local) config object; throws a user-facing message on error.
export function normalizeConfig(config) {
  if(!Array.isArray(config.seat_priority)) throw new Error('仅允许座位039、037、038、040。');
  config.seat_priority = config.seat_priority.map(s=>String(s).padStart(3,'0'));
  if(config.area !== '研习空间(203)' || config.building !== '理科馆' || config.floor !== '二层')
    throw new Error('目标必须为理科馆二层研习空间(203)，请检查 config.json。');
  if(!config.seat_priority.length || new Set(config.seat_priority).size !== config.seat_priority.length ||
    config.seat_priority.some(s=>!ALLOWED_SEATS.includes(s))) throw new Error('仅允许座位039、037、038、040。');
  if(config.target_date !== 'today' && !isDate(config.target_date)) throw new Error('target_date 必须为 today 或有效的 YYYY-MM-DD。');
  if(!/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(config.release_time)) throw new Error('release_time 格式错误。');
  if(!['direct','system'].includes(config.network_mode)) throw new Error('network_mode 必须为 direct 或 system。');
  if(!Number.isInteger(config.release_weekday) || config.release_weekday<0 || config.release_weekday>6) throw new Error('release_weekday 错误。');
  if(!Number.isInteger(config.parallel_workers)||config.parallel_workers<1||config.parallel_workers>5)throw new Error('parallel_workers 必须为1至5。');
  validatePolling(config);
  return config;
}
export function validatePolling(config){
  for(const [key,min,max] of [['poll_window_ms',1000,30000],['poll_interval_ms',500,10000],
    ['poll_jitter_ms',0,1000],['poll_global_gap_ms',250,10000]]){
    if(!Number.isInteger(config[key])||config[key]<min||config[key]>max)throw new Error(key+' 必须为 '+min+' 至 '+max+' 的整数毫秒。');
  }
}
export function hasFlag(name) { return process.argv.slice(2).includes(name); }
export function shanghaiDateParts(date=new Date()) {
  return Object.fromEntries(new Intl.DateTimeFormat('en-CA',{
    timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',
    minute:'2-digit',second:'2-digit',hourCycle:'h23',weekday:'short',
  }).formatToParts(date).map(({type,value})=>[type,value]));
}
export function targetDate(config,now=new Date()) {
  const p=shanghaiDateParts(now);
  return config.target_date==='today' ? p.year+'-'+p.month+'-'+p.day : config.target_date;
}
export function nextRelease(config,now=new Date()) {
  const p=shanghaiDateParts(now);
  return new Date(p.year+'-'+p.month+'-'+p.day+'T'+config.release_time+'+08:00');
}
export function localTimestamp(date=new Date()) {
  const p=shanghaiDateParts(date);
  return p.year+p.month+p.day+'-'+p.hour+p.minute+p.second;
}
export function scheduledRelease(config,now=new Date()) {
  const days={Sun:0,Mon:1,Tue:2,Wed:3,Thu:4,Fri:5,Sat:6};
  if(days[shanghaiDateParts(now).weekday]!==config.release_weekday) throw new Error('今天不是开放日；检查请运行“演练预约”。');
  const release=nextRelease(config,now);
  if(now-release>90000) throw new Error('已错过08:00启动窗口，自动任务退出；不会补跑过时预约。');
  if(release-now>15*60000) throw new Error('请在开放前15分钟内启动定时预约。');
  return release;
}
