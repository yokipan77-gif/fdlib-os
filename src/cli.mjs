#!/usr/bin/env node
// Interactive CLI: fdlib, npm.cmd start or node src/cli.mjs
import readline from 'node:readline';
import {PassThrough} from 'node:stream';
import {stripVTControlCharacters} from 'node:util';
import {pathToFileURL} from 'node:url';
import {PATHS,loadConfig,readJson} from './config.mjs';
import {loadTarget,saveTarget,roomKey,roomLabel,roomField,menuTarget} from './preferences.mjs';
import {Stop} from './policy.mjs';
import {runParallel,prepareParallelSession,workerPlan} from './parallel.mjs';

export async function bookFromMenu({signal,log=console.log,settings=loadConfig(),account=null,check=false,monitor=false,onAvailability,onProgress}={},services={
  hasSession:config=>{
    try{return readJson(PATHS.parallelSession).scope===roomKey(config);}catch{return false;}
  },prepare:prepareParallelSession,run:runParallel,
}){
  signal?.throwIfAborted();
  const readOnly=check||monitor;
  const args=readOnly?['--parallel','--check','--headless']:['--parallel','--submit','--now','--continuous','--headless'];
  if(monitor)args.push('--continuous');
  const options={signal,log,account,settings,setExitCode:false,monitor,onAvailability};
  let priorRefreshes=0;
  if(!readOnly&&onProgress)options.onProgress=event=>onProgress({...event,refreshes:priorRefreshes+event.refreshes});
  const run=()=>services.run(args,readOnly?'check':'submit',options);
  const ready=account?account.snapshot?.scope===roomKey(settings):services.hasSession(settings);
  if(!ready)await services.prepare(settings,options);
  signal?.throwIfAborted();
  let result=await run();
  // A new UIS session can expire during polling too. Recover once, only before any write.
  if(!signal?.aborted&&result.needsLogin&&result.submitted===0&&!result.needsReview&&
    !result.winners?.length&&result.stopReason!=='RATE_LIMITED'){
    priorRefreshes=result.results?.reduce((n,r)=>n+(r.refreshCount??0),0)??0;
    if(!readOnly)onProgress?.({phase:'relogin',refreshes:priorRefreshes,submitted:0});
    if(account)account.snapshot=null;
    log('登录态需要更新，正在打开认证窗口；登录完成后自动继续。');
    await services.prepare(settings,options);
    signal?.throwIfAborted();
    result=await run();
  }
  if(account&&result.needsLogin)account.snapshot=null;
  return result;
}

// ---- presentation ---------------------------------------------------------
function painter(on){
  const p=code=>s=>on?'\x1b['+code+'m'+s+'\x1b[0m':String(s);
  return {accent:p('38;2;124;205;255'),gray:p('38;2;153;167;192'),green:p('38;2;92;224;182'),
    yellow:p('38;2;255;199;121'),red:p('38;2;255;130;136'),bold:p('1'),
    brand:p('1;38;2;14;29;46;48;2;124;205;255'),key:p('1;38;2;160;215;255;48;2;32;54;79'),
    primary:p('1;38;2;12;40;39;48;2;92;224;182')};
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
  '7':'show','/show':'show','8':'watch','/watch':'watch',
  '3':'seats','/seats':'seats','4':'uis','/uis':'uis','5':'room','/room':'room','6':'check','/check':'check',
  '/reset':'reset','/logout':'logout','/status':'status','/default':'default',
  '/help':'help','?':'help','/?':'help'};

const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const calendar=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',weekday:'short'});
const columnsOf=line=>width(stripVTControlCharacters(line));
const lineRows=(line,columns)=>Math.max(1,Math.ceil(columnsOf(line)/columns));

// Align the clock with the seat and account rows, or give it a separate row on narrow screens.
function dashboardClock(lines,columns,c,now){
  const time=clock.format(now);
  const column=Math.min(66,columns-3)-16;
  const fits=lines.every(line=>columnsOf(line)+3<=column);
  const fields=[];
  const put=(row,text,style,formatter)=>{
    const start=column+Math.floor((16-width(text))/2);
    lines[row]+=' '.repeat(start-columnsOf(lines[row]))+style(text);
    if(formatter)fields.push({row,start,style,formatter,text});
  };
  if(fits){
    put(0,'北京时间',c.gray);
    put(2,time,t=>c.green(c.bold(t)),clock);
    put(3,calendar.format(now),c.gray,calendar);
  }else{
    const prefix='  北京时间  ';
    fields.push({row:lines.length,start:width(prefix),style:c.green,formatter:clock,text:time});
    lines.push(c.gray(prefix)+c.green(time));
  }
  return fields;
}

export function availabilityLine(sample,seats){
  if(!sample)return '余量待查询';
  const time=clock.format(sample.observedAt);
  if(sample.pending)return '预约周期待开放  ·  '+time;
  const hits=seats.filter(seat=>sample.available.includes(seat));
  return '全区空余 '+sample.free+(sample.total?' / '+sample.total:'')+'  ·  目标可选 '+(hits.join(' ')||'无')+'  ·  '+time;
}

function bookingProgressLine(progress,sample,seats){
  const {phase,refreshes,submitted,pending,preparing}=progress;
  let label;
  switch(phase){
    case 'starting':label='正在准备，尚未提交';break;
    case 'relogin':label='登录失效，正在重新认证';break;
    case 'submitting':label=preparing.join(' / ')+' 正在核验并提交';break;
    case 'pending':label=pending.join(' / ')+' 已提交，等待确认';break;
    case 'finishing':label='已停止刷新，正在汇总结果';break;
    case 'stopping':label='正在停止任务';break;
    case 'not_open':label='按钮暂不可用，继续刷新';break;
    default:
      if(submitted)label='预约未成功，继续刷新';
      else if(phase==='retrying')label='查询暂时失败，等待重试';
      else if(sample?.pending)label='周期未开放，继续刷新';
      else if(sample&&!seats.some(s=>sample.available.includes(s)))label='目标暂不可选，持续刷新';
      else label='尚未提交，持续刷新';
  }
  return label+'  ·  刷新 '+refreshes+' 次  ·  提交 '+submitted+' 次';
}

function bookingResultLine(result,aborted,progress,c){
  const submitted=result?.submitted??progress.submitted;
  const count=progress.refreshes||submitted?'刷新 '+progress.refreshes+' 次，提交 '+submitted+' 次。':'';
  const reason=result?.stopReason??result?.status;
  if(result?.needsReview||result?.status==='needs_review'||reason==='RESULT_UNKNOWN')
    return c.yellow('预约结果需要核对。'+count+'请查看「我的中心 → 研习座位预约记录」，已停止重试。');
  if(result?.status==='success')
    return c.green('预约成功！座位：'+(result.winners?.join('、')||'请查看预约记录')+'。已停止刷新。'+count);
  const rejected=result?.results?.reduce((sum,r)=>sum+(r.rejectedCount||0),0)??0;
  if(submitted>rejected&&result?.status!=='no_success')
    return c.yellow('预约结果未确认。'+count+'请查看「我的中心 → 研习座位预约记录」。');
  const why=aborted?'任务已停止。':reason==='RATE_LIMITED'?'网站限流，已停止，请稍后再试。':
    result?.needsLogin?'登录失效，已停止，请重新登录。':'本次流程已结束。';
  return c.yellow(why+(submitted?'预约未成功。':'本次未提交预约。')+count);
}

// ---- shell ----------------------------------------------------------------
export async function runCli({input=process.stdin,output=process.stdout,book=bookFromMenu,signals=process,env=process.env,
  preferences={load:loadTarget,save:saveTarget}}={}){
  const defaults=loadConfig();
  let config={...defaults,...preferences.load()},account=null,signedOut=false,form=null;
  const selected=()=>config.seat_priority.slice(0,config.parallel_workers);
  const terminal=Boolean(input.isTTY);
  const local=terminal&&Boolean(output.isTTY);
  const c=painter(local&&!env.NO_COLOR);
  const rule=()=>c.gray('  '+'─'.repeat(Math.max(12,Math.min(64,(output.columns||80)-5))));
  let latest=null,lastBooking='',privateScreen=false,revealTimer;
  // Only render manually entered credentials on a local alternate screen.
  const openPrivate=()=>{
    if(!local)return;
    privateScreen=true;output.write('\x1b[?1049h\x1b[?25l\x1b[2J');
  };
  const closePrivate=()=>{
    clearTimeout(revealTimer);
    if(privateScreen)output.write('\x1b[2J\x1b[H\x1b[?1049l\x1b[?25h');
    privateScreen=false;
  };
  const drawCredentials=()=>{
    if(!privateScreen)return;
    const preview=form.step==='preview';
    const field=value=>form.masked?'•'.repeat(Array.from(value).length):value;
    const user=preview?account.credentials.username:form.username??secret;
    const pass=preview?account.credentials.password:form.step==='password'?secret:'';
    const cursor=step=>form.step===step?c.green('▏'):'';
    output.write(['\x1b[H','  '+c.brand(' FDLIB ')+'   '+c.bold('UIS 账号')+'   '+c.gray('仅本机显示'),
      rule(),'','  学号    '+field(user)+cursor('username'),'','  密码    '+field(pass)+cursor('password'),'',
      rule(),preview?'  按任意键返回，15 秒后自动收起':
      '  F2 '+(form.masked?'显示':'隐藏')+'    Enter '+(form.step==='username'?'下一步':'完成')+'    Ctrl+C 取消',
      form.error?'  '+c.yellow(form.error):'',''].join('\x1b[K\r\n'));
  };
  // Keep secret keystrokes out of readline's echo, history and Ctrl+Y kill ring.
  const hidden=()=>form?.step==='username'||form?.step==='password';
  const keys=terminal?new PassThrough():input;
  const rl=readline.createInterface({input:keys,output,terminal:terminal&&Boolean(output.isTTY),historySize:0,crlfDelay:Infinity});
  const columns=()=>output.columns||80;
  let clockFields=[],clockTimer,progressRows=0;
  // Keep positions relative to the prompt so that ordinary output may scroll normally.
  const advanceClock=rows=>{
    for(const field of clockFields)field.up+=rows;
  };
  const drawTime=()=>{
    if(!local||privateScreen||!promptVisible||finished||exiting||!clockFields.length)return;
    const now=Date.now();
    const inputRows=progressRows+rl.getCursorPos().rows;
    let updates='';
    for(const field of clockFields){
      const up=field.up+inputRows;
      const text=field.formatter.format(now);
      if(up>=(output.rows||25)||field.start+width(text)>=columns()||field.text===text)continue;
      field.text=text;
      updates+='\x1b7\x1b['+up+'A\x1b['+(field.start+1)+'G'+field.style(text)+'\x1b8';
    }
    // DEC save/restore keeps the user's editing cursor and partially typed line intact.
    if(updates)output.write(updates);
  };
  const tickClock=()=>{
    drawTime();
    clockTimer=setTimeout(tickClock,1000-Date.now()%1000);
    clockTimer.unref();
  };
  let secret='',lastCR=false;
  const onKey=(text,key)=>{
    const sequence=key?.sequence??text;
    const skipLF=lastCR&&sequence==='\n';
    lastCR=sequence==='\r';
    if(skipLF)return;
    if(form?.step==='preview'){closePrivate();form=null;prompt();return;}
    if(!hidden()){
      if(sequence==='\x0c'){resize();return;}
      if(sequence)keys.write(sequence);
      return;
    }
    if(key?.name==='f2'){form.masked=!form.masked;drawCredentials();return;}
    if(sequence==='\r'||sequence==='\n'){
      const line=secret;secret='';onLine(line);return;
    }else if(sequence==='\x03'){interrupt();return;}
    else if(sequence==='\x04'){terminate();return;}
    else if(sequence==='\x15')secret='';
    else if(key?.name==='backspace')secret=Array.from(secret).slice(0,-1).join('');
    else if(text&&!key?.ctrl&&!key?.meta&&!/\p{Cc}/u.test(text))secret+=text;
    if(hidden()){form.error=null;drawCredentials();}
  };
  const endKeys=()=>keys.end();
  let active=null,exiting=false,finished=false,inputClosed=false,promptVisible=false,resolveDone;
  const done=new Promise(resolve=>{resolveDone=resolve;});
  const prompt=()=>{
    if(finished||inputClosed||exiting)return;
    const prompts={username:'UIS 学号',password:'UIS 密码',
      building:'馆舍 ['+config.building+']',floor:'楼层 ['+config.floor+']',area:'区域 ['+config.area+']',seats:'座位号'};
    if(hidden()){
      if(local)drawCredentials();
      else output.write(prompts[form.step]+' > ');
      return;
    }
    // A resize during the private account view invalidates the previous clock positions.
    if(local&&!clockFields.length&&!promptVisible)status();
    // Keep live feedback outside readline. The input cursor stays on its own line.
    if(local&&active?.progress){
      clearPrompt();
      const p=active.progress;
      const color=p.phase==='pending'||p.phase==='relogin'?c.yellow:c.accent;
      const lines=['  '+color(bookingProgressLine(p,latest,selected()))];
      if(latest)lines.push('  '+c.gray(availabilityLine(latest,selected())));
      progressRows=lines.reduce((n,line)=>n+lineRows(line,columns()),0);
      output.write(lines.join('\n')+'\n');
    }
    const live=active&&!active.progress&&latest?availabilityLine(latest,selected()):'';
    if(local&&promptVisible&&env.TERM==='dumb'){readline.clearLine(output,0);readline.cursorTo(output,0);}
    rl.setPrompt((live?c.green(live)+'  ':'')+c.accent(form?prompts[form.step]+' > ':'❯ '));
    promptVisible=true;rl.prompt(true);
  };
  const clearPrompt=()=>{
    if(!promptVisible)return;
    if(local){
      const {rows}=rl.getCursorPos();
      if(rows+progressRows)readline.moveCursor(output,0,-(rows+progressRows));
      readline.cursorTo(output,0);readline.clearScreenDown(output);
    }
    else output.write('\n');
    promptVisible=false;progressRows=0;
  };
  // Keep async progress messages away from the input line, preserving typed text.
  const log=message=>{
    const restore=promptVisible;
    clearPrompt();
    if(local)advanceClock(message.split('\n').reduce((sum,line)=>sum+lineRows(line,columns()),0));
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
    '  '+c.accent('1')+'  /book   进行预约，立即持续刷新',
    '  '+c.accent('0')+'  /stop   停止预约，清理后返回（运行中可用，也可按 Ctrl+C）',
    '  '+c.accent('2')+'  /exit   退出（运行中会先停止并清理）',
    '  '+c.accent('3')+'  /seats  修改座位，输入 10,11 即可每座 3 路，共 6 路',
    '  '+c.accent('4')+'  /uis    输入或切换 UIS 账号，本次运行有效',
    '  '+c.accent('5')+'  /room   修改馆舍、楼层、区域和座位',
    '  '+c.accent('6')+'  /check  核对登录、当前预约和座位余量',
    '  '+c.accent('7')+'  /show   本机查看本次输入的学号和密码',
    '  '+c.accent('8')+'  /watch  持续查看空余座位，不预约',
    '     /logout  清除本次账号并暂停使用默认登录',
    '     /default 恢复默认登录方式    /reset 恢复默认位置',
    '     /status  查看设置和预约结果  /help  显示帮助',
    ''].join('\n'));
  const status=()=>{
    const seats=selected();
    const identity=signedOut?'已退出，请输入 4 设置账号':account?'•••• '+account.credentials.username.slice(-3)+(account.snapshot?'   已载入会话':'   待登录'):'本机默认登录';
    const commands=['1、进行预约','8、实时余量','6、只读检查','3、设置座位','5、更换区域','4、UIS 账号','7、查看账号密码','2、退出'];
    const cols=columns();
    const perRow=cols>=69?3:cols>=44?2:1;
    const rows=[];
    for(let i=0;i<commands.length;i+=perRow){
      rows.push('  '+commands.slice(i,i+perRow).map(s=>{
        const label=s[0]==='1'?c.primary(' 1 '):c.key(' '+s[0]+' ');
        return (local&&!env.NO_COLOR?label+' '+s.slice(2):s)+' '.repeat(20-width(s));
      }).join(''));
    }
    const info=['  '+c.bold(roomLabel(config)),'',
      '  '+c.gray('座位')+'   '+seats.map(c.accent).join('   ')+'   '+c.gray(workerPlan(seats).label),
      '  '+c.gray('账号')+'   '+identity];
    const fields=dashboardClock(info,cols,c,Date.now());
    const body=[...info,
      '  '+c.gray('余量')+'   '+(latest?c.green(availabilityLine(latest,seats)):'输入 6 查询一次，输入 8 持续查看'),
      ...(lastBooking?['  '+c.gray('上次')+'   '+lastBooking]:[]),
      rule(),...rows.map(row=>row.trimEnd()),'','  '+c.gray('1 立即预约    0 停止任务    /help 全部命令'),''];
    log(['','  '+c.brand(' FDLIB OS ')+'   '+c.bold('复旦图书馆预约系统')+(cols<56?'\n  ':'    ')+c.gray('开发者：复旦yoki'),
      rule(),...body].join('\n'));
    clockFields=fields.map(field=>({...field,
      up:body.slice(field.row).reduce((sum,line)=>sum+lineRows(line,cols),0)}));
  };
  const resize=()=>{
    clockFields=[];
    if(!local||privateScreen||finished||exiting)return;
    readline.cursorTo(output,0,0);readline.clearScreenDown(output);
    promptVisible=false;progressRows=0;status();prompt();
  };
  const forget=()=>{if(account){account.snapshot=null;account.credentials=null;}account=null;latest=null;lastBooking='';};
  const cancelForm=()=>{
    closePrivate();clearPrompt();secret='';form=null;rl.line='';rl.cursor=0;
    log(c.gray('已取消，原设置保留。'));prompt();
  };
  const edit=line=>{
    const step=form.step,raw=line.trim();
    if(hidden()&&!local)output.write('\n');
    if((raw==='/cancel'&&step!=='password')||(!raw&&hidden())){cancelForm();return;}
    try{
      if(step==='username'){
        if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{3,31}$/.test(raw))throw new Error('请填写有效学号。');
        form={step:'password',username:raw,masked:form.masked};
      }else if(step==='password'){
        closePrivate();forget();account={credentials:{username:form.username,password:line},snapshot:null};
        signedOut=false;form=null;
        log(c.green('已切换账号。输入 6 可先验证登录，输入 1 立即预约。'));status();
      }else if(step==='seats'){
        if(!raw){cancelForm();return;}
        const target=menuTarget(form.room,raw);
        try{preferences.save(target);}catch{throw new Error('无法保存位置，请检查本机目录权限。');}
        config={...defaults,...target};latest=null;lastBooking='';form=null;
        log(c.green('位置已保存。'));status();
      }else{
        form.room[step]=roomField(raw||config[step]);
        form.step={building:'floor',floor:'area',area:'seats'}[step];
        if(form.step==='seats')log(seatHint);
      }
    }catch(error){if(privateScreen)form.error=error.message;else log(c.yellow(error.message));}
    prompt();
  };
  const seatHint='输入 1 至 5 个不同座位。选 1–2 座时每座 3 路，选 3–5 座时每座 1 路。例如 10,11。';
  const finish=()=>{
    if(finished)return;
    closePrivate();forget();form=null;secret='';
    finished=true;log(c.gray('已退出。'));rl.close();resolveDone();
  };
  const stop=(exit=false)=>{
    exiting ||= exit;
    if(!active){if(exiting)finish();return;}
    if(!active.controller.signal.aborted){
      if(active.progress)active.progress.phase='stopping';
      taskLog(c.yellow(exit?'正在停止任务并退出，请等待浏览器清理完成。':'正在停止任务，清理完成后返回。'));
      active.controller.abort();
    }else if(exit)taskLog(c.yellow('正在清理任务，完成后退出。'));
  };
  const interrupt=()=>{if(form)cancelForm();else if(active)stop();else stop(true);};
  const terminate=()=>stop(true);
  const onLine=line=>{
    if(local&&promptVisible)advanceClock(progressRows+lineRows(rl.getPrompt()+line,columns()));
    promptVisible=false;progressRows=0;
    if(finished||exiting)return;
    if(form){edit(line);return;}
    const raw=line.trim(),command=COMMANDS[raw.toLowerCase()];
    if(command==='exit'){stop(true);return;}
    if(command==='help'){help();prompt();return;}
    if(command==='status'){status();prompt();return;}
    if(active){
      if(command==='stop')stop();
      else if(raw)log(c.yellow('预约任务正在运行，请输入 0 停止，或输入 2 退出。'));
      prompt();return;
    }
    if(!raw){prompt();return;}
    if(command==='stop'){log(c.gray('当前没有运行中的预约。'));prompt();return;}
    if(command==='uis'){
      form={step:'username',masked:false};openPrivate();prompt();return;
    }
    if(command==='show'){
      if(!local){log('仅支持在本机交互终端查看。');prompt();return;}
      if(!account){log('请先用 4 输入自己的 UIS 账号。');prompt();return;}
      form={step:'preview'};openPrivate();drawCredentials();
      revealTimer=setTimeout(()=>{closePrivate();form=null;prompt();},15000);
      return;
    }
    if(command==='seats'||command==='room'){
      log(command==='room'?'按网站名称填写，回车沿用方括号内的值。Ctrl+C 可取消。':
        seatHint+'回车取消。');
      form={step:command==='room'?'building':'seats',room:{...config}};prompt();return;
    }
    if(command==='default'||command==='logout'){
      forget();signedOut=command==='logout';status();prompt();return;
    }
    if(command==='reset'){
      try{preferences.save(null);config={...defaults};latest=null;lastBooking='';status();}
      catch{log(c.yellow('无法重置位置，请检查本机目录权限。'));}
      prompt();return;
    }
    const monitor=command==='watch',check=command==='check'||monitor;
    if(command!=='book'&&!check){log(c.yellow('未知命令。输入 /help 查看命令。'));prompt();return;}
    if(signedOut){log(c.yellow('请先输入 4 设置账号，或用 /default 恢复本机默认登录。'));prompt();return;}
    const task={controller:new AbortController(),lines:0,startedAt:Date.now()};active=task;latest=null;
    if(!check){
      lastBooking='';
      task.progress={phase:'starting',refreshes:0,submitted:0};
    }
    const onProgress=progress=>{
      if(active!==task||check||task.controller.signal.aborted)return;
      const changed=task.progress.phase!==progress.phase;
      task.progress=progress;
      if(progress.phase==='relogin')latest=null;
      if(local)prompt();
      else if(changed||Date.now()-(task.reportedAt??0)>=2000){
        task.reportedAt=Date.now();
        log(bookingProgressLine(progress,latest,selected()));
      }
    };
    const onAvailability=sample=>{
      if(active!==task||task.controller.signal.aborted||latest?.observedAt>sample.observedAt)return;
      const previous=latest&&availabilityLine(latest,selected());
      latest=sample;
      const current=availabilityLine(sample,selected());
      if(previous===current)return;
      if(local)prompt();
      else log(current);
    };
    log('\n'+c.accent('⏺')+' '+c.bold(monitor?'实时余量':check?'只读检查':'进行预约')+c.gray(' · '+roomLabel(config)+' · '+selected().join(' / ')));
    taskLog(c.gray('运行中：输入 0 或按 Ctrl+C 停止，输入 2 停止并退出'));
    prompt();
    // Do not await in the input handler: stop/exit must remain responsive.
    task.promise=(async()=>{
      let line;
      try{
        const result=await book({signal:task.controller.signal,log:taskLog,account,settings:{...config},check,monitor,onAvailability,onProgress});
        if(!check)line='⏺ '+bookingResultLine(result,task.controller.signal.aborted,task.progress,c);
        else if(!task.controller.signal.aborted){
          const current=result?.currentBooking;
          line=current?c.green('⏺ 已预约 '+current.seat+' 号，'+current.start+' 至 '+current.end+'。本次只读检查未提交预约。'):
            c.gray('⏺ 只读检查结束，未提交预约。');
        }
      }catch(error){
        if(task.progress?.submitted)line='⏺ '+bookingResultLine(null,false,task.progress,c);
        else if(!task.controller.signal.aborted)line=c.red('⏺')+' '+c.red(error instanceof Stop?error.message:'启动失败，请检查位置、网络或登录状态。未提交预约。');
      }finally{
        if(task.controller.signal.aborted&&!line)line=c.yellow('⏺ 任务已停止。未提交预约。');
        clearPrompt();
        active=null;
        if(latest&&local)log('  '+c.gray('最近查询')+'   '+availabilityLine(latest,selected()));
        if(!check){lastBooking=line;latest=null;}
        log(line+c.gray(' ('+elapsed(Date.now()-task.startedAt)+')')+'\n');
        if(exiting||inputClosed)finish();
        else prompt();
      }
    })();
  };
  rl.on('line',onLine);
  rl.on('close',()=>{inputClosed=true;if(!finished)stop(true);});
  rl.on('SIGINT',interrupt);signals.on('SIGINT',interrupt);signals.on('SIGTERM',terminate);
  const wasRaw=input.isRaw;
  try{
    if(terminal){
      input.setRawMode(true);
      readline.emitKeypressEvents(input);
      input.on('keypress',onKey);input.on('end',endKeys);input.resume();
    }
    if(terminal)output.write('\x1b]0;复旦图书馆预约系统 · 复旦yoki\x07');
    status();
    prompt();
    if(local){output.on('resize',resize);tickClock();}
    await done;
  }finally{
    clearTimeout(clockTimer);
    if(local)output.off('resize',resize);
    closePrivate();
    if(terminal){
      input.off('keypress',onKey);input.off('end',endKeys);input.pause();input.setRawMode(Boolean(wasRaw));
    }
    rl.close();signals.off('SIGINT',interrupt);signals.off('SIGTERM',terminate);
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{await runCli();}catch{console.error('无法启动菜单，请检查 config.json 配置。');process.exitCode=1;}
}
