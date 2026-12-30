import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import {runCli} from '../cli.mjs';
import {Stop} from '../policy.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function menu(overrides={}){
  const input=new PassThrough(),output=new PassThrough(),events=[];
  let text='',busy=false;
  output.on('data',data=>text+=data.toString());
  const background={
    busy:()=>busy,
    status:()=>busy?'后台正在等待 101 室 009 号':'',
    preview:(settings,account)=>{
      events.push(['preview',settings,!!account]);
      return '理科馆 101 · 009 · '+settings.target_date+' · 北京时间 21:30 放位';
    },
    start:async(settings,account)=>{
      events.push(['start',settings,!!account]);busy=true;return '已启动后台任务。';
    },
    stop:()=>{events.push(['stop']);busy=false;return '已请求停止后台。';},
    ...overrides,
  };
  const preferences={load:()=>({building:'理科馆',floor:'一层',area:'基础科学借阅室I(101室)',
    seat_priority:['009'],target_date:'today'}),save:()=>{}};
  const done=runCli({input,output,background,preferences,signals:new EventEmitter(),
    book:async()=>{events.push(['foreground']);}});
  return {events,done,input,text:()=>text,send:commands=>input.write(commands+'\n')};
}

test('background launch always requires its own confirmation',async()=>{
  const h=menu();
  assert.match(h.text(),/\/bg 后台预约/);
  assert.doesNotMatch(h.text(),/理科馆|009/);
  h.send('/bg\n/cancel\n/bg\n\n/bg\n1\n/bg\nyes\n/bg');h.input.end();
  await h.done;
  assert.deepEqual(h.events.map(e=>e[0]),Array(5).fill('preview'));
  for(const hint of ['北京时间 21:30','立即开始','成功一座即停','保持电脑唤醒','真实后台预约','输入 y 确认'])
    assert.ok(h.text().includes(hint),hint);
});

test('confirmation across midnight keeps the previewed day and seats, exit waits for startup',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-31T23:59:59+08:00')});
  let complete,started=0,actual;
  const h=menu({start:settings=>{
    started++;actual=settings;return new Promise(resolve=>{complete=resolve;});
  }});
  h.send('/bg');t.mock.timers.tick(2000);
  h.send('y\n/bg\ny\n1\n2');
  assert.equal(started,1);
  assert.strictEqual(actual,h.events[0][1]);
  assert.equal(actual.target_date,'2026-12-31');
  assert.deepEqual(actual.seat_priority,['009']);
  assert.doesNotMatch(h.text(),/已退出/);
  complete('已启动后台任务。');await h.done;
  assert.match(h.text(),/已启动后台任务。[\s\S]*已退出/);
});

test('background task survives menu stop and exit, blocks concurrent work and stays private on home',async()=>{
  const h=menu();
  h.send('/bg\ny');await tick();
  h.send('1\n6\n8\n/bg\n/jobs\n/status\n0');
  assert.equal(h.text().split('已有后台任务').length-1,4);
  assert.equal(h.text().split('后台正在等待 101 室 009 号').length-1,2);
  assert.match(h.text(),/后台任务继续运行/);
  const before=h.text().length;
  h.send('/home\n2');await h.done;
  assert.doesNotMatch(h.text().slice(before),/101|009/);
  assert.deepEqual(h.events.map(e=>e[0]),['preview','start']);
});

test('temporary account can be selected, sign-out prevents scheduling, explicit stop restores foreground',async()=>{
  const h=menu();
  h.send('/logout\n/bg\n4\nreader123\nsample-pass\n/bg\nY');await tick();
  h.send('/bgstop\n1');await tick();h.send('2');await h.done;
  assert.deepEqual(h.events.map(e=>e[0]),['preview','start','stop','foreground']);
  assert.equal(h.events[0][2],true);assert.equal(h.events[1][2],true);
  assert.match(h.text(),/请先输入 4 设置账号/);
  assert.doesNotMatch(h.text(),/reader123|sample-pass/);
});

test('invalid previews and failed starts do not create a foreground task or leak errors',async()=>{
  const h=menu({preview:()=>{throw new Stop('BAD_DATE','目标日期无效。');}});
  h.send('/bg\ny\n2');await h.done;
  assert.match(h.text(),/目标日期无效/);assert.equal(h.events.length,0);
  const failed=menu({start:async()=>{throw new Error('sensitive data');}});
  failed.send('/bg\ny\n2');await failed.done;
  assert.match(failed.text(),/\/jobs 核对/);assert.doesNotMatch(failed.text(),/sensitive data/);
  assert.deepEqual(failed.events.map(e=>e[0]),['preview']);
});
