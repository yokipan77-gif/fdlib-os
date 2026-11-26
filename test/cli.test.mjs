import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough,Writable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {runCli,bookFromMenu,main,resolveCommand} from '../src/cli.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
const fakeConfig=()=>({building:'理科馆',floor:'二层',area:'研习空间(203)',seat_priority:['039','037','038','040'],parallel_workers:4,
  poll_interval_ms:500,poll_jitter_ms:100,poll_global_gap_ms:250,page_timeout_ms:25000,network_mode:'direct'});
const fakeStatus=()=>({config:fakeConfig(),configError:null,session:{exists:true,complete:true,ageMs:3600000},
  browser:{ok:true,name:'Microsoft Edge'},credentials:false,last:null});
function harness(book=async()=>{},terminal=false,extra={}){
 let text='';const updates=[];
 const input=new PassThrough(),signals=new EventEmitter();
 const output=new Writable({write(chunk,enc,done){text+=chunk.toString();done();}});
 if(terminal){input.isTTY=true;input.setRawMode=()=>{};output.isTTY=true;output.columns=100;}
 const done=runCli({input,output,book,signals,env:{},status:fakeStatus,runs:()=>[],logTail:()=>['[2026/11/26 08:00:00] 预约成功：038'],
  configStore:{load:fakeConfig,update:patch=>{updates.push(patch);}},...extra});
 return {input,signals,done,updates,text:()=>text,send:value=>input.write(value+'\n')};
}
test('CLI shows requested title, exits normally and removes signal listeners',async()=>{
 let calls=0;const h=harness(async()=>{calls++;});h.send('2');await h.done;
 for(const label of ['复旦图书馆预约系统','开发者：yoki','1、进行预约','2、退出','已退出。'])assert.ok(h.text().includes(label));
 assert.equal(calls,0);assert.equal(h.signals.listenerCount('SIGINT'),0);assert.equal(h.signals.listenerCount('SIGTERM'),0);
});
test('completion returns to menu; a new selection creates a fresh task',async()=>{
 let calls=0;const signals=[];
 const h=harness(async({signal})=>{calls++;signals.push(signal);});
 h.send('1');await tick();assert.match(h.text(),/本次流程已结束/);
 h.send('1');await tick();h.send('2');await h.done;
 assert.equal(calls,2);assert.notEqual(signals[0],signals[1]);assert.ok(signals.every(s=>!s.aborted));
});
test('invalid input and end-of-input never book',async()=>{
 let calls=0;const h=harness(async()=>{calls++;});h.send('xyz');h.send('');h.input.end();await h.done;
 assert.equal(calls,0);assert.match(h.text(),/未知命令：xyz/);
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
 cleanup.resolve();await tick();assert.equal((h.text().match(/1、进行预约/g)||[]).length,2);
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

test('menu invokes immediate continuous submission without a schedule check',async()=>{
 let calls=0;
 const result=await bookFromMenu({log:()=>{}},{hasSession:()=>true,prepare:async()=>assert.fail('already authenticated'),
  run:async(args,mode,options)=>{
   calls++;assert.equal(mode,'submit');assert.ok(args.includes('--now'));assert.ok(args.includes('--continuous'));
   assert.equal(options.setExitCode,false);return {status:'success',winners:['038']};
  }});
 assert.equal(calls,1);assert.equal(result.status,'success');
});

test('menu displays verified success and does not automatically restart',async()=>{
 let calls=0;const h=harness(async()=>{calls++;return {status:'success',winners:['038']};});
 h.send('1');await tick();assert.match(h.text(),/预约成功！座位：038。已停止刷新/);
 assert.doesNotMatch(h.text(),/周一|30 秒|建议提前/);assert.equal(calls,1);
 h.send('2');await h.done;
});

test('menu never displays an uncertain result as success',async()=>{
 const h=harness(async()=>({status:'needs_review',needsReview:true,winners:['038']}));
 h.send('1');await tick();assert.match(h.text(),/预约结果需要核对/);assert.doesNotMatch(h.text(),/预约成功！/);
 h.send('2');await h.done;
});
