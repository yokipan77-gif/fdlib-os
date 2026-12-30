import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PATHS,ALLOWED_SEATS,loadConfig,ensureDirectories,readJson,targetDate,localTimestamp } from './config.mjs';
import { launchBrowser,openReservation,saveSession,screenshot } from './browser.mjs';
import { STUDY_READ_ONLY } from './catalog.mjs';
import { Stop } from './policy.mjs';
import { observeStudy,installSubmissionGuard,enterStudy,openBoundStudy,inspectStudy } from './flow.mjs';

const scope=config=>[config.building,config.floor,config.area,...config.seat_priority].join('|');
function cachedBinding(config){
  try{const saved=readJson(PATHS.verified);return saved.scope===scope(config)?saved.binding:null;}catch{return null;}
}
export function parseMode(args){
  if(args.includes('--submit'))throw new Stop('READ_ONLY',STUDY_READ_ONLY);
  const known=new Set(['--check','--dry-run','--headless','--parallel','--watch','--continuous']);
  const validSeat=a=>/^--seat=\d{3}$/.test(a)&&ALLOWED_SEATS.includes(a.slice(7));
  if(args.some(a=>!known.has(a)&&!validSeat(a))||args.filter(a=>a.startsWith('--seat=')).length>1)throw new Error('未知参数。可用 --check、--dry-run、--headless、--parallel、--watch、--seat=042（支持001至046）。');
  if(args.filter(a=>['--check','--dry-run'].includes(a)).length>1)throw new Error('检查、演练模式不能同时使用。');
  if(args.includes('--watch')&&!args.includes('--parallel'))throw new Error('--watch 需要 --parallel，可配合 --check 或 --dry-run。');
  if(args.includes('--continuous')&&!args.includes('--parallel'))throw new Error('--continuous 需要 --parallel，持续查询至有空位或手动停止。');
  return args.includes('--dry-run')?'dry-run':'check';
}
export async function run(args=process.argv.slice(2)){
  let mode;
  try{mode=parseMode(args);}
  catch(error){console.error(error.message);process.exitCode=1;return;}
  if(args.includes('--parallel'))return (await import('./parallel.mjs')).runParallel(args,mode);
  ensureDirectories();
  let browser,guard,report;
  const record={version:2,startedAt:new Date().toISOString(),status:'starting',submitted:0};
  const log=message=>{
    const line='['+new Date().toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'] '+message;
    console.log(line);fs.appendFileSync(path.join(PATHS.logs,'booking.log'),line+'\n','utf8');
  };
  try{
    const config=loadConfig();
    const seatArg=args.find(a=>a.startsWith('--seat='));
    if(seatArg)config.seat_priority=[seatArg.slice(7)];
    record.mode=mode;record.scope=scope(config);
    if(args.includes('--headless'))config.headless=true;
    const target=targetDate(config);
    log('v2：'+config.area+'；仅 '+config.seat_priority.join(' → ')+'；模式 '+mode+'。');
    log(config.network_mode==='direct'?'仅预约浏览器直连，不修改系统 VPN/代理。':'预约浏览器使用系统网络设置。');
    browser=await launchBrowser(config);
    const {context,page}=browser;
    guard=await installSubmissionGuard(context);
    const observer=observeStudy(page);
    await openReservation(page,config,log);
    let binding=cachedBinding(config);
    if(binding)await openBoundStudy(page,config,observer,binding,target);
    else binding=await enterStudy(page,config,observer);
    // This is route/data verification only, not a claim of successful booking.
    fs.writeFileSync(PATHS.verified,JSON.stringify({version:2,scope:scope(config),binding,
      routeVerifiedAt:new Date().toISOString(),submitVerified:false},null,2),'utf8');
    await saveSession(page);
    report=await inspectStudy(page,config,observer,target,{select:mode==='dry-run',log});
    record.report=report;record.status=report.status;
    if(report.status==='full')log('研习空间(203)已满：目标周期空闲座位为0。未提交预约，程序退出。');
    else if(report.status==='allowed_full')log(config.seat_priority.join('、')+'不可用；不选择其他座位，程序退出。');
    else if(mode==='check')log('只读检查完成：可用指定座位 '+report.available.filter(s=>config.seat_priority.includes(s)).join('、')+'；未选座、未提交。');
    else if(!report.submitReady)log('当前不具备预约条件：'+report.buttonText+'；'+report.permissions+'。未提交，程序退出。');
    else log('演练完成：选中 '+report.candidate+'，预约按钮可用；请求保护已启用，未提交预约。');
    record.screenshot=await screenshot(page,'v2-'+record.status);
  }catch(error){
    record.status=error.code||'ERROR';
    // Unexpected Playwright errors may contain URLs or input call logs. Do not persist those.
    const message=error instanceof Stop?error.message:
      error.name==='TimeoutError'?'页面等待超时；请查看本地截图，不能据此认为已满或成功。':
      /^(已有登录|登录会话|认证或|浏览器已关闭|目标必须|仅允许|未找到)/.test(error.message)?error.message:
      '程序未完成，已停止。错误类型：'+error.name+'；请检查网络、配置和登录状态。';
    record.message=message;log(message);
    if(browser)record.screenshot=await screenshot(browser.page,'v2-error');
    process.exitCode=1;
  }finally{
    record.submitted=guard?.sent||0;record.blocked=guard?.blocked||0;record.finishedAt=new Date().toISOString();
    if(browser){await saveSession(browser.page).catch(()=>{});await browser.close().catch(()=>{});}
    fs.writeFileSync(path.join(PATHS.logs,'latest-v2.json'),JSON.stringify(record,null,2),'utf8');
    fs.writeFileSync(path.join(PATHS.logs,'run-v2-'+localTimestamp()+'.json'),JSON.stringify(record,null,2),'utf8');
    log('本次发送预约请求 '+record.submitted+' 次；报告：logs/latest-v2.json。');
  }
  return record;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await run();
