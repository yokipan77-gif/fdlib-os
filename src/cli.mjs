#!/usr/bin/env node
// FDLIB OS — 复旦图书馆预约系统 interactive shell. Developer: yoki
// Interactive: node src/cli.mjs    One-shot: node src/cli.mjs <command> (e.g. status, check, book)
import fs from 'node:fs';
import readline from 'node:readline';
import {pathToFileURL} from 'node:url';
import {PATHS,loadConfig} from './config.mjs';
import {runParallel,prepareParallelSession} from './parallel.mjs';
import {runDoctor} from './doctor.mjs';
import {colorEnabled,createTheme,banner,section,rows,formatAge,formatDuration,formatTime,statusLabel,modeLabel,paintLog,padEnd,displayWidth} from './ui.mjs';
import {systemStatus,readRuns,tailLog,parseConfigCommand,updateConfig,CONFIG_USAGE} from './system.mjs';

export const VERSION='3.0.0';
const PROMPT_HOST='yoki@fdlib';

// ---------------------------------------------------------------- tasks
const defaultServices={hasSession:()=>fs.existsSync(PATHS.parallelSession),prepare:prepareParallelSession,run:runParallel};

// Headless runs reuse the saved session; a missing or expired session opens the visible login window once.
async function withSession(args,mode,{signal,log=console.log}={},services=defaultServices){
  const config=loadConfig();
  signal?.throwIfAborted();
  if(!services.hasSession())await services.prepare(config,{signal,log});
  signal?.throwIfAborted();
  let result=await services.run(args,mode,{signal,log,setExitCode:false});
  if(!signal?.aborted&&result.needsLogin&&result.submitted===0){
    log('登录态需要更新，正在打开认证窗口；登录完成后自动继续。');
    await services.prepare(config,{signal,log});
    signal?.throwIfAborted();
    result=await services.run(args,mode,{signal,log,setExitCode:false});
  }
  return result;
}
export const bookFromMenu=(options,services)=>withSession(['--parallel','--submit','--now','--continuous','--headless'],'submit',options,services);
export const checkFromMenu=(options,services)=>withSession(['--parallel','--check','--headless'],'check',options,services);
export const dryRunFromMenu=(options,services)=>withSession(['--parallel','--dry-run','--headless'],'dry-run',options,services);
export async function loginFromMenu({signal,log=console.log}={},services=defaultServices){
  await services.prepare(loadConfig(),{signal,log});
  return {status:'logged_in'};
}
export async function doctorFromMenu({log=console.log}={}){
  return {status:await runDoctor({log,error:log})?'ok':'failed'};
}

// ---------------------------------------------------------------- command table
export const COMMANDS=[
  {key:'1',name:'book',aliases:['预约'],label:'进行预约',desc:'立即四路并发，持续刷新至成功或手动停止',task:'book',taskLabel:'预约'},
  {key:'3',name:'check',aliases:['检查'],label:'只读检查',desc:'查询一轮座位状态，不选座、不提交',task:'check',taskLabel:'检查'},
  {key:'4',name:'dry',aliases:['dry-run','演练'],label:'演练预约',desc:'选座演练，网络层拦截预约请求',task:'dry',taskLabel:'演练'},
  {key:'5',name:'login',aliases:['登录'],label:'更新登录',desc:'打开认证窗口，刷新四路登录态',task:'login',taskLabel:'登录'},
  {key:'6',name:'doctor',aliases:['诊断'],label:'网络诊断',desc:'检查学校站点直连可达性',task:'doctor',taskLabel:'网络诊断'},
  {key:'7',name:'status',aliases:['st','状态'],label:'系统状态',desc:'登录态、配置、浏览器、上次结果'},
  {key:'8',name:'history',aliases:['hist','记录'],label:'运行记录',desc:'最近 10 次运行结果'},
  {key:'9',name:'config',aliases:['cfg','配置'],label:'配置',desc:'查看或修改座位优先级与刷新参数'},
  {key:'2',name:'exit',aliases:['quit','q','退出'],label:'退出',desc:'运行中会先停止任务并清理'},
];
const EXTRA=[
  {name:'logs',aliases:['log','日志'],usage:'logs [行数]',desc:'查看 booking.log 最近记录'},
  {name:'help',aliases:['h','?','帮助'],usage:'help',desc:'显示全部命令'},
  {name:'menu',aliases:['m','菜单'],usage:'menu',desc:'重新显示主菜单'},
  {name:'clear',aliases:['cls'],usage:'clear',desc:'清屏'},
  {name:'version',aliases:['v','ver'],usage:'version',desc:'显示版本'},
  {name:'stop',aliases:['0'],usage:'0 / stop',desc:'停止运行中的任务并返回菜单'},
];
const LOOKUP=new Map();
for(const c of [...COMMANDS,...EXTRA])for(const k of [c.key,c.name,...c.aliases].filter(Boolean))LOOKUP.set(k.toLowerCase(),c.name);
export const resolveCommand=word=>LOOKUP.get(String(word||'').toLowerCase())||null;
const TASK_OF=Object.fromEntries(COMMANDS.filter(c=>c.task).map(c=>[c.name,c]));
const READ_ONLY=new Set(['status','history','logs','help','menu','clear','version']);

// ---------------------------------------------------------------- renderers
function seatsOf(config){return config?config.seat_priority.slice(0,config.parallel_workers):[];}

export function renderMenu(t){
  const width=Math.max(...COMMANDS.map(c=>displayWidth(c.key+'、'+c.label)));
  const lines=[section(t,'主菜单')];
  for(const c of COMMANDS)lines.push('  '+padEnd(t.cyan(c.key+'、'+c.label),width)+'  '+t.gray(c.desc));
  lines.push(t.gray('  命令：help · logs · config seats 038 039 · clear　｜　运行中输入 0 停止、2 退出'));
  return lines.join('\n');
}
export function renderHelp(t){
  const lines=[section(t,'命令手册'),t.bold('  菜单编号与命令等价，中英文别名均可：')];
  const entry=(usage,desc)=>'  '+t.cyan(padEnd(usage,26))+desc;
  for(const c of COMMANDS)lines.push(entry(c.key+' / '+c.name+(c.aliases[0]?' / '+c.aliases[0]:''),c.desc));
  for(const c of EXTRA)lines.push(entry(c.usage,c.desc));
  lines.push('',t.bold('  配置：'),...CONFIG_USAGE.map(u=>'  '+t.gray(u)));
  lines.push('',t.bold('  一次性命令（适合脚本/计划任务）：'),
    '  '+t.gray('node src/cli.mjs status | history | check | dry | book | login | doctor | logs 50'),
    '  '+t.gray('或在项目目录运行 fdlib.cmd <命令>'));
  lines.push('',t.bold('  安全边界：'),
    '  '+t.gray('· 每次尝试只发一个预约请求；结果未知不会重发；不取消、不签到、不改约其他座位。'),
    '  '+t.gray('· 运行中仍可输入 status / history / logs / help 等只读命令。'));
  return lines.join('\n');
}
function sessionText(t,session){
  if(!session.exists)return t.yellow('未保存')+t.gray('（首次任务会打开认证窗口）');
  if(!session.complete)return t.red('不完整')+t.gray('（输入 5 重新登录）');
  return t.green('已保存')+t.gray(' · '+formatAge(session.ageMs)+(session.ageMs>12*3600000?'，可能已过期，失效时会自动打开认证窗口':''));
}
function runText(t,run){
  if(!run)return t.gray('暂无');
  const parts=[formatTime(run.startedAt),modeLabel(run.mode),statusLabel(t,run.status)];
  if(run.winners.length)parts.push('座位 '+run.winners.join('、'));
  parts.push('刷新 '+run.refreshes+' 次','请求 '+run.submitted+' 次');
  return parts.join(t.gray(' · '));
}
export function renderStatus(t,status,{compact=false}={}){
  const {config,configError,session,browser,credentials,last}=status;
  const pairs=[];
  if(configError)pairs.push(['配置',t.red('错误：'+configError)]);
  else{
    pairs.push(['目标',config.building+config.floor+config.area]);
    pairs.push(['座位',seatsOf(config).join(t.gray(' → '))+t.gray('（'+seatsOf(config).length+' 路并发）')]);
  }
  pairs.push(['登录态',sessionText(t,session)]);
  if(!compact){
    pairs.push(['浏览器',browser.ok?t.green(browser.name):t.red('未找到 Edge/Chrome')]);
    pairs.push(['自动登录',credentials?t.green('凭据已保存（DPAPI 加密）'):t.gray('未保存，可运行“保存凭据.cmd”')]);
    if(config){
      pairs.push(['刷新节奏','每路 ≥'+config.poll_interval_ms+'ms ±'+config.poll_jitter_ms+'ms · 全局 ≥'+config.poll_global_gap_ms+'ms']);
      pairs.push(['网络',config.network_mode==='direct'?'direct（仅预约浏览器直连，不改系统代理）':'system（使用系统网络设置）']);
    }
  }
  pairs.push(['上次运行',runText(t,last)]);
  return (compact?'':section(t,'系统状态')+'\n')+rows(t,pairs);
}
export function renderHistory(t,runs){
  const lines=[section(t,'运行记录')];
  if(!runs.length)return lines.concat(t.gray('  暂无记录。')).join('\n');
  lines.push(t.gray('  '+padEnd('时间',16)+padEnd('类型',6)+padEnd('结果',14)+'详情'));
  for(const r of runs){
    const detail=[r.winners?.length?'座位 '+r.winners.join('、'):'',r.kind==='parallel'?'刷新 '+r.refreshes:'单路','请求 '+(r.submitted??0)].filter(Boolean).join(' · ');
    lines.push('  '+padEnd(formatTime(r.startedAt),16)+padEnd(modeLabel(r.mode),6)+padEnd(statusLabel(t,r.status),14)+t.gray(detail));
  }
  lines.push(t.gray('  完整报告位于 logs/ 目录；latest-parallel.json 为最近一次四路运行。'));
  return lines.join('\n');
}
export function renderConfig(t,config){
  return [section(t,'配置'),rows(t,[
    ['座位优先级',config.seat_priority.join(' → ')],['并发路数',String(config.parallel_workers)],
    ['刷新间隔',config.poll_interval_ms+' ms'],['随机抖动',config.poll_jitter_ms+' ms'],['全局间隔',config.poll_global_gap_ms+' ms'],
    ['页面超时',config.page_timeout_ms+' ms'],['网络模式',config.network_mode],
  ]),t.gray('  修改：'),...CONFIG_USAGE.slice(1).map(u=>'  '+t.gray(u))].join('\n');
}
// Final, user-facing outcome of a task. Booking wording is deliberately conservative.
export function describeOutcome(kind,result){
  if(kind==='book'){
    if(result?.status==='success')return {level:'success',text:'预约成功！座位：'+(result.winners?.join('、')||'请查看预约记录')+'。已停止刷新。'};
    if(result?.needsReview)return {level:'warn',text:'预约结果需要核对，请查看预约记录。已停止刷新。'};
    return {level:'warn',text:'本次流程已结束，未确认预约成功。'};
  }
  if(kind==='check'||kind==='dry'){
    const open=(result?.results||[]).filter(r=>['available','ready'].includes(r.status)).map(r=>r.seat);
    const verb=kind==='check'?'只读检查':'演练';
    if(open.length)return {level:'success',text:verb+'完成：可约座位 '+open.join('、')+'。未提交预约。'};
    if(result?.status==='unavailable')return {level:'warn',text:verb+'完成：指定座位当前均已满或不可用。未提交预约。'};
    return {level:'warn',text:verb+'结束：'+(result?.message||'未发现可约座位，详见上方日志。')};
  }
  if(kind==='login')return {level:'success',text:'登录态已更新，可以开始预约。'};
  if(kind==='doctor')return result?.status==='ok'?{level:'success',text:'网络诊断通过。'}:{level:'error',text:'网络诊断未通过，请按上方提示检查。'};
  return {level:'info',text:'任务结束。'};
}
function failureText(kind,error){
  if(kind==='book')return '启动失败，请检查配置、网络或登录状态。';
  const message=String(error?.message||'');
  return (TASK_OF[kind]?.taskLabel||'任务')+'未完成：'+
    (/^[\u4e00-\u9fa5]/.test(message)?message:'请检查配置、网络或登录状态。');
}

// ---------------------------------------------------------------- interactive shell
export async function runCli({input=process.stdin,output=process.stdout,book=bookFromMenu,tasks={},signals=process,
  status=()=>systemStatus({loadConfig}),runs=()=>readRuns(),logTail=n=>tailLog(undefined,n),
  configStore={load:loadConfig,update:patch=>updateConfig(patch)},env=process.env}={}){
  const runners={book,check:checkFromMenu,dry:dryRunFromMenu,login:loginFromMenu,doctor:doctorFromMenu,...tasks};
  const terminal=Boolean(input.isTTY&&output.isTTY);
  const t=createTheme(colorEnabled(output,env));
  const rl=readline.createInterface({input,output,terminal,crlfDelay:Infinity,historySize:100});
  let active=null,exiting=false,finished=false,inputClosed=false,promptVisible=false,resolveDone;
  const done=new Promise(resolve=>{resolveDone=resolve;});
  const setTitle=text=>{if(terminal)output.write('\x1b]0;'+text+'\x07');};
  const prompt=()=>{
    if(finished||inputClosed||exiting)return;
    rl.setPrompt(active?t.magenta(PROMPT_HOST)+t.yellow(' ['+active.label+'中 · 0停止 2退出]')+' > ':t.magenta(PROMPT_HOST)+' > ');
    promptVisible=true;rl.prompt(true);
  };
  const clearPrompt=()=>{
    if(!promptVisible)return;
    if(terminal){readline.clearLine(output,0);readline.cursorTo(output,0);}
    else output.write('\n');
    promptVisible=false;
  };
  // Keep async progress messages away from the input line, preserving typed text.
  const log=message=>{
    const restore=promptVisible;
    clearPrompt();
    output.write(message+'\n');promptVisible=false;
    if(restore&&terminal)prompt();
  };
  const taskLog=message=>log(paintLog(t,String(message)));
  const menu=()=>{clearPrompt();rl.line='';rl.cursor=0;log('\n'+renderMenu(t));prompt();};
  const safely=(fn,fallback)=>{try{return fn();}catch{return fallback;}};
  const finish=()=>{
    if(finished)return;
    finished=true;log(t.gray('已退出。'));setTitle('FDLIB OS');rl.close();resolveDone();
  };
  const stop=(exit=false)=>{
    exiting ||= exit;
    if(!active){if(exiting)finish();return;}
    if(!active.controller.signal.aborted){
      log(t.yellow(exit?'正在停止任务并退出，请等待浏览器清理完成。':'正在停止任务，清理完成后返回菜单。'));
      active.controller.abort();
    }else if(exit)log(t.yellow('正在清理任务，完成后退出。'));
  };
  const interrupt=()=>{if(active)stop();else stop(true);};
  const terminate=()=>stop(true);

  const instant=(name,args)=>{
    if(name==='status')log(safely(()=>renderStatus(t,status()),t.red('无法读取系统状态。')));
    else if(name==='history')log(safely(()=>renderHistory(t,runs()),t.red('无法读取运行记录。')));
    else if(name==='logs'){
      const n=Math.min(200,Math.max(1,Number.parseInt(args[0],10)||20));
      const lines=safely(()=>logTail(n),[]);
      log(section(t,'最近日志（'+lines.length+' 行）')+'\n'+(lines.length?lines.map(l=>'  '+paintLog(t,l)).join('\n'):t.gray('  暂无日志。')));
    }
    else if(name==='help')log(renderHelp(t));
    else if(name==='menu')menu();
    else if(name==='version')log('FDLIB OS v'+VERSION+t.gray(' · Node '+process.version+' · 开发者：yoki'));
    else if(name==='clear'){if(terminal)output.write('\x1b[2J\x1b[3J\x1b[H');log(banner(t,{version:VERSION,art:terminal}));menu();}
    else if(name==='config'){
      if(!args.length){log(safely(()=>renderConfig(t,configStore.load()),t.red('配置读取失败，请检查 config.json。')));return;}
      if(active){log(t.yellow('任务运行中不能修改配置，请先输入 0 停止任务。'));return;}
      try{
        const patch=parseConfigCommand(args);configStore.update(patch);
        log(t.green('配置已保存：')+Object.entries(patch).map(([k,v])=>k+' = '+(Array.isArray(v)?v.join(' → '):v)).join('；'));
      }catch(error){log(t.red('未保存：'+error.message));}
    }
  };
  const start=command=>{
    const task={controller:new AbortController(),label:command.taskLabel,kind:command.task,startedAt:Date.now()};
    active=task;
    if(command.task==='book'){
      const seats=safely(()=>seatsOf(configStore.load()),[]);
      log(t.bold('准备预约：'+seats.join(' / ')+'。'));
      log(t.gray('运行期间输入 0 或按 Ctrl+C 停止并返回菜单；输入 2 停止并退出。'));
    }else log(t.bold('开始'+command.label+'。')+t.gray('输入 0 或按 Ctrl+C 可停止。'));
    setTitle('FDLIB OS · '+command.taskLabel+'中');
    prompt();
    // Do not await in the input handler: stop/exit must remain responsive.
    task.promise=(async()=>{
      let level='info';
      try{
        const result=await runners[command.task]({signal:task.controller.signal,log:taskLog});
        if(!task.controller.signal.aborted||result?.status==='success'){
          const outcome=describeOutcome(command.task,result);level=outcome.level;
          log((outcome.level==='success'?t.green:outcome.level==='error'?t.red:t.yellow)(outcome.text));
          if(command.task==='book'&&outcome.level==='success'&&terminal)output.write('\x07');
        }
      }catch(error){
        if(!task.controller.signal.aborted){level='error';log(t.red(failureText(command.task,error)));}
      }finally{
        if(task.controller.signal.aborted)log(t.gray(command.task==='book'||command.task==='dry'||command.task==='check'?
          '任务已停止。已发送的预约请求请以服务器结果或预约记录为准。':'任务已停止。'));
        log(t.gray('用时 '+formatDuration(Date.now()-task.startedAt)+'。'));
        setTitle('FDLIB OS'+(level==='success'?' · 完成':''));
        active=null;
        if(exiting||inputClosed)finish();
        else menu();
      }
    })();
  };
  const onLine=line=>{
    promptVisible=false;
    if(finished||exiting)return;
    const [word='',...args]=line.trim().split(/\s+/).filter(Boolean);
    if(!word){prompt();return;}
    const name=resolveCommand(word);
    if(name==='exit'){stop(true);return;}
    if(active){
      if(name==='stop')stop();
      else if(READ_ONLY.has(name)||(name==='config'&&!args.length))instant(name,args);
      else log(t.yellow(active.label+'任务正在运行，请输入 0 停止并返回菜单，或输入 2 退出。'));
      if(name!=='menu'&&name!=='clear')prompt();
      return;
    }
    if(name==='stop')log(t.gray('当前没有运行中的任务。'));
    else if(TASK_OF[name]){start(TASK_OF[name]);return;}
    else if(name)instant(name,args);
    else log(t.yellow('未知命令：'+word+'。输入 help 查看全部命令，或输入 1 预约、2 退出。'));
    if(name!=='menu'&&name!=='clear')prompt();
  };
  rl.on('line',onLine);
  rl.on('close',()=>{inputClosed=true;if(!finished)stop(true);});
  rl.on('SIGINT',interrupt);signals.on('SIGINT',interrupt);signals.on('SIGTERM',terminate);
  try{
    setTitle('FDLIB OS');
    log('\n'+banner(t,{version:VERSION,art:terminal}));
    log('\n'+safely(()=>renderStatus(t,status(),{compact:true}),t.red('  无法读取系统状态，请检查 config.json。')));
    log(t.gray('\n  输入 1 后立即执行四路并发预约，持续刷新，无自动截止时间；预约成功或手动停止后结束。'));
    menu();await done;
  }finally{
    rl.close();signals.off('SIGINT',interrupt);signals.off('SIGTERM',terminate);
  }
}

// ---------------------------------------------------------------- one-shot mode
export async function main(argv=process.argv.slice(2),{output=process.stdout,signals=process,env=process.env,
  runners:override={},status=()=>systemStatus({loadConfig}),runs=()=>readRuns(),logTail=n=>tailLog(undefined,n)}={}){
  if(!argv.length)return runCli();
  const t=createTheme(colorEnabled(output,env)),print=s=>output.write(s+'\n');
  const [word,...args]=argv,name=resolveCommand(word.replace(/^--?/,''));
  const runners={book:bookFromMenu,check:checkFromMenu,dry:dryRunFromMenu,login:loginFromMenu,doctor:doctorFromMenu,...override};
  if(TASK_OF[name]){
    const command=TASK_OF[name],controller=new AbortController(),abort=()=>controller.abort();
    signals.on('SIGINT',abort);signals.on('SIGTERM',abort);
    const startedAt=Date.now();
    try{
      const result=await runners[command.task]({signal:controller.signal,log:m=>print(paintLog(t,String(m)))});
      const outcome=describeOutcome(command.task,result);
      print((outcome.level==='success'?t.green:outcome.level==='error'?t.red:t.yellow)(outcome.text));
      const ok=command.task==='book'?result?.status==='success':command.task==='doctor'?result?.status==='ok':
        !['stopped','ERROR','INTERRUPTED'].includes(result?.status);
      return ok?0:1;
    }catch(error){
      print(t.red(controller.signal.aborted?'任务已停止。':failureText(command.task,error)));return 1;
    }finally{
      signals.off('SIGINT',abort);signals.off('SIGTERM',abort);
      print(t.gray('用时 '+formatDuration(Date.now()-startedAt)+'。'));
    }
  }
  if(name==='status'){print(renderStatus(t,status()));return 0;}
  if(name==='history'){print(renderHistory(t,runs()));return 0;}
  if(name==='logs'){const lines=logTail(Math.min(200,Math.max(1,Number.parseInt(args[0],10)||20)));print(lines.map(l=>paintLog(t,l)).join('\n')||'暂无日志。');return 0;}
  if(name==='version'){print('FDLIB OS v'+VERSION);return 0;}
  if(name==='config'){
    try{
      if(!args.length){print(renderConfig(t,loadConfig()));return 0;}
      const patch=parseConfigCommand(args);updateConfig(patch);print(t.green('配置已保存。'));return 0;
    }catch(error){print(t.red('未保存：'+error.message));return 1;}
  }
  if(name==='help'||name==='menu'){print(banner(t,{version:VERSION,art:false})+'\n\n'+renderHelp(t));return 0;}
  print(t.red('未知命令：'+word)+'。运行 node src/cli.mjs help 查看全部命令。');
  return 2;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{const code=await main();if(typeof code==='number')process.exitCode=code;}
  catch{console.error('无法启动 FDLIB OS，请检查 config.json 配置。');process.exitCode=1;}
}
