import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PATHS,ALLOWED_SEATS,loadConfig,ensureDirectories,readJson,targetDate,scheduledRelease,localTimestamp } from './config.mjs';
import { launchBrowser,openReservation,saveSession,screenshot } from './browser.mjs';
import { Stop } from './policy.mjs';
import { observeStudy,installSubmissionGuard,enterStudy,openBoundStudy,inspectStudy,submitOnce } from './flow.mjs';

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const scope=config=>[config.building,config.floor,config.area,...config.seat_priority].join('|');
function cachedBinding(config){
  try{const saved=readJson(PATHS.verified);return saved.scope===scope(config)?saved.binding:null;}catch{return null;}
}
export function parseMode(args){
  const known=new Set(['--check','--dry-run','--submit','--now','--headless','--parallel','--watch','--continuous']);
  const validSeat=a=>/^--seat=\d{3}$/.test(a)&&ALLOWED_SEATS.includes(a.slice(7));
  if(args.some(a=>!known.has(a)&&!validSeat(a))||args.filter(a=>a.startsWith('--seat=')).length>1)throw new Error('未知参数。可用 --check、--dry-run、--submit、--now、--headless、--parallel、--watch、--seat=042（支持001至046）。');
  if(args.filter(a=>['--check','--dry-run','--submit'].includes(a)).length>1)throw new Error('检查、演练、提交模式不能同时使用。');
  if(args.includes('--now')&&!args.includes('--submit'))throw new Error('--now 仅用于显式 --submit。');
  if(args.includes('--watch')&&!args.includes('--parallel'))throw new Error('--watch 需要 --parallel，可配合 --check 或 --dry-run。');
  if(args.includes('--continuous')&&!args.includes('--parallel'))throw new Error('--continuous 需要 --parallel，立即持续运行至成功或手动停止。');
  return args.includes('--submit')?'submit':args.includes('--dry-run')?'dry-run':'check';
}
export async function run(args=process.argv.slice(2)){
  if(args.includes('--parallel')){
    try{
      const mode=parseMode(args);
      if(mode!=='submit')return await (await import('./parallel.mjs')).runParallel(args,mode);
      // Legacy submit flags must not race different seats. Preserve the original
      // scheduled window for one-shot jobs and use the menu's ordered loop otherwise.
      if(!args.includes('--continuous'))return run(args.filter(a=>!['--parallel','--watch'].includes(a)));
      const settings=loadConfig(),seat=args.find(a=>a.startsWith('--seat='));
      if(seat)settings.seat_priority=[seat.slice(7)];
      const {bookFromMenu}=await import('./cli.mjs');
      const result=await bookFromMenu({settings});
      console.log('按序预约结束，已提交 '+result.submitted+' 次。'+
        (result.status==='success'?'已核实座位 '+result.winners[0]:'请核对预约记录。'));
      if(result.status!=='success')process.exitCode=1;
      return result;
    }
    catch{console.error('并发参数或配置错误，请检查命令和 config.json。');process.exitCode=1;return;}
  }
  ensureDirectories();
  let browser,guard,report;
  const record={version:2,startedAt:new Date().toISOString(),status:'starting',submitted:0};
  const log=message=>{
    const line='['+new Date().toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'] '+message;
    console.log(line);fs.appendFileSync(path.join(PATHS.logs,'booking.log'),line+'\n','utf8');
  };
  try{
    const mode=parseMode(args),config=loadConfig(),scheduled=mode==='submit'&&!args.includes('--now');
    const seatArg=args.find(a=>a.startsWith('--seat='));
    if(seatArg)config.seat_priority=[seatArg.slice(7)];
    record.mode=mode;record.scope=scope(config);
    if(args.includes('--headless'))config.headless=true;
    const release=scheduled?scheduledRelease(config):null;
    const target=targetDate(config);
    // Old fixed dates must never silently carry over into next Monday's task.
    if(scheduled&&config.target_date!=='today')throw new Stop('FIXED_DATE','周一任务要求 target_date 为 today，拒绝补跑固定日期。');
    log('v2：'+config.area+'；仅 '+config.seat_priority.join(' → ')+'；模式 '+mode+'。');
    log(config.network_mode==='direct'?'仅预约浏览器直连，不修改系统 VPN/代理。':'预约浏览器使用系统网络设置。');
    browser=await launchBrowser(config);
    const {context,page}=browser;
    guard=await installSubmissionGuard(context,{submit:mode==='submit'});
    const observer=observeStudy(page);
    await openReservation(page,config,log);
    let binding=cachedBinding(config);
    if(binding)await openBoundStudy(page,config,observer,binding,target);
    else binding=await enterStudy(page,config,observer);
    // This is route/data verification only, not a claim of successful booking.
    fs.writeFileSync(PATHS.verified,JSON.stringify({version:2,scope:scope(config),binding,
      routeVerifiedAt:new Date().toISOString(),submitVerified:false},null,2),'utf8');
    await saveSession(page);
    if(scheduled){
      log('登录及203房间数据已核验；等待上海时间 '+config.release_time+'，现阶段不选座、不提交。');
      let lastMinute;
      while(Date.now()<release.getTime()){
        if(page.isClosed())throw new Stop('BROWSER_CLOSED','浏览器已关闭，停止等待。');
        const remain=release.getTime()-Date.now(),minute=Math.ceil(remain/60000);
        if(minute!==lastMinute){lastMinute=minute;log('距离开放约 '+Math.ceil(remain/1000)+' 秒。');}
        await sleep(Math.min(remain,1000));
      }
      scheduledRelease(config);
      record.refreshedAt=new Date().toISOString();
      log('开放时刻已到：刷新研习周期与座位数据。');
      await openBoundStudy(page,config,observer,binding,target);
    }
    // Only unpublished-period/not-open states get a few read refreshes.
    // Never loop on full, a submitted request, or an ambiguous result.
    for(let read=0;read<3;read++){
      try{report=await inspectStudy(page,config,observer,target,{select:mode!=='check',log});}
      catch(error){
        if(!(scheduled&&error.code==='PERIOD_UNAVAILABLE'&&read<2&&Date.now()-release<10000))throw error;
      }
      const unpublished=!report||report.status==='not_open';
      if(!scheduled||!unpublished||read===2||Date.now()-release>=10000)break;
      log('新周期尚未开放，1秒后重新读取（不提交）。');
      await sleep(1000);
      await openBoundStudy(page,config,observer,binding,target);
    }
    if(!report)throw new Stop('PERIOD_UNAVAILABLE','新周期尚未出现，程序退出。');
    record.report=report;record.status=report.status;
    if(report.status==='full')log('研习空间(203)已满：目标周期空闲座位为0。未提交预约，程序退出。');
    else if(report.status==='allowed_full')log(config.seat_priority.join('、')+'不可用；不选择其他座位，程序退出。');
    else if(mode==='check')log('只读检查完成：可用指定座位 '+report.available.filter(s=>config.seat_priority.includes(s)).join('、')+'；未选座、未提交。');
    else if(!report.submitReady)log('当前不具备预约条件：'+report.buttonText+'；'+report.permissions+'。未提交，程序退出。');
    else if(mode==='dry-run')log('演练完成：选中 '+report.candidate+'，预约按钮可用；请求保护已启用，未提交预约。');
    else{
      if(scheduled)scheduledRelease(config);
      log('提交前校验通过，仅提交一次：'+report.candidate+'。');
      record.submitStartedAt=new Date().toISOString();
      const result=await submitOnce(page,config,report,guard,{timeout:config.page_timeout_ms});
      record.status=result.status;
      log((result.status==='success'?'预约成功：':'网站提示预约失败：')+result.message);
      if(result.status!=='success')process.exitCode=1;
    }
    record.screenshot=await screenshot(page,'v2-'+record.status);
  }catch(error){
    record.status=error.code||'ERROR';
    // Unexpected Playwright errors may contain URLs or input call logs. Do not persist those.
    const message=error instanceof Stop?error.message:
      error.name==='TimeoutError'?'页面等待超时；请查看本地截图，不能据此认为已满或成功。':
      /^(今天不是|已错过|请在开放|未知参数|检查、|--now|已有登录|登录会话|认证或|浏览器已关闭|目标必须|仅允许|未找到)/.test(error.message)?error.message:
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
