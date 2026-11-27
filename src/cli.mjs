// Interactive CLI: npm.cmd start or node src/cli.mjs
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

export async function runCli({input=process.stdin,output=process.stdout,book=bookFromMenu,signals=process}={}){
  const config=loadConfig(),seats=config.seat_priority.slice(0,config.parallel_workers);
  const terminal=Boolean(input.isTTY&&output.isTTY);
  const rl=readline.createInterface({input,output,terminal,crlfDelay:Infinity});
  let active=null,exiting=false,finished=false,inputClosed=false,promptVisible=false,resolveDone;
  const done=new Promise(resolve=>{resolveDone=resolve;});
  const prompt=()=>{
    if(finished||inputClosed||exiting)return;
    rl.setPrompt(active?'运行中（0 返回菜单 / 2 退出）：':'请选择（1/2）：');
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
  const menu=()=>{clearPrompt();rl.line='';rl.cursor=0;log('\n1、进行预约\n2、退出');prompt();};
  const finish=()=>{
    if(finished)return;
    finished=true;log('已退出。');rl.close();resolveDone();
  };
  const stop=(exit=false)=>{
    exiting ||= exit;
    if(!active){if(exiting)finish();return;}
    if(!active.controller.signal.aborted){
      log(exit?'正在停止任务并退出，请等待浏览器清理完成。':'正在停止任务，清理完成后返回菜单。');
      active.controller.abort();
    }else if(exit)log('正在清理任务，完成后退出。');
  };
  const interrupt=()=>{if(active)stop();else stop(true);};
  const terminate=()=>stop(true);
  const onLine=line=>{
    promptVisible=false;
    if(finished||exiting)return;
    const choice=line.trim();
    if(choice==='2'){stop(true);return;}
    if(active){
      if(choice==='0')stop();
      else log('预约任务正在运行，请输入 0 停止并返回菜单，或输入 2 退出。');
      prompt();return;
    }
    if(choice!=='1'){log('请输入 1 或 2，然后按回车。');prompt();return;}
    const task={controller:new AbortController()};active=task;
    log('准备预约：'+seats.join(' / ')+'。');
    log('运行期间输入 0 或按 Ctrl+C 停止并返回菜单；输入 2 停止并退出。');
    prompt();
    // Do not await in the input handler: stop/exit must remain responsive.
    task.promise=(async()=>{
      try{
        const result=await book({signal:task.controller.signal,log});
        if(result?.status==='success')log('预约成功！座位：'+(result.winners?.join('、')||'请查看预约记录')+'。已停止刷新。');
        else if(!task.controller.signal.aborted)log(result?.needsReview?'预约结果需要核对，请查看预约记录。已停止刷新。':'本次流程已结束，未确认预约成功。');
      }catch{
        if(!task.controller.signal.aborted)log('启动失败，请检查配置、网络或登录状态。');
      }finally{
        if(task.controller.signal.aborted)log('任务已停止。已发送的预约请求请以服务器结果或预约记录为准。');
        active=null;
        if(exiting||inputClosed)finish();
        else menu();
      }
    })();
  };
  rl.on('line',onLine);
  rl.on('close',()=>{inputClosed=true;if(!finished)stop(true);});
  rl.on('SIGINT',interrupt);signals.on('SIGINT',interrupt);signals.on('SIGTERM',terminate);
  try{
    log('\n复旦图书馆预约系统');
    log('开发者：yoki');
    log('预约方式：'+seats.length+'路后台并发；输入 1 后立即执行，不等待开放时间。');
    log('持续刷新，无自动截止时间；预约成功或手动停止后结束。异常情况会停止并提示。');
    menu();await done;
  }finally{
    rl.close();signals.off('SIGINT',interrupt);signals.off('SIGTERM',terminate);
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{await runCli();}catch{console.error('无法启动菜单，请检查 config.json 配置。');process.exitCode=1;}
}
