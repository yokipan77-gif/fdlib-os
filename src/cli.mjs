// Interactive CLI: fdlib, npm.cmd start or node src/cli.mjs
import fs from 'node:fs';
import readline from 'node:readline';
import {pathToFileURL} from 'node:url';
import {PATHS,loadConfig} from './config.mjs';
import {runParallel,prepareParallelSession} from './parallel.mjs';

export async function bookFromMenu({signal,log=console.log}={},services={
  hasSession:()=>fs.existsSync(PATHS.parallelSession),prepare:prepareParallelSession,run:runParallel,
}){
  const config=loadConfig();
  signal?.throwIfAborted();
  const args=['--parallel','--submit','--now','--continuous','--headless'];
  if(!services.hasSession())await services.prepare(config,{signal,log});
  signal?.throwIfAborted();
  let result=await services.run(args,'submit',{signal,log,setExitCode:false});
  if(!signal?.aborted&&result.needsLogin&&result.submitted===0){
    log('登录态需要更新，正在打开认证窗口；登录完成后自动继续。');
    await services.prepare(config,{signal,log});
    signal?.throwIfAborted();
    result=await services.run(args,'submit',{signal,log,setExitCode:false});
  }
  return result;
}

// ---- presentation ---------------------------------------------------------
function painter(on){
  const p=code=>s=>on?'\x1b['+code+'m'+s+'\x1b[0m':String(s);
  return {accent:p('38;2;215;119;87'),gray:p('90'),green:p('32'),yellow:p('33'),red:p('31'),bold:p('1')};
}
const isWide=c=>(c>=0x1100&&c<=0x115f)||(c>=0x2e80&&c<=0xa4cf)||(c>=0xac00&&c<=0xd7a3)||(c>=0xf900&&c<=0xfaff)||
  (c>=0xfe30&&c<=0xfe4f)||(c>=0xff00&&c<=0xff60)||(c>=0xffe0&&c<=0xffe6);
// Terminal columns: CJK characters and full-width punctuation take two.
export const width=s=>[...String(s)].reduce((w,ch)=>w+(isWide(ch.codePointAt(0))?2:1),0);
export function box(lines,c=painter(false)){
  const inner=Math.max(...lines.map(width))+4;
  return [c.accent('╭'+'─'.repeat(inner)+'╮'),
    ...lines.map(l=>c.accent('│')+'  '+l.replace(/^✻/,c.accent('✻'))+' '.repeat(inner-2-width(l))+c.accent('│')),
    c.accent('╰'+'─'.repeat(inner)+'╯')].join('\n');
}
const elapsed=ms=>{const s=Math.round(ms/1000);return s<60?s+'s':Math.floor(s/60)+'m '+s%60+'s';};
// "[2026/11/27 08:25:19] 消息" -> "08:25:19  消息"
const tidy=(c,m)=>String(m).replace(/^\[\d{4}\/\d{1,2}\/\d{1,2} (\d{1,2}:\d{2}:\d{2})\] /,(_,t)=>c.gray(t)+'  ');
const COMMANDS={'1':'book','/book':'book','0':'stop','/stop':'stop','2':'exit','/exit':'exit','/quit':'exit',
  '/help':'help','?':'help','/?':'help'};

// ---- shell ----------------------------------------------------------------
export async function runCli({input=process.stdin,output=process.stdout,book=bookFromMenu,signals=process,env=process.env}={}){
  const config=loadConfig(),seats=config.seat_priority.slice(0,config.parallel_workers);
  const terminal=Boolean(input.isTTY&&output.isTTY);
  const c=painter(terminal&&!env.NO_COLOR);
  const rl=readline.createInterface({input,output,terminal,crlfDelay:Infinity});
  let active=null,exiting=false,finished=false,inputClosed=false,promptVisible=false,resolveDone;
  const done=new Promise(resolve=>{resolveDone=resolve;});
  const prompt=()=>{
    if(finished||inputClosed||exiting)return;
    rl.setPrompt(c.accent('> '));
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
  // Task output is drawn as a tree under its "⏺" header line.
  const taskLog=message=>{
    if(!active){log(tidy(c,message));return;}
    log((active.lines++?'     ':c.gray('  ⎿  '))+tidy(c,message));
  };
  const help=()=>log([
    '',
    '  '+c.accent('1')+'  /book   进行预约：立即四路并发，持续刷新至成功或手动停止',
    '  '+c.accent('0')+'  /stop   停止预约，清理后返回（运行中可用，也可按 Ctrl+C）',
    '  '+c.accent('2')+'  /exit   退出（运行中会先停止并清理）',
    '     /help   显示本帮助',
    ''].join('\n'));
  const finish=()=>{
    if(finished)return;
    finished=true;log(c.gray('已退出。'));rl.close();resolveDone();
  };
  const stop=(exit=false)=>{
    exiting ||= exit;
    if(!active){if(exiting)finish();return;}
    if(!active.controller.signal.aborted){
      taskLog(c.yellow(exit?'正在停止任务并退出，请等待浏览器清理完成。':'正在停止任务，清理完成后返回。'));
      active.controller.abort();
    }else if(exit)taskLog(c.yellow('正在清理任务，完成后退出。'));
  };
  const interrupt=()=>{if(active)stop();else stop(true);};
  const terminate=()=>stop(true);
  const onLine=line=>{
    promptVisible=false;
    if(finished||exiting)return;
    const raw=line.trim(),command=COMMANDS[raw.toLowerCase()];
    if(command==='exit'){stop(true);return;}
    if(command==='help'){help();prompt();return;}
    if(active){
      if(command==='stop')stop();
      else if(raw)log(c.yellow('预约任务正在运行，请输入 0 停止，或输入 2 退出。'));
      prompt();return;
    }
    if(!raw){prompt();return;}
    if(command==='stop'){log(c.gray('当前没有运行中的预约。'));prompt();return;}
    if(command!=='book'){log(c.yellow('未知命令：'+raw+'。输入 1 进行预约，2 退出，/help 查看命令。'));prompt();return;}
    const task={controller:new AbortController(),lines:0,startedAt:Date.now()};active=task;
    log('\n'+c.accent('⏺')+' '+c.bold('进行预约')+c.gray(' · '+seats.join(' / ')));
    taskLog(c.gray('运行中：输入 0 或按 Ctrl+C 停止，输入 2 停止并退出'));
    prompt();
    // Do not await in the input handler: stop/exit must remain responsive.
    task.promise=(async()=>{
      let line;
      try{
        const result=await book({signal:task.controller.signal,log:taskLog});
        if(result?.status==='success')line=c.green('⏺')+' '+c.green('预约成功！座位：'+(result.winners?.join('、')||'请查看预约记录')+'。已停止刷新。');
        else if(!task.controller.signal.aborted)line=c.yellow('⏺')+' '+(result?.needsReview?'预约结果需要核对，请查看预约记录。已停止刷新。':'本次流程已结束，未确认预约成功。');
      }catch{
        if(!task.controller.signal.aborted)line=c.red('⏺')+' '+c.red('启动失败，请检查配置、网络或登录状态。');
      }finally{
        if(task.controller.signal.aborted&&!line)line=c.yellow('⏺')+' 任务已停止。已发送的预约请求请以服务器结果或预约记录为准。';
        active=null;
        log(line+c.gray(' ('+elapsed(Date.now()-task.startedAt)+')')+'\n');
        if(exiting||inputClosed)finish();
        else prompt();
      }
    })();
  };
  rl.on('line',onLine);
  rl.on('close',()=>{inputClosed=true;if(!finished)stop(true);});
  rl.on('SIGINT',interrupt);signals.on('SIGINT',interrupt);signals.on('SIGTERM',terminate);
  try{
    if(terminal)output.write('\x1b]0;复旦图书馆预约系统 · 复旦yoki\x07');
    log('\n'+box(['✻ 复旦图书馆预约系统','',
      seats.length+' 路后台并发：'+seats.join(' / '),'输入 1 立即预约，持续刷新至成功或手动停止','',
      '开发者：复旦yoki'],c));
    log(c.gray('  1、进行预约 · 2、退出 · /help 查看命令')+'\n');
    prompt();await done;
  }finally{
    rl.close();signals.off('SIGINT',interrupt);signals.off('SIGTERM',terminate);
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{await runCli();}catch{console.error('无法启动菜单，请检查 config.json 配置。');process.exitCode=1;}
}
