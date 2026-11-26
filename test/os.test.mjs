// FDLIB OS shell, one-shot commands, presentation and system helpers. All offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {PassThrough,Writable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {runCli,main,resolveCommand,bookFromMenu,checkFromMenu,describeOutcome,renderMenu,COMMANDS} from '../src/cli.mjs';
import {createTheme,displayWidth,padEnd,formatDuration,formatAge,bannerArt,stripAnsi,paintLog,statusLabel} from '../src/ui.mjs';
import {readRuns,tailLog,sessionInfo,parseConfigCommand,updateConfig} from '../src/system.mjs';
import {PATHS} from '../src/config.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
const fakeConfig=()=>({building:'理科馆',floor:'二层',area:'研习空间(203)',seat_priority:['039','037','038','040'],parallel_workers:4,
  poll_interval_ms:500,poll_jitter_ms:100,poll_global_gap_ms:250,page_timeout_ms:25000,network_mode:'direct'});
const fakeStatus=()=>({config:fakeConfig(),configError:null,session:{exists:true,complete:true,ageMs:3600000},
  browser:{ok:true,name:'Microsoft Edge'},credentials:true,last:{startedAt:'2026-11-26T06:23:11Z',mode:'submit',status:'success',winners:['038'],refreshes:12,submitted:1}});
function harness({book=async()=>{},tasks={},terminal=false}={}){
  let text='';const updates=[];
  const input=new PassThrough(),signals=new EventEmitter();
  const output=new Writable({write(chunk,enc,done){text+=chunk.toString();done();}});
  if(terminal){input.isTTY=true;input.setRawMode=()=>{};output.isTTY=true;output.columns=100;}
  const done=runCli({input,output,book,tasks,signals,env:{},status:fakeStatus,
    runs:()=>[{startedAt:'2026-11-26T06:23:11Z',mode:'check',status:'unavailable',winners:[],kind:'parallel',refreshes:4,submitted:0}],
    logTail:n=>Array.from({length:n},(_,i)=>'[log] line '+i),
    configStore:{load:fakeConfig,update:patch=>{if(patch.seat_priority?.includes('041'))throw new Error('仅允许座位039、037、038、040。');updates.push(patch);}}});
  return {input,signals,done,updates,text:()=>text,send:value=>input.write(value+'\n')};
}
const sink=()=>{let text='';return {stream:new Writable({write(c,e,d){text+=c.toString();d();}}),text:()=>text};};

test('banner, compact status and full menu are shown on start',async()=>{
  const h=harness();h.send('2');await h.done;
  for(const label of ['复旦图书馆预约系统','开发者：yoki','Fudan Library Seat OS','登录态','1、进行预约','3、只读检查','9、配置','2、退出','座位 038'])
    assert.ok(h.text().includes(label),label);
});

test('every menu key, name and Chinese alias resolves to one command',()=>{
  const seen=new Set();
  for(const c of COMMANDS){
    assert.ok(!seen.has(c.key));seen.add(c.key);
    for(const k of [c.key,c.name,...c.aliases])assert.equal(resolveCommand(k),c.name,k);
  }
  assert.equal(resolveCommand('0'),'stop');assert.equal(resolveCommand('HELP'),'help');assert.equal(resolveCommand('nope'),null);
});

test('menu columns align even with CJK labels and colors',()=>{
  const lines=renderMenu(createTheme(true)).split('\n').slice(1,1+COMMANDS.length).map(stripAnsi);
  const descStart=lines.map((l,i)=>displayWidth(l.slice(0,l.indexOf(COMMANDS[i].desc))));
  assert.equal(new Set(descStart).size,1);
});

test('3 runs a read-only check task and reports available seats without booking',async()=>{
  let books=0,checks=0;
  const h=harness({book:async()=>{books++;},tasks:{check:async({signal,log})=>{checks++;assert.equal(signal.aborted,false);log('[t] 039：full');
    return {status:'ready',results:[{seat:'039',status:'full'},{seat:'038',status:'available'}]};}}});
  h.send('3');await tick();h.send('2');await h.done;
  assert.equal(checks,1);assert.equal(books,0);assert.match(h.text(),/只读检查完成：可约座位 038。未提交预约/);
  assert.match(h.text(),/用时 \d+秒/);
});

test('read-only commands work while booking runs; other tasks and config writes are refused',async()=>{
  const running=deferred();let checks=0;
  const h=harness({book:async()=>{await running.promise;},tasks:{check:async()=>{checks++;}}});
  h.send('1');h.send('status');h.send('history');h.send('logs 3');h.send('3');h.send('config seats 038');h.send('config');
  assert.match(h.text(),/系统状态/);assert.match(h.text(),/运行记录/);assert.match(h.text(),/\[log\] line 2/);
  assert.match(h.text(),/预约任务正在运行/);assert.match(h.text(),/座位优先级/);
  assert.equal(checks,0);assert.equal(h.updates.length,0);
  running.resolve();await tick();h.send('2');await h.done;
});

test('config command validates and saves seat priority and numeric settings',async()=>{
  const h=harness();
  h.send('config seats 38 39');h.send('config interval 800');h.send('config seats 041');h.send('config interval fast');h.send('2');await h.done;
  assert.deepEqual(h.updates,[{seat_priority:['038','039']},{poll_interval_ms:800}]);
  assert.match(h.text(),/配置已保存/);assert.match(h.text(),/未保存：仅允许座位/);assert.match(h.text(),/未保存：请提供整数/);
});

test('help, version, Chinese aliases and quit',async()=>{
  let books=0;const h=harness({book:async()=>{books++;}});
  h.send('help');h.send('v');h.send('预约');await tick();h.send('quit');await h.done;
  assert.match(h.text(),/命令手册/);assert.match(h.text(),/安全边界/);assert.match(h.text(),/FDLIB OS v\d/);assert.equal(books,1);
});

test('task errors are reported per task and return to the menu',async()=>{
  const h=harness({tasks:{login:async()=>{throw new Error('认证或预约页加载超时。');},doctor:async()=>{throw new Error('ECONNRESET at https://x');}}});
  h.send('5');await tick();h.send('6');await tick();h.send('2');await h.done;
  assert.match(h.text(),/登录未完成：认证或预约页加载超时/);
  assert.match(h.text(),/网络诊断未完成：请检查配置/);assert.doesNotMatch(h.text(),/https:\/\/x/);
});

test('terminal mode colors output and rings the bell only on verified booking success',async()=>{
  const h=harness({book:async()=>({status:'success',winners:['039']}),terminal:true});
  h.input.write('1\r');await tick();h.input.write('2\r');await h.done;
  assert.match(h.text(),/\x1b\[/);assert.ok(h.text().includes('\x07'));assert.match(stripAnsi(h.text()),/预约成功！座位：039/);
});

test('session-backed tasks re-authenticate once when the headless session expired',async()=>{
  const calls=[];let prepared=0;
  const services={hasSession:()=>true,prepare:async()=>{prepared++;},
    run:async(args,mode)=>{calls.push(mode);return calls.length===1?{needsLogin:true,submitted:0}:{status:'unavailable',results:[]};}};
  const result=await checkFromMenu({log:()=>{}},services);
  assert.deepEqual(calls,['check','check']);assert.equal(prepared,1);assert.equal(result.status,'unavailable');
  calls.length=0;prepared=0;
  await bookFromMenu({log:()=>{}},{...services,run:async(a,m)=>{calls.push(m);return {needsLogin:true,submitted:1};}});
  assert.deepEqual(calls,['submit']);assert.equal(prepared,0);
});

test('outcome wording never reports uncertainty as success',()=>{
  assert.equal(describeOutcome('book',{status:'needs_review',needsReview:true,winners:['038']}).level,'warn');
  assert.equal(describeOutcome('book',{status:'stopped'}).text,'本次流程已结束，未确认预约成功。');
  assert.match(describeOutcome('dry',{status:'unavailable',results:[]}).text,/均已满或不可用/);
  assert.equal(describeOutcome('doctor',{status:'failed'}).level,'error');
});

test('one-shot commands return exit codes suitable for scripts',async()=>{
  const signals=new EventEmitter(),opts=extra=>({output:sink().stream,signals,env:{},status:fakeStatus,runs:()=>[],logTail:()=>[],...extra});
  assert.equal(await main(['version'],opts()),0);
  assert.equal(await main(['status'],opts()),0);
  assert.equal(await main(['bogus'],opts()),2);
  assert.equal(await main(['check'],opts({runners:{check:async()=>({status:'unavailable',results:[]})}})),0);
  assert.equal(await main(['--check'],opts({runners:{check:async()=>({status:'stopped',results:[]})}})),1);
  assert.equal(await main(['book'],opts({runners:{book:async()=>({status:'no_success'})}})),1);
  assert.equal(await main(['book'],opts({runners:{book:async()=>({status:'success',winners:['040']})}})),0);
  const out=sink();assert.equal(await main(['help'],opts({output:out.stream})),0);assert.match(out.text(),/命令手册/);
  assert.equal(signals.listenerCount('SIGINT'),0);
});

test('one-shot Ctrl+C aborts the running task',async()=>{
  const signals=new EventEmitter();let seen;
  const code=main(['book'],{output:sink().stream,signals,env:{},runners:{book:async({signal})=>{seen=signal;
    await new Promise(r=>signal.addEventListener('abort',r));throw new Error('aborted');}}});
  await tick();signals.emit('SIGINT');
  assert.equal(await code,1);assert.equal(seen.aborted,true);
});

test('display width, padding and durations handle CJK text',()=>{
  assert.equal(displayWidth('研习ab'),6);assert.equal(displayWidth(createTheme(true).red('座位')),4);
  assert.equal(displayWidth(padEnd('座位',8)),8);
  assert.equal(formatDuration(83000),'1分23秒');assert.equal(formatDuration(3_720_000),'1小时2分');
  assert.equal(formatAge(30000),'刚刚');assert.equal(formatAge(7_200_000),'2 小时前');assert.equal(formatAge(NaN),'时间未知');
});

test('banner rows have equal width and statuses map to readable labels',()=>{
  const rows=bannerArt().map(r=>r.length);assert.equal(rows.length,6);
  assert.ok(bannerArt('FDLIB OS').every(r=>r.length>40));
  const t=createTheme(false);
  assert.equal(statusLabel(t,'success'),'预约成功');assert.equal(statusLabel(t,'RESULT_UNKNOWN'),'结果未知');
  assert.equal(paintLog(t,'[x] 预约成功：038'),'[x] 预约成功：038');
});

test('run history is newest-first and tolerates unreadable reports',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fdlib-'));
  try{
    fs.writeFileSync(path.join(dir,'run-parallel-20261124-080000.json'),JSON.stringify({version:3,mode:'submit',status:'success',winners:['038'],submitted:1,results:[{seat:'038',refreshCount:5},{seat:'039',refreshCount:4}]}));
    fs.writeFileSync(path.join(dir,'run-v2-20261126-090000.json'),JSON.stringify({version:2,mode:'check',status:'full'}));
    fs.writeFileSync(path.join(dir,'run-parallel-20261125-080000.json'),'{broken');
    fs.writeFileSync(path.join(dir,'unrelated.json'),'{}');
    const runs=readRuns(dir);
    assert.deepEqual(runs.map(r=>r.status),['full','unreadable','success']);
    assert.equal(runs[2].refreshes,9);assert.equal(runs[2].kind,'parallel');
    assert.deepEqual(readRuns(path.join(dir,'missing')),[]);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('log tail returns the last lines only',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fdlib-')),file=path.join(dir,'booking.log');
  try{
    fs.writeFileSync(file,Array.from({length:500},(_,i)=>'line '+i).join('\r\n')+'\r\n');
    assert.deepEqual(tailLog(file,3),['line 497','line 498','line 499']);
    assert.deepEqual(tailLog(path.join(dir,'none.log')),[]);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('session info reports age and completeness without exposing tokens',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fdlib-')),file=path.join(dir,'s.json');
  try{
    assert.equal(sessionInfo(file).exists,false);
    fs.writeFileSync(file,JSON.stringify({savedAt:'2026-11-26T00:00:00Z',sessionStorage:{token:'secret'}}));
    const info=sessionInfo(file,Date.parse('2026-11-26T02:00:00Z'));
    assert.equal(info.complete,true);assert.equal(info.ageMs,7_200_000);assert.ok(!JSON.stringify(info).includes('secret'));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('config updates are validated against the full config and written atomically',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fdlib-')),file=path.join(dir,'config.json'),example=path.join(dir,'example.json');
  try{
    fs.writeFileSync(example,JSON.stringify({...fakeConfig(),target_date:'today',release_time:'08:00:00',release_weekday:1,poll_window_ms:30000}));
    fs.writeFileSync(file,JSON.stringify({headless:false}));
    updateConfig(parseConfigCommand(['seats','38,40']),{file,example});
    assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{headless:false,seat_priority:['038','040']});
    assert.throws(()=>updateConfig({seat_priority:['041']},{file,example}),/仅允许座位/);
    assert.throws(()=>updateConfig({parallel_workers:9},{file,example}),/parallel_workers/);
    assert.throws(()=>updateConfig({poll_interval_ms:100},{file,example}),/poll_interval_ms/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).seat_priority,['038','040']);
    assert.ok(!fs.existsSync(file+'.tmp'));
    assert.throws(()=>parseConfigCommand(['color','red']),/未知配置项/);assert.throws(()=>parseConfigCommand(['seats']),/请提供座位/);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
