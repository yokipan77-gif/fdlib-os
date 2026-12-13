import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {menuTarget,loadTarget,saveTarget} from '../src/preferences.mjs';

const room={building:'理科馆',floor:'二层',area:'研习空间（203）'};
test('mixed seat lists preserve ordering, reject duplicates, invalid ranges and extra workers',()=>{
 const target=menuTarget(room,'３８、２, 7-9');
 assert.deepEqual(menuTarget({...room,area:'203'},'38,2,7-9'),target);
 assert.deepEqual(target.seat_priority,['038','002','007','008','009']);
 for(const invalid of ['','000','1,001','1-4,4','1-6','49','7-1','1a','1.2'])assert.throws(()=>menuTarget(room,invalid));
 assert.throws(()=>menuTarget({...room,area:'a|b'},'1'));
});
test('only location preferences persist across runs and reset restores defaults',t=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'fdlib-test-'));
 const file=path.join(temp,'target.json');
 t.after(()=>{fs.rmSync(file,{force:true});fs.rmdirSync(temp);});
 const target=menuTarget(room,'6 9');
 saveTarget({...target,password:'fake',token:'test',credentials:{username:'test'}},file);
 assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),target);
 assert.deepEqual(loadTarget(file),target);
 saveTarget(null,file);
 assert.deepEqual(loadTarget(file),{});
});
