import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough,Writable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {stripVTControlCharacters} from 'node:util';
import {runCli,bookFromMenu,box,width,availabilityLine} from '../cli.mjs';
import {rooms,STUDY_READ_ONLY} from '../catalog.mjs';
import {runOrdered} from '../ordered.mjs';
import {petFrame,PET_ROWS,PET_WIDTH} from '../pet.mjs';

const ordinary={building:'理科馆',floor:'二层',area:'外国教材中心(东借阅室)(201室)',target_date:'today',seat_priority:['038']};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
function harness(book=async()=>{},terminal=false,preferences={load:()=>ordinary,save:()=>{}},env={}){
 let text='';
 const input=new PassThrough(),signals=new EventEmitter();
 const output=new Writable({write(chunk,enc,done){text+=chunk.toString();done();}});
 if(terminal){input.isTTY=true;input.setRawMode=()=>{};output.isTTY=true;output.columns=100;}
 const done=runCli({input,output,book,signals,env,preferences});
 return {input,output,signals,done,text:()=>text,send:value=>input.write(value+'\n')};
}
test('Beijing midnight updates the header in place while a command is being typed',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-12-13T15:59:59Z')});
 const h=harness(undefined,true);
 const initial=stripVTControlCharacters(h.text());
 assert.match(initial,/复旦图书馆预约系统[^\n]+12\/13 周日\s+北京时间\s+23:59:59/);
 h.input.write('/sta');
 const before=h.text().length;
 t.mock.timers.tick(1000);
 const update=h.text().slice(before);
 assert.match(update,/00:00:00/);
 assert.match(update,/12\/14\s*周一/);
 assert.doesNotMatch(update,/\n|座位|账号|余量/);
 h.input.write('tus\r2\r');await h.done;
 assert.equal(h.text().split('北京时间').length-1,2);
 const end=h.text();
 t.mock.timers.tick(2000);
 assert.equal(h.text(),end);
});
test('clock fits a narrow terminal and pauses on the private account screen',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-12-13T00:00:00Z')});
 const h=harness(undefined,true);
 h.input.write('4\r');
 h.output.columns=44;h.output.emit('resize');
 const privateView=h.text();
 t.mock.timers.tick(1000);
 assert.equal(h.text(),privateView);
 h.input.write('\x03');
 assert.match(stripVTControlCharacters(h.text().slice(privateView.length)),/\n  北京时间  08:00:01\r?\n/);
 const before=h.text().length;
 t.mock.timers.tick(1000);
 assert.match(h.text().slice(before),/08:00:02/);
 h.input.write('2\r');await h.done;
});
test('CLI shows a campus-wide title, exits normally and removes signal listeners',async()=>{
 let calls=0;const h=harness(async()=>{calls++;});h.send('2');await h.done;
 for(const label of ['复旦图书馆预约系统','江湾','邯郸','张江','枫林','1、进行预约','2、退出','/help','已退出。'])assert.ok(h.text().includes(label));
 assert.doesNotMatch(h.text(),/开发者|yoki|研习空间|默认登录|FDLIB OS|[\u2580\u2584]/);
 assert.equal(calls,0);assert.equal(h.signals.listenerCount('SIGINT'),0);assert.equal(h.signals.listenerCount('SIGTERM'),0);
});
test('welcome box borders line up with CJK text',()=>{
 const lines=box(['复旦图书馆预约系统','','江湾 · 邯郸 · 张江 · 枫林']).split('\n');
 assert.equal(new Set(lines.map(width)).size,1);assert.ok(lines[0].startsWith('╭')&&lines.at(-1).startsWith('╰'));
});

test('saved personal settings stay off the landing screen and survive status and home',async()=>{
 const saved={building:'理科馆',floor:'二层',area:'研习空间(203)',seat_priority:['046','045']};
 const h=harness(async()=>assert.fail('no booking'),true,{load:()=>saved,save:()=>assert.fail('no preference change')});
 const personal=/开发者|yoki|研习空间|理科馆|\b046\b|\b045\b|默认 UIS/;
 assert.doesNotMatch(stripVTControlCharacters(h.text()),personal);
 h.input.write('/status\r');
 assert.match(stripVTControlCharacters(h.text()),/研习空间\(203\)[\s\S]*046\s+045/);
 const offset=h.text().length;
 h.input.write('/home\r2\r');await h.done;
 assert.match(h.text().slice(offset),/\x1b\[1;1H\x1b\[0?J/);
 assert.doesNotMatch(stripVTControlCharacters(h.text().slice(offset)),personal);
});

test('all pet frames occupy the same rectangle with no embedded cursor or newline controls',()=>{
 const states=['idle','pet','waiting','typing','search','success','alert','choose'];
 for(const mood of states){
   const seen=new Set();
   for(let i=0;i<42;i++){
     const rows=petFrame(i,mood);
     assert.equal(rows.length,PET_ROWS);
     for(const row of rows){
       assert.equal(width(stripVTControlCharacters(row)),PET_WIDTH);
       assert.match(row.replace(/\x1b\[[0-9;]+m/g,''),/^[ ▄▀]+$/);
     }
     seen.add(rows.join(''));
   }
   assert.ok(seen.size>=3,mood);
 }
 assert.notDeepEqual(petFrame(1,'success'),petFrame(1,'alert'));
});

test('F3 pets the cat while preserving partial commands, and timers end with the session',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-12-13T00:00:00Z')});
 let calls=0;const h=harness(async()=>{calls++;},true);
 assert.match(h.text(),/摸摸小阅/);
 h.input.write('/sta');
 const start=h.text().length;
 h.input.write('\x1bOR');t.mock.timers.tick(600);
 const updates=h.text().slice(start);
 assert.match(updates,/255;101;144/);
 assert.doesNotMatch(updates,/\n|复旦图书馆|预约详情/);
 assert.ok(updates.includes('\x1b7'));
 assert.equal(updates.split('\x1b7').length,updates.split('\x1b8').length);
 h.input.write('tus\r');assert.match(h.text(),/默认 UIS 账号/);
 h.input.write('/pet off\r');const off=h.text().length;
 t.mock.timers.tick(2600);assert.doesNotMatch(h.text().slice(off),/[▀▄]/);
 h.input.write('/pet on\r/pet\r');t.mock.timers.tick(1000);
 assert.match(h.text().slice(off),/255;101;144/);
 h.input.write('2\r');await h.done;const end=h.text().length;
 t.mock.timers.tick(5000);assert.equal(h.text().length,end);assert.equal(calls,0);
});

test('task feedback moves from searching to waiting and celebrates only a confirmed result',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-12-13T00:00:00Z')});
 for(const review of [false,true]){
   const gate=deferred();
   let progress;
   const h=harness(async({onProgress})=>{progress=onProgress;return gate.promise;},true);
   const checkFrame=(frame,mood,row)=>{
     const start=h.text().length;
     t.mock.timers.tick(200);
     assert.ok(h.text().slice(start).includes(petFrame(frame,mood)[row]),mood);
   };
   h.input.write('1\r');
   checkFrame(1,'search',4);
   progress({phase:'waiting',refreshes:0,submitted:0});
   checkFrame(2,'waiting',0);
   gate.resolve(review?{status:'needs_review',submitted:1}:{status:'success',winners:['012'],submitted:1});
   await tick();
   checkFrame(1,review?'alert':'success',0);
   h.input.write('2\r');await h.done;
 }
});

test('width, reduced motion, no color and redirected logs preserve the text menu',async()=>{
 for(const [terminal,env] of [[false,{}],[true,{NO_COLOR:'1'}],[true,{FDLIB_PET:'0'}],[true,{TERM:'dumb'}]]){
   const h=harness(undefined,terminal,undefined,env);
   assert.doesNotMatch(h.text(),/[▀▄]|摸摸小阅/);
   h.send('/pet');h.send('2');await h.done;
   assert.match(h.text(),/复旦图书馆预约系统/);
   if(env.FDLIB_PET!=='0')assert.doesNotMatch(h.text(),/[▀▄]/);
 }
 const h=harness(undefined,true);
 h.output.rows=14;
 const short=h.text().length;h.output.emit('resize');
 assert.doesNotMatch(h.text().slice(short),/[▀▄]|摸摸小阅/);
 h.output.rows=15;
 for(const cols of [44,59,65,68,72,80,110]){
   const start=h.text().length;
   h.output.columns=cols;h.output.emit('resize');
   // Readline refreshes the prompt before our resize handler clears the viewport.
   const view=stripVTControlCharacters(h.text().slice(start).split('\x1b[1;1H').at(-1));
   assert.equal(view.includes('摸摸小阅'),cols>=59);
   for(const line of view.split('\n'))assert.ok(width(line)<cols,cols+' '+line);
 }
 h.input.write('2\r');await h.done;
});
test('slash commands mirror the numeric menu',async()=>{
 let calls=0;const h=harness(async()=>{calls++;});
 h.send('/help');h.send('/book');await tick();h.send('/exit');await h.done;
 assert.match(h.text(),/\/book\s+进行预约/);assert.equal(calls,1);assert.match(h.text(),/⏺ 进行预约/);
});
test('completion returns to menu; a new selection creates a fresh task',async()=>{
 let calls=0;const signals=[];
 const h=harness(async({signal})=>{calls++;signals.push(signal);});
 h.send('1');await tick();assert.match(h.text(),/本次流程已结束/);
 h.send('1');await tick();h.send('2');await h.done;
 assert.equal(calls,2);assert.notEqual(signals[0],signals[1]);assert.ok(signals.every(s=>!s.aborted));
});
test('invalid input and end-of-input never book',async()=>{
 let calls=0;const h=harness(async()=>{calls++;});h.send('99');h.input.end();await h.done;
 assert.equal(calls,0);assert.match(h.text(),/未知命令/);
});

test('2 aborts a running task immediately but exits only after cleanup',async()=>{
 const cleanup=deferred();let signal,exited=false;
 const h=harness(async options=>{signal=options.signal;await cleanup.promise;});
 h.done.then(()=>{exited=true;});h.send('1');h.send('2');
 assert.equal(signal.aborted,true);await tick();assert.equal(exited,false);
 cleanup.resolve();await h.done;assert.equal(exited,true);assert.match(h.text(),/正在停止任务并退出/);
 assert.equal((h.text().match(/1、进行预约/g)||[]).length,1);
});

test('duplicate 1 is ignored while running and never replays after completion',async()=>{
 const running=deferred();let calls=0;
 const h=harness(async()=>{calls++;await running.promise;});
 h.send('1');h.send('1');h.send('1');running.resolve();await tick();
 assert.equal(calls,1);assert.match(h.text(),/预约任务正在运行/);
 h.send('2');await h.done;
});

test('0 returns to the menu after cleanup, and the next task is not aborted',async()=>{
 const cleanup=deferred();const seen=[];
 const h=harness(async({signal})=>{seen.push(signal);if(seen.length===1)await cleanup.promise;});
 h.send('1');h.send('0');assert.equal(seen[0].aborted,true);
 h.send('1');assert.equal(seen.length,1);cleanup.resolve();await tick();
 h.send('1');await tick();assert.equal(seen.length,2);assert.equal(seen[1].aborted,false);
 h.send('2');await h.done;
});

test('Ctrl+C stops an active task and returns to menu; Ctrl+C at menu exits',async()=>{
 const cleanup=deferred();let signal;
 const h=harness(async opts=>{signal=opts.signal;await cleanup.promise;});
 h.send('1');h.signals.emit('SIGINT');assert.equal(signal.aborted,true);
 cleanup.resolve();await tick();assert.match(h.text(),/⏺ 任务已停止/);
 h.signals.emit('SIGINT');await h.done;
});

test('input closing during a task cancels it and waits for cleanup',async()=>{
 const cleanup=deferred();let signal;
 const h=harness(async opts=>{signal=opts.signal;await cleanup.promise;});
 h.send('1');h.input.end();await tick();assert.equal(signal.aborted,true);
 cleanup.resolve();await h.done;
});

test('booking failure returns to the menu without changing the CLI exit code',async()=>{
 const before=process.exitCode,h=harness(async()=>{throw new Error('offline failure');});
 h.send('1');await tick();assert.match(h.text(),/启动失败/);h.send('2');await h.done;
 assert.equal(process.exitCode,before);
});

test('terminal input supports backspace and Ctrl+C key events',async()=>{
 const previousTerm=process.env.TERM;process.env.TERM='xterm';
 try{
 const cleanup=deferred();let calls=0,signal;
 const h=harness(async opts=>{calls++;signal=opts.signal;opts.log('离线进度');await cleanup.promise;},true);
 h.input.write('9\x7f1\r');await tick();assert.equal(calls,1);
 h.input.write('\x03');assert.equal(signal.aborted,true);cleanup.resolve();await tick();
 h.input.write('2\r');await h.done;assert.match(h.text(),/离线进度/);
 }finally{if(previousTerm===undefined)delete process.env.TERM;else process.env.TERM=previousTerm;}
});

test('203 blocks both booking commands for saved and manually selected targets without switching rooms',async()=>{
 const calls=[];
 const h=harness(async opts=>{calls.push([opts.settings.area,opts.check,opts.monitor]);},
   false,{load:()=>({}),save:()=>{}});
 h.input.write('1\n/room\n理科馆\n二层\n203\n42\n/book\n6\n');await tick();
 h.send('8');await tick();h.send('2');await h.done;
 assert.equal(h.text().split(STUDY_READ_ONLY).length-1,2);
 assert.deepEqual(calls,[['研习空间(203)',true,false],['研习空间(203)',true,true]]);
 assert.doesNotMatch(h.text(),/⏺ 进行预约|预约成功！/);
});

test('203 rejects immediate and future submissions before login or waiting, including direct ordered calls',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-30T10:00:00+08:00')});
 const room=rooms.find(r=>r.kind==='study');
 for(const target_date of ['today','2027-01-04']){
   const settings={...room,area:'研习空间（203）',target_date,seat_priority:['042']};
   await assert.rejects(bookFromMenu({settings},{}),{code:'READ_ONLY'});
   await assert.rejects(runOrdered([],'submit',{settings}),{code:'READ_ONLY'});
 }
});

test('all 30 other rooms retain booking, including 201 and medical rooms with matching IDs',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-30T10:00:00+08:00')});
 const sent=[];
 for(const room of rooms.filter(r=>r.kind!=='study')){
   const seat=(room.kind==='b1'?'B':'')+String(room.ranges[0][0]).padStart(3,'0');
   const settings={...room,target_date:'today',seat_priority:[seat]};
   await bookFromMenu({settings},{hasSession:()=>true,run:async(args,mode,opts)=>{
     assert.equal(mode,'submit');assert.equal(opts.settings.area,room.area);
     sent.push(room.area);return {submitted:1,status:'success',winners:[seat]};
   }});
 }
 assert.equal(sent.length,30);assert.ok(sent.includes(ordinary.area));
});

test('menu invokes immediate continuous submission without a schedule check',async()=>{
 let calls=0;
 const result=await bookFromMenu({settings:ordinary,log:()=>{}},{hasSession:()=>true,prepare:async()=>assert.fail('already authenticated'),
  run:async(args,mode,options)=>{
   calls++;assert.equal(mode,'submit');assert.ok(args.includes('--now'));assert.ok(args.includes('--continuous'));
   assert.equal(options.setExitCode,false);return {status:'success',winners:['038']};
  }});
 assert.equal(calls,1);assert.equal(result.status,'success');
});

test('CLI shows ordered seats and saves only distinct seats',async()=>{
 const saved=[];
 const h=harness(undefined,false,{load:()=>ordinary,save:target=>saved.push(target)});
 h.input.write('3\n10\n3\n10,11\n3\n10-12\n2\n');await h.done;
 const menus=h.text().split('位置已保存。');
 assert.match(menus[1],/座位\s+010\s+按序选一座/);
 assert.match(menus[2],/座位\s+010\s+011\s+按序选一座/);
 assert.match(menus[3],/座位\s+010\s+011\s+012\s+按序选一座/);
 assert.deepEqual(saved[1].seat_priority,['010','011']);
 assert.equal(saved[1].parallel_workers,2);
});

test('menu displays verified success and does not automatically restart',async()=>{
 let calls=0;const h=harness(async()=>{calls++;return {status:'success',winners:['038']};});
 h.send('1');await tick();assert.match(h.text(),/预约成功！座位：038。已停止刷新/);
 assert.doesNotMatch(h.text(),/周一任务|30 秒|建议提前/);assert.equal(calls,1);
 h.send('2');await h.done;
});

test('a fresh UIS login can recover expiry during polling without losing the refresh total',async()=>{
 const account={credentials:{username:'test-user',password:'test-only'}},events=[];
 let logins=0,runs=0;
 const result=await bookFromMenu({settings:ordinary,account,log:()=>{},onProgress:p=>events.push(p)},{
   hasSession:()=>assert.fail('must not use the default account'),
   prepare:async(_,opts)=>{assert.equal(opts.account,account);account.snapshot={};logins++;},
   run:async(_args,mode,opts)=>{
     assert.equal(mode,'submit');
     if(++runs===1)return {needsLogin:true,submitted:0,results:[{refreshCount:39},{refreshCount:33}]};
     opts.onProgress({phase:'refreshing',refreshes:1,submitted:0});
     return {status:'success',submitted:1,winners:['006']};
   },
 });
 assert.equal(result.status,'success');assert.equal(logins,2);assert.equal(runs,2);
 assert.deepEqual(events.map(p=>[p.phase,p.refreshes]),[['relogin',72],['refreshing',73]]);
});

test('session recovery is bounded and never replays an uncertain write or a rate limit',async()=>{
 for(const [result,expected] of [
   [{needsLogin:true,submitted:0},2],
   [{needsLogin:true,submitted:1,needsReview:true},1],
   [{needsLogin:true,submitted:0,stopReason:'RATE_LIMITED'},1],
 ]){
   let runs=0;
   await bookFromMenu({settings:ordinary,log:()=>{}},{hasSession:()=>true,prepare:async()=>{},run:async()=>{runs++;return result;}});
   assert.equal(runs,expected);
 }
});

test('live booking distinguishes non-target space, a pending write, retry and confirmed success',async()=>{
 const gate=deferred();let options;
 const h=harness(async opts=>{options=opts;return gate.promise;},true);
 h.input.write('3\r1,6\r1\r');
 const render=()=>stripVTControlCharacters(h.text());
 options.onProgress({phase:'refreshing',refreshes:72,submitted:0});
 options.onAvailability({observedAt:3000,free:1,total:46,available:['038']});
 assert.match(render(),/目标暂不可选，持续刷新.*刷新 72 次.*提交 0 次/);
 assert.match(render(),/全区空余 1 \/ 46.*目标可选 无/);
 h.input.write('/sta');
 options.onProgress({phase:'pending',refreshes:73,submitted:1,pending:['006']});
 assert.match(render(),/006 已提交，等待确认.*提交 1 次/);
 assert.doesNotMatch(render(),/预约成功！/);
 h.input.write('tus\r');
 assert.equal(render().split('北京时间').length-1,3);
 options.onProgress({phase:'retrying',refreshes:73,submitted:1});
 assert.match(render(),/预约未成功，继续刷新/);
 options.onProgress({phase:'finishing',refreshes:74,submitted:2});
 gate.resolve({status:'success',submitted:2,winners:['006']});await tick();
 assert.match(render(),/预约成功！座位：006。已停止刷新。刷新 74 次，提交 2 次/);
 h.input.write('/status\r');
 assert.match(render(),/上次.*预约成功！座位：006/);
 h.input.write('/logout\r/status\r2\r');await h.done;
 assert.doesNotMatch(render().split('已退出，请输入 4').at(-1),/预约成功！/);
});

test('stopping before any submission reports zero writes and does not suggest a pending booking',async()=>{
 const h=harness(async({signal,onProgress})=>{
   onProgress({phase:'refreshing',refreshes:9,submitted:0});
   await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
   return {status:'stopped',submitted:0};
 },true);
 h.input.write('1\r0\r');await tick();h.input.write('2\r');await h.done;
 assert.match(stripVTControlCharacters(h.text()),/任务已停止。本次未提交预约。刷新 9 次，提交 0 次/);
});

test('menu never displays an uncertain result as success',async()=>{
 const h=harness(async()=>({status:'needs_review',needsReview:true,winners:['038']}));
 h.send('1');await tick();assert.match(h.text(),/预约结果需要核对/);assert.doesNotMatch(h.text(),/预约成功！/);
 h.send('2');await h.done;
});

test('editing a known location by name changes both read-only check and immediate booking',async()=>{
 const seen=[],saved=[];
 const h=harness(async ({settings,check})=>{seen.push({settings,check});},false,{load:()=>({}),save:t=>saved.push(t)});
 for(const line of ['3','47','7，12 35-37','6'])h.send(line);
 await tick();
 for(const line of ['/room','文科馆','三层','报刊阅览室（311）','77','1'])h.send(line);
 await tick();h.send('/reset');h.send('2');await h.done;
 assert.deepEqual(seen[0].settings.seat_priority,['007','012','035','036','037']);
 assert.equal(seen[0].check,true);assert.equal(seen[0].settings.parallel_workers,5);
 assert.equal(seen[1].check,false);assert.equal(seen[1].settings.parallel_workers,1);
 assert.deepEqual(saved[1],{building:'文科馆',floor:'三层',area:'报刊阅览室(311)',seat_priority:['077'],parallel_workers:1});
 assert.equal(saved.length,3);assert.equal(saved[2],null);
});
test('local UIS typing is visible only on the temporary screen, not in history or task output',async()=>{
 const seen=[];
 const h=harness(async ({account})=>{seen.push({...account.credentials});},true);
 h.input.write('4\r123456789\rDiscardMe\x15Test&密 码!\r\x19\r\x1b[A\r6\r');
 await tick();
 h.input.write('4\r987654321\rAnotherTest\r6\r');await tick();
 h.input.write('/logout\r1\r2\r');await h.done;
 assert.deepEqual(seen,[{username:'123456789',password:'Test&密 码!'},{username:'987654321',password:'AnotherTest'}]);
 assert.match(h.text(),/123456789/);assert.match(h.text(),/Test&密 码!/);
 const normal=h.text().replace(/\x1b\[\?1049h[\s\S]*?\x1b\[\?1049l/g,'');
 assert.doesNotMatch(normal,/123456789|987654321|DiscardMe|Test&|AnotherTest/);
});
test('cancelling account entry keeps the previous account and clears partial input',async()=>{
 const seen=[];
 const h=harness(async ({account})=>{seen.push(account.credentials.username);},true);
 h.input.write('4\r12345678\rTestOnly\r4\r87654321\rPartial\x036\r');
 await tick();h.input.write('2\r');await h.done;
 assert.deepEqual(seen,['12345678']);assert.doesNotMatch(h.text().split('\x1b[?1049l').at(-1),/Partial|TestOnly/);
});
test('F2 masks typing, 7 previews only this account and exits on a key',async()=>{
 const h=harness(async()=>{},true);
 h.input.write('4\r\x1bOQ11112222\rDemo-Pass!\r');
 assert.doesNotMatch(h.text(),/11112222|Demo-Pass!/);
 h.input.write('7\r');
 assert.match(h.text(),/11112222/);assert.match(h.text(),/Demo-Pass!/);
 h.input.write(' \x0d/logout\r7\r2\r');await h.done;
 assert.match(h.text(),/请先用 4/);
});
test('account preview cannot be redirected to a pipe',async()=>{
 const h=harness();h.input.write('4\n11112222\nDemo-Pass!\n7\n2\n');await h.done;
 assert.doesNotMatch(h.text(),/11112222|Demo-Pass!/);
 assert.match(h.text(),/仅支持在本机/);
});
test('missing room data is distinct from zero free seats',()=>{
 assert.equal(availabilityLine(null,['012']),'余量待查询');
 assert.equal(availabilityLine({pending:true,observedAt:0},['012']),'预约周期待开放  ·  08:00:00');
});
test('the availability line keeps requested priority order and excludes other seats',()=>{
 const sample={observedAt:1000,free:3,total:46,available:['012','016','025']};
 assert.equal(availabilityLine(sample,['025','012']),'全区空余 3 / 46  ·  目标可选 025 012  ·  08:00:01');
});
test('a full room shows zero seats without claiming that the task has stopped',()=>{
 assert.equal(availabilityLine({observedAt:0,free:0,total:46,available:[]},['012']),'全区空余 0 / 46  ·  目标可选 无  ·  08:00:00');
});
test('live status shows the most recent whole-room count, filters targets and clears on room change',async()=>{
 const h=harness(async ({onAvailability,settings,monitor,check})=>{
   assert.equal(monitor,true);assert.equal(check,true);
   const available=[settings.seat_priority[0],'999'];
   onAvailability({observedAt:2000,free:2,total:46,available});
   onAvailability({observedAt:1500,free:9,total:46,available});
   onAvailability({observedAt:3000,free:0,total:46,available:[]});
 });
 h.input.write('3\n38,39\n8\n');await tick();
 h.input.write('/status\n3\n3\n2\n');await h.done;
 assert.match(h.text(),/全区空余 2 \/ 46  ·  目标可选 038  ·  08:00:02/);
 assert.match(h.text(),/全区空余 0 \/ 46  ·  目标可选 无/);
 assert.doesNotMatch(h.text(),/全区空余 9|999/);
 assert.doesNotMatch(h.text().split('位置已保存。').at(-1),/全区空余/);
});
test('monitor selects continuous check without submit flags',async()=>{
 const result=await bookFromMenu({monitor:true},{hasSession:()=>true,run:async(args,mode,opts)=>{
   assert.equal(mode,'check');assert.equal(opts.monitor,true);
   assert.ok(args.includes('--continuous'));assert.ok(!args.includes('--submit'));
   return {submitted:0};
 }});
 assert.equal(result.submitted,0);
});
test('a read-only check reports the existing seat even when the room is full',async()=>{
 const h=harness(async({onAvailability})=>{
  onAvailability({observedAt:3000,free:0,total:46,available:[]});
  return {currentBooking:{seat:'025',start:'2026-05-12',end:'2026-05-12'},submitted:0};
 });
 h.send('6');await tick();h.send('2');await h.done;
 assert.match(h.text(),/全区空余 0 \/ 46/);
 assert.match(h.text(),/已预约 025 号，2026-05-12 至 2026-05-12。本次只读检查未提交预约/);
 assert.doesNotMatch(h.text(),/预约成功！/);
});
test('custom UIS never falls back to default snapshot and only reuses its own room',async()=>{
 const account={credentials:{username:'test-user',password:'test-only'}};
 const settings={building:'馆',floor:'层',area:'区域'};
 let prepared=0;
 const services={hasSession:()=>assert.fail('default snapshot must not be read'),
  prepare:async(cfg,opt)=>{prepared++;opt.account.snapshot={scope:[cfg.building,cfg.floor,cfg.area].join('|')};},
  run:async(args,mode,opt)=>{
    assert.equal(mode,'check');assert.ok(!args.includes('--submit'));assert.equal(opt.account,account);
    return {status:'ready',submitted:0};
  }};
 for(const area of ['区域','区域','新区'])await bookFromMenu({check:true,account,settings:{...settings,area}},services);
 assert.equal(prepared,2);
});

test('campus menu and session-only date work with ordinary, weekly and B1 seats',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-30T10:00:00+08:00')});
 const settings=[],saved=[];
 const h=harness(async opt=>{settings.push(opt);return {submitted:0};},false,
   {load:()=>({}),save:v=>saved.push(v)});
 h.input.write('/times\n5\n1\n2\n68,1\n9\n3\n6\n');await tick();
 h.input.write('3\n4\n8\n');await tick();
 h.input.write('5\n邯郸\n9\n46\n/date\n2\n6\n');await tick();
 h.input.write('5\n枫林\n2\nB074,B073\n6\n');await tick();
 h.input.write('5\n3\n0\n/status\n2\n');await h.done;
 assert.deepEqual(settings.map(o=>[o.settings.area,o.settings.target_date,o.settings.seat_priority]),[
   ['B204参考阅览室','2027-01-01',['068','001']],
   ['B204参考阅览室','2027-01-01',['004']],
   ['研习空间(203)','2027-01-04',['046']],
   ['自修B区','today',['B074','B073']],
 ]);
 assert.ok(settings.every(o=>o.check));assert.ok(settings[1].monitor);
 assert.equal(saved.length,4);assert.ok(saved.every(r=>!('target_date' in r)));
 for(const name of ['江湾','邯郸','张江','枫林','待核实','21:30','12:00','08:00','00:00'])assert.ok(h.text().includes(name));
});

test('checking an unreleased day needs no login and a scheduled booking can be cancelled before login',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-30T10:00:00+08:00')});
 const h=harness(bookFromMenu);
 h.input.write('5\n2\n1\n6\n9\n3\n6\n');await tick();
 assert.match(h.text(),/2026-12-30 21:30 放位/);
 h.send('1');
 // Wait for the cross-window booking lock before testing cancellation during the wait.
 for(let i=0;i<100&&!h.text().includes('等待放位');i++)await tick();
 h.send('0');await tick();
 h.send('2');await h.done;
 assert.match(h.text(),/等待放位/);assert.match(h.text(),/任务已停止/);
 assert.doesNotMatch(h.text(),/预约成功！|已提交一次登录/);
});

test('Zhangjiang information cannot accidentally send a booking to the previous location',async()=>{
 let calls=0,saves=0;
 const h=harness(async()=>{calls++;},false,{load:()=>({}),save:()=>saves++});
 h.input.write('5\n3\n1\n0\n5\n理科馆\n二层\n未核实区域\n/cancel\n2\n');await h.done;
 assert.equal(calls,0);assert.equal(saves,0);
 assert.match(h.text(),/请重新选择校区/);assert.match(h.text(),/目录内没有该区域/);
});

test('B1 can wait for midnight but never reads a future seat from the previous day',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-12-31T23:59:59+08:00')});
 const settings={building:'医科馆',floor:'B1层',area:'自修A区',target_date:'2027-01-01',seat_priority:['B001']};
 const calls=[],services={hasSession:()=>true,run:async(args,mode,options)=>{
   calls.push([Date.now(),mode,options.settings.target_date]);return {status:'success',submitted:1};
 }};
 const check=await bookFromMenu({settings,check:true,log:()=>{}},services);
 assert.equal(check.status,'not_open');assert.equal(check.submitted,0);assert.equal(calls.length,0);
 const run=bookFromMenu({settings,log:()=>{}},services);
 t.mock.timers.tick(999);await tick();assert.equal(calls.length,0);
 t.mock.timers.tick(1);await run;
 assert.deepEqual(calls,[[Date.parse('2027-01-01T00:00:00+08:00'),'submit','2027-01-01']]);
});
