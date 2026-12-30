#!/usr/bin/env node
// Interactive CLI: fdlib, npm.cmd start or node src/cli.mjs
import readline from 'node:readline';
import {PassThrough} from 'node:stream';
import {stripVTControlCharacters} from 'node:util';
import {pathToFileURL} from 'node:url';
import {loadConfig,targetDate} from './config.mjs';
import {loadTarget,saveTarget,roomKey,roomLabel,roomField,menuTarget} from './preferences.mjs';
import {Stop} from './policy.mjs';
import {menuServices,waitUntil} from './ordered.mjs';
import {PET_WIDTH,PET_ROWS,petFrame} from './pet.mjs';
import {background as defaultBackground,withBookingLock} from './background.mjs';
import {STUDY_READ_ONLY,campuses,rooms,findRoom,isMedical,rules,listCampus,menuDates,checkDay,releaseAt,beijingMinute,seatHint as ranges} from './catalog.mjs';

export async function bookFromMenu(options={},services=menuServices){
  if(services===menuServices)
    return withBookingLock(()=>runMenuTask(options,services));
  return runMenuTask(options,services);
}

async function runMenuTask({signal,log=console.log,settings=loadConfig(),account=null,check=false,monitor=false,onAvailability,onProgress,allowSend},services){
  signal?.throwIfAborted();
  const readOnly=check||monitor;
  const room=findRoom(settings);
  if(!readOnly&&room?.kind==='study')throw new Stop('READ_ONLY',STUDY_READ_ONLY);
  if(room){
    const day=targetDate(settings);
    const midnight=room.kind==='b1'&&menuDates(room)[1]===day;
    if(!midnight)checkDay(room,day);
    settings={...settings,target_date:day};
    const when=releaseAt(room,day);
    if(Date.now()<when){
      log('目标 '+day+'，北京时间 '+beijingMinute(when)+' 放位。');
      onAvailability?.({pending:true,observedAt:Date.now()});
      if(check&&!monitor)return {status:'not_open',submitted:0};
      onProgress?.({phase:'waiting',refreshes:0,submitted:0});
      log('到点后重新核对页面，等待时可输入 0 取消。');
      await waitUntil(midnight?when:when-60000,signal);
    }
  }
  const args=readOnly?['--check','--headless']:['--submit','--now','--continuous','--headless'];
  if(monitor)args.push('--continuous');
  const options={signal,log,account,settings,setExitCode:false,monitor,onAvailability,allowSend};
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
  return {accent:p('38;2;133;203;255'),gray:p('38;2;153;171;198'),green:p('38;2;104;230;202'),
    yellow:p('38;2;255;199;121'),red:p('38;2;255;130;136'),bold:p('1'),
    brand:p('1;38;2;236;247;255;48;2;42;91;191'),key:p('1;38;2;158;211;255;48;2;31;53;88'),
    primary:p('1;38;2;10;43;49;48;2;104;230;202'),line:p('38;2;66;88;123')};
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
  '7':'show','/show':'show','8':'watch','/watch':'watch','9':'date','/date':'date','/times':'times',
  '3':'seats','/seats':'seats','4':'uis','/uis':'uis','5':'room','/room':'room','6':'check','/check':'check',
  '/reset':'reset','/logout':'logout','/status':'status','/default':'default','/home':'home',
  '/bg':'background','/jobs':'jobs','/bgstop':'bgstop',
  '/pet':'pet','/pet on':'petOn','/pet off':'petOff',
  '/help':'help','?':'help','/?':'help'};

const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const beijingDay=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',weekday:'short'});
const calendar={format:now=>beijingDay.format(now).replace('周',' 周')};
const columnsOf=line=>width(stripVTControlCharacters(line));
const lineRows=(line,columns)=>Math.max(1,Math.ceil(columnsOf(line)/columns));

const padded=(line,size)=>line+' '.repeat(Math.max(0,size-columnsOf(line)));
const menuItems=['5、选择区域','9、预约日期','3、设置座位','6、查询余量','8、实时监测','1、进行预约','4、UIS 账号','7、核对账号','2、退出'];
const panelWidth=columns=>Math.min(84,Math.max(16,columns-5));

// The first screen is shared by all readers. Details are shown only on request or after an edit.
function dashboard(cols,c,color,now,pet){
  const size=panelWidth(cols),fields=[],lines=[''];
  const title=(size>=36?c.brand(' FDLIB ')+'  ':'')+c.bold('复旦图书馆预约系统');
  const date=calendar.format(now),time=clock.format(now);
  const prefix='北京时间  ',stampWidth=width(prefix)+width(time);
  const showDate=size>=columnsOf(title)+stampWidth+width(date)+6;
  const oneLine=size>=columnsOf(title)+stampWidth+3;
  if(!oneLine)lines.push('  '+title);
  let top=oneLine?'  '+padded(title,size-stampWidth-(showDate?width(date)+3:0)):'  ';
  if(showDate){
    fields.push({row:lines.length,start:columnsOf(top),text:date,formatter:calendar,style:c.gray});
    top+=c.gray(date)+'   ';
  }
  top+=c.gray(prefix);
  fields.push({row:lines.length,start:columnsOf(top),text:time,formatter:clock,style:c.green});
  const divider='  '+c.line('─'.repeat(size));
  lines.push(top+c.green(time),divider);
  const left=pet?size-PET_WIDTH-2:size;
  const perRow=left>=38?3:left>=25?2:1;
  const stride=Math.min(19,Math.floor((left+1)/perRow));
  const names=campuses.map(n=>c.accent(n)).join(c.line(left>=35?'   ·   ':left>=25?' · ':' '));
  const entries=menuItems.map(s=>{
    if(!color)return s;
    const key=s[0]==='1'?c.primary:c.key;
    return key(' '+s[0]+' ')+' '+(s[0]==='1'?c.green(s.slice(2)):s.slice(2));
  });
  const menu=['',names,''];
  for(let i=0;i<entries.length;i+=perRow){
    menu.push(entries.slice(i,i+perRow).map(e=>padded(e,stride)).join('').trimEnd());
    if(perRow===3||perRow===2&&(i===2||i===4))menu.push('');
  }
  for(let i=0;i<Math.max(menu.length,pet?PET_ROWS:0);i++){
    const label=menu[i]??'';
    if(pet&&i<PET_ROWS){
      const start=size-PET_WIDTH+2;
      fields.push({row:lines.length,start,text:pet[i],pixelRow:i});
      lines.push(padded('  '+label,start)+pet[i]);
    }else lines.push('  '+label);
  }
  return {lines,fields,divider};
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
    case 'waiting':label='等待放位，可按 0 停止';break;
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

const needsReview=result=>result?.needsReview||result?.status==='needs_review'||result?.stopReason==='RESULT_UNKNOWN'||result?.status==='RESULT_UNKNOWN';

function bookingResultLine(result,aborted,progress,c){
  const submitted=result?.submitted??progress.submitted;
  const count=progress.refreshes||submitted?'刷新 '+progress.refreshes+' 次，提交 '+submitted+' 次。':'';
  const reason=result?.stopReason??result?.status;
  if(needsReview(result))
    return c.yellow('预约结果需要核对。'+count+'请查看对应馆「我的中心」的预约记录，已停止重试。');
  if(result?.status==='success')
    return c.green('预约成功！座位：'+(result.winners?.join('、')||'请查看预约记录')+'。已停止刷新。'+count);
  const rejected=result?.results?.reduce((sum,r)=>sum+(r.rejectedCount||0),0)??0;
  if(submitted>rejected&&result?.status!=='no_success')
    return c.yellow('预约结果未确认。'+count+'请查看对应馆「我的中心」的预约记录。');
  const why=aborted?'任务已停止。':reason==='RATE_LIMITED'?'网站限流，已停止，请稍后再试。':
    result?.needsLogin?'登录失效，已停止，请重新登录。':'本次流程已结束。';
  return c.yellow(why+(submitted?'预约未成功。':'本次未提交预约。')+count);
}

// ---- shell ----------------------------------------------------------------
export async function runCli({input=process.stdin,output=process.stdout,book=bookFromMenu,signals=process,env=process.env,
  background=defaultBackground,preferences={load:loadTarget,save:saveTarget}}={}){
  const defaults=loadConfig();
  let config={...defaults,...preferences.load()},account=null,signedOut=false,form=null;
  const selected=()=>config.seat_priority;
  const terminal=Boolean(input.isTTY);
  const local=terminal&&Boolean(output.isTTY);
  const color=local&&!env.NO_COLOR&&env.TERM!=='dumb';
  const c=painter(color);
  const rule=()=>c.line('  '+'─'.repeat(panelWidth(output.columns||80)));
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
  let liveFields=[],liveTimer,progressRows=0,expanded=false;
  let petEnabled=env.FDLIB_PET!=='0',reaction=null;
  const canShowPet=()=>color&&petEnabled&&panelWidth(columns())>=54&&(output.rows||25)>=15;
  const started=Date.now();
  const react=(mood,ms=2200)=>{reaction={mood,at:Date.now(),ms};};
  const frameAt=now=>{
    const special=reaction&&now-reaction.at<reaction.ms;
    let mood;
    if(special)mood=reaction.mood;
    else if(active)mood=latest?.pending||active.progress?.phase==='waiting'?'waiting':'search';
    else if(form)mood='choose';
    else mood=rl.line?'typing':'idle';
    return petFrame(Math.max(0,Math.floor((now-(special?reaction.at:started))/200)),mood);
  };
  // Keep positions relative to the prompt so that ordinary output may scroll normally.
  const advancePanel=rows=>{
    for(const field of liveFields)field.up+=rows;
  };
  const drawPanel=()=>{
    if(!local||privateScreen||!promptVisible||finished||exiting||!liveFields.length)return;
    const now=Date.now();
    const inputRows=progressRows+rl.getCursorPos().rows;
    let updates='',frame;
    for(const field of liveFields){
      const up=field.up+inputRows;
      if(up>=(output.rows||25))continue;
      const pixel=field.pixelRow!==undefined;
      if(pixel&&!canShowPet())continue;
      const text=pixel?(frame??=frameAt(now))[field.pixelRow]:field.formatter.format(now);
      if(field.text===text||field.start+(pixel?PET_WIDTH:width(text))>=columns())continue;
      field.text=text;
      updates+='\x1b7\x1b['+up+'A\x1b['+(field.start+1)+'G'+(pixel?text:field.style(text))+'\x1b8';
    }
    // DEC save/restore keeps the user's editing cursor and partially typed line intact.
    if(updates)output.write(updates);
  };
  const tickPanel=()=>{
    drawPanel();
    const step=canShowPet()&&!privateScreen?200:1000;
    liveTimer=setTimeout(tickPanel,step-Date.now()%step);
    liveTimer.unref();
  };
  let secret='',lastCR=false;
  const petInView=()=>liveFields.some(f=>f.pixelRow===0&&f.up+progressRows+rl.getCursorPos().rows<(output.rows||25));
  const onKey=(text,key)=>{
    const sequence=key?.sequence??text;
    const skipLF=lastCR&&sequence==='\n';
    lastCR=sequence==='\r';
    if(skipLF)return;
    if(form?.step==='preview'){closePrivate();form=null;prompt();return;}
    if(!hidden()){
      if(key?.name==='f3'&&local){
        if(canShowPet()){
          react('pet');
          if(!petInView()&&!form)status(expanded);
          drawPanel();
        }
        return;
      }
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
  let active=null,starting=false,exiting=false,finished=false,inputClosed=false,promptVisible=false,resolveDone;
  const done=new Promise(resolve=>{resolveDone=resolve;});
  const prompt=()=>{
    if(finished||inputClosed||exiting)return;
    const prompts={background:'启动真实后台预约？输入 y 确认，其他输入取消',username:'UIS 学号',password:'UIS 密码',campus:'校区',choice:'区域编号',date:'日期编号',
      building:'馆舍 ['+config.building+']',floor:'楼层 ['+config.floor+']',area:'区域 ['+config.area+']',seats:'座位号'};
    if(hidden()){
      if(local)drawCredentials();
      else output.write(prompts[form.step]+' > ');
      return;
    }
    // A resize during the private account view invalidates the previous panel positions.
    if(local&&!liveFields.length&&!promptVisible)status(expanded);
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
    rl.setPrompt((live?c.green(live)+'  ':'')+c.accent(form?prompts[form.step]+' > ':'  ❯ '));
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
    if(local)advancePanel(message.split('\n').reduce((sum,line)=>sum+lineRows(line,columns()),0));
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
    '  '+c.accent('1')+'  /book   进行预约，未放位时等待开放。研习空间 203 仅供查询和监测',
    '     /bg     按当前设置启动后台预约，启动成功后可关闭终端',
    '     /jobs   查看后台进度或最近结果    /bgstop 停止后台任务',
    '  '+c.accent('0')+'  /stop   只停止前台任务，也可按 Ctrl+C',
    '  '+c.accent('2')+'  /exit   停止前台并退出，后台任务继续运行',
    '  '+c.accent('3')+'  /seats  按优先级输入 1–5 个座号，只约一个',
    '  '+c.accent('4')+'  /uis    输入或切换 UIS 账号，本次运行有效',
    '  '+c.accent('5')+'  /room   选择校区、区域和座位',
    '  '+c.accent('6')+'  /check  只查余量和放位时间，203 另查当前预约',
    '  '+c.accent('7')+'  /show   本机查看本次输入的学号和密码',
    '  '+c.accent('8')+'  /watch  持续查看空余座位，不预约',
    '  '+c.accent('9')+'  /date   预约日期，仅本次有效，切换区域后恢复今天',
    '     /times  四校区放位时间、规则及官方入口',
    '     /logout  清除本次账号并暂停使用默认登录',
    '     /default 恢复默认登录方式    /reset 恢复默认位置',
    '     /status  查看设置和预约结果  /help  显示帮助',
    '     /home    回到四校区首页',
    '     /pet     摸摸小阅（F3）    /pet off  隐藏    /pet on  显示',
    ''].join('\n'));
  const status=(details=false)=>{
    expanded=details;
    const now=Date.now(),cols=columns(),size=panelWidth(cols);
    const pet=canShowPet()?frameAt(now):null;
    const {lines,fields,divider}=dashboard(cols,c,color,now,pet);
    const room=findRoom(config);
    if(details){
      const seats=selected(),day=targetDate(config);
      const when=room?releaseAt(room,day):null;
      lines.push(divider,
        '  '+c.bold((room?room.campus+' · ':'')+roomLabel(config)),
        '  '+c.gray('座位')+'   '+seats.map(c.accent).join('   ')+'   '+c.gray(room?.kind==='study'?'仅查询和监测':'按序选一座'),
        '  '+c.gray('日期')+'   '+(config.target_date==='today'?'今天':day)+'   '+(room?rules[room.kind].text:'区域待核实，请输入 5'));
      if(room&&when>now)lines.push('  '+c.yellow('待放位   '+beijingMinute(when)));
      if(!signedOut)lines.push('  '+c.gray('账号')+'   '+(account?'临时 UIS 账号':'默认 UIS 账号'));
      if(latest)lines.push('  '+c.gray('余量')+'   '+c.green(availabilityLine(latest,seats)));
      if(lastBooking)lines.push('  '+c.gray('上次')+'   '+lastBooking);
      const job=background.status();
      if(job)lines.push(divider,...job.split('\n').map(line=>'  '+line));
    }
    if(room&&isMedical(room)&&!signedOut)lines.push('  '+c.yellow('医科馆须在规定的 20 分钟内签到。按 1 表示已阅读并同意使用须知。'),
      '  '+rules[room.kind].url);
    if(signedOut)lines.push('  '+c.yellow('已退出，请输入 4 设置账号'));
    lines.push(divider);
    const tips=[[details?'/home':'/status',details?'首页':size<65?'详情':'预约详情'],
      background.busy()?['/jobs','后台运行中']:['/bg','后台预约']];
    if(!pet||size>=78||(output.rows||25)>17)tips.push(['/times','放位表']);
    tips.push(['/help','帮助']);
    if(pet)tips.push(['F3','摸摸小阅']);
    const gap=size>=67?'    ':'  ';
    let line='';
    for(const [key,hint] of tips){
      const item=(key==='F3'?c.yellow:c.accent)(key)+' '+c.gray(hint);
      if(line&&columnsOf(line+gap+item)>size){lines.push('  '+line);line='';}
      if(key==='F3')line=padded(line,Math.max(columnsOf(line)+2,size-Math.floor((PET_WIDTH+columnsOf(item))/2)));
      line+=(line&&key!=='F3'?gap:'')+item;
    }
    lines.push('  '+line);
    if((output.rows||25)>=17)lines.push('');
    if((output.rows||25)<16){
      lines.shift();
      for(const field of fields)field.row--;
    }
    log(lines.join('\n'));
    liveFields=fields.map(field=>({...field,
      up:lines.slice(field.row).reduce((sum,line)=>sum+lineRows(line,cols),0)}));
  };
  const resize=()=>{
    liveFields=[];
    if(!local||privateScreen||finished||exiting)return;
    readline.cursorTo(output,0,0);readline.clearScreenDown(output);
    promptVisible=false;progressRows=0;status(expanded);
    if(form?.step==='background')log(form.summary);
    prompt();
  };
  const showPage=details=>{
    // Replace the visible page so /home hides the previous selection even on a tall screen.
    if(local&&env.TERM!=='dumb'){
      expanded=details;
      resize();
    }else{status(details);prompt();}
  };
  const forget=()=>{if(account){account.snapshot=null;account.credentials=null;}account=null;latest=null;lastBooking='';};
  const cancelForm=()=>{
    closePrivate();clearPrompt();secret='';form=null;rl.line='';rl.cursor=0;
    log(c.gray('已取消，原设置保留。'));prompt();
  };
  const startBackground=async settings=>{
    starting=true;
    log('正在启动后台任务，请等待启动结果。');
    try{log(c.green(await background.start(settings,account)));}
    catch(error){log(c.yellow(error instanceof Stop?error.message:'启动状态不明，请用 /jobs 核对后再试。'));}
    finally{
      starting=false;
      if(exiting||inputClosed)finish();
      else prompt();
    }
  };
  const edit=line=>{
    const step=form.step,raw=line.trim();
    if(hidden()&&!local)output.write('\n');
    if((raw==='/cancel'&&step!=='password')||(!raw&&hidden())){cancelForm();return;}
    if(step==='background'){
      if(raw.toLowerCase()!=='y'){cancelForm();return;}
      const {settings}=form;
      form=null;
      void startBackground(settings);
      return;
    }
    try{
      if(step==='username'){
        if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{3,31}$/.test(raw))throw new Error('请填写有效学号。');
        form={step:'password',username:raw,masked:form.masked};
      }else if(step==='password'){
        closePrivate();forget();account={credentials:{username:form.username,password:line},snapshot:null};
        signedOut=false;form=null;
        log(c.green('已切换账号。输入 6 可先验证登录，输入 1 启动预约。'));status();
      }else if(step==='date'){
        if(!raw||raw==='0'){cancelForm();return;}
        const day=form.days[Number(raw)-1]??(form.days.includes(raw)?raw:null);
        if(!day)throw new Error('请从列出的日期中选择。');
        config={...config,target_date:day};form=null;latest=null;lastBooking='';status(true);
      }else if(step==='campus'){
        if(!raw||raw==='0'){cancelForm();return;}
        const campus=campuses[Number(raw)-1]??campuses.find(s=>s===raw.replace(/校区$/,''));
        if(campus){
          log(listCampus(campus));
          if(campus==='张江'){
            log('未切换位置。请重新选择校区，输入 0 返回原位置 '+roomLabel(config)+'。');
          }else form={step:'choice',items:rooms.filter(r=>r.campus===campus)};
        }else if(rooms.some(r=>r.building===raw)){
          form={step:'floor',room:{building:roomField(raw)}};
        }else throw new Error('请输入 1–4 或校区名。');
      }else if(step==='choice'){
        if(!raw||raw==='0'){cancelForm();return;}
        const room=form.items[Number(raw)-1];
        if(!room)throw new Error('请选择上表中的区域编号。');
        form={step:'seats',room,changedRoom:true};
        log(seatHint(room));
      }else if(step==='seats'){
        if(!raw){cancelForm();return;}
        const target=menuTarget(form.room,raw);
        if(!findRoom(target))throw new Error('此区域未核验。输入 /cancel 返回，再用 5 从目录选区。');
        try{preferences.save(target);}catch{throw new Error('无法保存位置，请检查本机目录权限。');}
        config={...defaults,...target,target_date:form.changedRoom?'today':config.target_date};
        latest=null;lastBooking='';form=null;
        log(c.green('位置已保存。'));status(true);
      }else{
        form.room[step]=roomField(raw||config[step]);
        form.step={building:'floor',floor:'area',area:'seats'}[step];
        if(form.step==='seats'){
          if(form.room.area==='203')form.room.area='研习空间(203)';
          if(!findRoom(form.room)){
            form.step='area';throw new Error('目录内没有该区域，请核对名称，或输入 /cancel 返回。');
          }
          form.changedRoom=true;log(seatHint(form.room));
        }
      }
    }catch(error){if(privateScreen)form.error=error.message;else log(c.yellow(error.message));}
    prompt();
  };
  const seatHint=location=>{
    const room=findRoom(location);
    return (room?room.area+' · '+ranges(room)+'。':'')+'按优先级输入 1–5 个座号，用逗号分隔。回车取消。';
  };
  const finish=()=>{
    if(finished)return;
    closePrivate();forget();form=null;secret='';
    finished=true;log(c.gray('已退出。'));rl.close();resolveDone();
  };
  const stop=(exit=false)=>{
    exiting ||= exit;
    if(starting)return;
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
    if(local&&promptVisible)advancePanel(progressRows+lineRows(rl.getPrompt()+line,columns()));
    promptVisible=false;progressRows=0;
    if(finished||exiting)return;
    if(form){edit(line);return;}
    const raw=line.trim(),command=COMMANDS[raw.toLowerCase()];
    if(command==='exit'){stop(true);return;}
    if(starting){log('后台正在启动，请等待启动结果。');return;}
    if(command==='jobs'||command==='bgstop'){
      try{log(command==='jobs'?background.status()||'暂无后台任务。':background.stop());}
      catch(error){log(c.yellow(error instanceof Stop?error.message:'后台任务状态无法确认，请用 /jobs 复查。'));}
      prompt();return;
    }
    if(command==='help'){help();prompt();return;}
    if(command==='times'){log(campuses.map(listCampus).join('\n\n'));prompt();return;}
    if(command==='status'||command==='home'){showPage(command==='status');return;}
    if(['pet','petOn','petOff'].includes(command)){
      petEnabled=command!=='petOff';
      if(command==='pet')react('pet');
      if(petEnabled&&!canShowPet())log('小阅需要彩色交互终端，窗口至少 59 列、15 行。');
      else if(command!=='pet'||!petInView()){showPage(expanded);return;}
      prompt();drawPanel();return;
    }
    if(active){
      if(command==='stop')stop();
      else if(raw)log(c.yellow('预约任务正在运行，请输入 0 停止，或输入 2 退出。'));
      prompt();return;
    }
    if(!raw){prompt();return;}
    if(command==='stop'){log(c.gray(background.busy()?'后台任务继续运行。输入 /bgstop 可停止。':'当前没有运行中的预约。'));prompt();return;}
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
    if(command==='date'){
      const room=findRoom(config);
      if(!room){log('请先用 5 选择目录内的区域。');prompt();return;}
      const days=menuDates(room);
      log(rules[room.kind].text+' · 北京时间\n'+days.map((d,i)=>{
        const release=releaseAt(room,d);
        return '  '+(i+1)+'  '+d+'  '+(i===0?'今天':room.kind==='study'?'下周一':i===1?'明天':'后天')+
          (release>Date.now()?' · '+beijingMinute(release)+' 放位':' · 已到放位时间');
      }).join('\n')+(room.kind==='b1'?'\n明天只可排队等待，到零点才会查询当天座位。':'')+'\n日期只在本次运行有效。回车取消。');
      form={step:'date',days};prompt();return;
    }
    if(command==='seats'||command==='room'){
      log(command==='room'?'选择校区    1 江湾    2 邯郸    3 张江    4 枫林    0 取消':
        seatHint(config));
      form={step:command==='room'?'campus':'seats',room:{...config}};prompt();return;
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
    if(command!=='book'&&command!=='background'&&!check){log(c.yellow('未知命令。输入 /help 查看命令。'));prompt();return;}
    if(!check&&findRoom(config)?.kind==='study'){log(c.yellow(STUDY_READ_ONLY));prompt();return;}
    if(background.busy()){log(c.yellow('已有后台任务。输入 /jobs 查看进度，或 /bgstop 停止。'));prompt();return;}
    if(signedOut){log(c.yellow('请先输入 4 设置账号，或用 /default 恢复本机默认登录。'));prompt();return;}
    if(command==='background'){
      const settings={...config,target_date:targetDate(config),seat_priority:[...config.seat_priority]};
      try{
        const summary=[c.bold('后台预约'),background.preview(settings,account),
          '已放位则立即开始。成功一座即停，满座时持续等待至目标日结束或手动停止。',
          '启动后可关终端，请保持电脑唤醒、联网。若出现验证码，需本人完成。',
          account&&'后台任务会在内存中保留本次 UIS 账号和密码，直至任务结束。',
          isMedical(findRoom(settings))&&c.yellow('确认即表示已阅读并同意医科馆使用须知，预约后请按时签到。'),
          '/jobs 查看进度和结果    /bgstop 停止后台'].filter(Boolean).join('\n');
        form={step:'background',settings,summary};
        log(summary);
      }catch(error){log(c.yellow(error instanceof Stop?error.message:'请检查区域、座位和日期。'));}
      prompt();return;
    }
    const task={controller:new AbortController(),lines:0,startedAt:Date.now()};active=task;latest=null;reaction=null;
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
    log('\n'+c.accent('⏺')+' '+c.bold(monitor?'实时余量':check?'只读检查':'进行预约')+c.gray(' · '+roomLabel(config)+' · '+targetDate(config)+' · '+selected().join(' / ')));
    taskLog(c.gray('运行中：输入 0 或按 Ctrl+C 停止，输入 2 停止并退出'));
    prompt();
    // Do not await in the input handler: stop/exit must remain responsive.
    task.promise=(async()=>{
      let line;
      try{
        const result=await book({signal:task.controller.signal,log:taskLog,account,settings:{...config},check,monitor,onAvailability,onProgress});
        if(needsReview(result)||result?.status==='stopped'&&!task.controller.signal.aborted)react('alert');
        else if(!check&&result?.status==='success')react('success',3200);
        else if(check&&!task.controller.signal.aborted)react(latest?.pending?'waiting':'search',1600);
        if(!check)line='⏺ '+bookingResultLine(result,task.controller.signal.aborted,task.progress,c);
        else if(!task.controller.signal.aborted){
          const current=result?.currentBooking;
          line=current?c.green('⏺ 已预约 '+current.seat+' 号，'+current.start+' 至 '+current.end+'。本次只读检查未提交预约。'):
            result?.status==='stopped'?c.yellow('⏺ 未能核实余量，未提交预约。'):
            c.gray('⏺ 只读检查结束，未提交预约。');
        }
      }catch(error){
        if(!task.controller.signal.aborted)react('alert');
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
    if(terminal)output.write('\x1b]0;复旦图书馆预约系统\x07');
    status();
    prompt();
    if(local){output.on('resize',resize);if(env.TERM!=='dumb')tickPanel();}
    await done;
  }finally{
    clearTimeout(liveTimer);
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
