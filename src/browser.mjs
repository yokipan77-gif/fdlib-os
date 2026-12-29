import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { PATHS,SITE,readJson,ensureDirectories,localTimestamp } from './config.mjs';
import {MEDICAL} from './catalog.mjs';

export function browserPath() {
  const paths=[process.env.BROWSER_PATH,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'];
  const found=paths.find(p=>p && fs.existsSync(p));
  if(!found) throw new Error('未找到 Edge/Chrome。');
  return found;
}
export function networkArgs(config) { return config.network_mode==='direct'?['--no-proxy-server']:[]; }

function acquireLock() {
  ensureDirectories();
  if(fs.existsSync(PATHS.lock)) {
    const pid=Number(fs.readFileSync(PATHS.lock,'utf8'));
    let running=false;
    if(Number.isInteger(pid)&&pid>0) {try{process.kill(pid,0);running=true;}catch(e){if(e.code!=='ESRCH')running=true;}}
    if(running) throw new Error('已有登录/预约程序运行，请先关闭它。');
    fs.unlinkSync(PATHS.lock);
  }
  fs.writeFileSync(PATHS.lock,String(process.pid),{flag:'wx'});
  return ()=>{if(fs.existsSync(PATHS.lock)&&fs.readFileSync(PATHS.lock,'utf8')===String(process.pid))fs.unlinkSync(PATHS.lock);};
}
export async function launchBrowser(config,{isolated=false}={}) {
  const unlock=acquireLock();
  let context;
  try {
    // Empty userDataDir gives an explicit UIS account a temporary, clean profile.
    context=await chromium.launchPersistentContext(isolated?'':PATHS.profile,{
      executablePath:browserPath(),headless:Boolean(config.headless),viewport:{width:1440,height:1000},
      locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block',args:networkArgs(config),
    });
    let saved={};
    if(!isolated)try{saved=readJson(PATHS.session);}catch{/* New profile. */}
    await context.addInitScript(({origin,token,userInfo})=>{
      if(location.origin!==origin||sessionStorage.getItem('helper-v2-restored'))return;
      sessionStorage.setItem('helper-v2-restored','1');
      // Restore once. Never overwrite fresh authentication on a subsequent navigation.
      if(!sessionStorage.getItem('token')&&token)sessionStorage.setItem('token',token);
      if(!sessionStorage.getItem('UserInfo')&&userInfo)sessionStorage.setItem('UserInfo',userInfo);
    },{origin:SITE.origin,token:saved.token,userInfo:saved.UserInfo});
    const page=context.pages()[0]||await context.newPage();
    page.setDefaultTimeout(config.page_timeout_ms);
    page.setDefaultNavigationTimeout(config.page_timeout_ms);
    return {context,page,close:async()=>{try{await context.close();}finally{unlock();}}};
  }catch(error){if(context)await context.close().catch(()=>{});unlock();throw error;}
}
export async function saveSession(page) {
  if(page.isClosed()||new URL(page.url()).origin!==SITE.origin)return false;
  const session=await page.evaluate(()=>({token:sessionStorage.getItem('token'),UserInfo:sessionStorage.getItem('UserInfo')}));
  if(!session.token||!session.UserInfo)return false;
  fs.writeFileSync(PATHS.session,JSON.stringify(session,null,2),'utf8');
  return true;
}
// In-memory snapshots retain bootstrap data that token-only restoration misses.
export async function captureWorkerSession(context,page,origin=SITE.origin) {
  if(![SITE.origin,MEDICAL].includes(origin)||new URL(page.url()).origin!==origin)throw new Error('尚未登录预约系统。');
  const storageState=await context.storageState();
  storageState.origins=storageState.origins.filter(o=>o.origin===origin);
  storageState.cookies=storageState.cookies.filter(c=>c.domain===new URL(origin).hostname);
  return {origin,storageState,sessionStorage:await page.evaluate(()=>
    Object.fromEntries(Object.entries(sessionStorage).filter(([key])=>key!=='axiosReq')))};
}
export async function restoreWorkerSession(context,snapshot) {
  const origin=snapshot.origin??SITE.origin;
  if(![SITE.origin,MEDICAL].includes(origin))throw new Error('未知预约站点。');
  await context.addInitScript(({origin,values})=>{
    if(location.origin!==origin||sessionStorage.getItem('parallel-restored'))return;
    for(const [key,value] of Object.entries(values))sessionStorage.setItem(key,value);
    sessionStorage.setItem('parallel-restored','1');
  },{origin,values:snapshot.sessionStorage});
}
export async function launchSnapshotBrowser(config,snapshot) {
  const unlock=acquireLock();let browser;
  try{
    browser=await chromium.launch({executablePath:browserPath(),headless:true,args:networkArgs(config)});
    const context=await browser.newContext({storageState:snapshot.storageState,viewport:{width:1440,height:1000},
      locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
    await restoreWorkerSession(context,snapshot);
    const page=await context.newPage();
    page.setDefaultTimeout(config.page_timeout_ms);page.setDefaultNavigationTimeout(config.page_timeout_ms);
    return {context,page,close:async()=>{try{await browser.close();}finally{unlock();}}};
  }catch(e){await browser?.close().catch(()=>{});unlock();throw e;}
}
export function loadCredentials() {
  let username=process.env.FDU_LIBRARY_USER||'',password=process.env.FDU_LIBRARY_PASSWORD||'';
  try{username||=readJson(PATHS.credentials).username||'';}catch{/* Optional. */}
  if(!password&&fs.existsSync(PATHS.password)){
    const script="$ErrorActionPreference='Stop'; $s=Get-Content -Raw -LiteralPath $env:FDU_PASSWORD_FILE | ConvertTo-SecureString; [Console]::OutputEncoding=[Text.Encoding]::UTF8; [Console]::Out.Write([pscredential]::new('u',$s).GetNetworkCredential().Password)";
    const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
      encoding:'utf8',windowsHide:true,timeout:5000,env:{...process.env,FDU_PASSWORD_FILE:PATHS.password},
    });
    if(result.status===0)password=result.stdout.replace(/^\uFEFF/,'');
  }
  return {username,password};
}
export async function screenshot(page,prefix) {
  if(!page||page.isClosed())return null;
  ensureDirectories();
  const file=path.join(PATHS.logs,localTimestamp()+'-'+prefix+'.png');
  try{await page.screenshot({path:file,fullPage:true,timeout:5000,mask:[page.locator('input')]});return file;}catch{return null;}
}
export async function tryAutoLogin(page,credentials={},explicit=false) {
  const origin=new URL(page.url()).origin;
  if(!['https://id.fudan.edu.cn',SITE.origin].includes(origin))return false;
  if(await page.locator('input[placeholder*=验证码]:visible, input[placeholder*=动态码]:visible, iframe[src*=captcha]:visible, .geetest_panel:visible').count())return false;
  const user=origin==='https://id.fudan.edu.cn'?page.locator('#login-username'):page.locator('input[placeholder*=学工号]');
  const pass=page.locator('input[type=password]:visible');
  if(await user.count()!==1||await pass.count()!==1)return false;
  // Check presence in the page; never extract browser-filled credentials.
  if(explicit&&(!credentials.username||!credentials.password))return false;
  if(credentials.username&&(explicit||!await user.evaluate(el=>Boolean(el.value.trim()))))await user.fill(credentials.username);
  if(credentials.password&&(explicit||!await pass.evaluate(el=>Boolean(el.value))))await pass.fill(credentials.password);
  if(!await user.evaluate(el=>Boolean(el.value.trim()))||!await pass.evaluate(el=>Boolean(el.value)))return false;
  const button=page.getByRole('button',{name:/^\s*登\s*录\s*$/});
  if(await button.count()!==1||!await button.isEnabled())return false;
  await button.click();
  return true;
}
export async function openReservation(page,config,log=console.log,{manual=false,account=null}={}) {
  let submitted=false,prompted=false,entered=false,listRequested=false,validData=false;
  const onResponse=async response=>{
    const u=new URL(response.url());
    if(u.origin===SITE.origin&&u.pathname==='/reserve/index/list'){
      try{validData=response.ok()&&Number((await response.json()).code)===0;}catch{validData=false;}
    }
  };
  page.on('response',onResponse);
  const credentials=manual?{}:account?.credentials??loadCredentials();
  const until=Date.now()+(config.headless?Math.min(config.login_timeout_ms,45000):config.login_timeout_ms);
  // The site's login entry initializes pageConfig and language data. A restored
  // token alone cannot safely bootstrap a direct link to the reservation shell.
  await page.goto(SITE.login,{waitUntil:'commit'});
  while(Date.now()<until){
    if(page.isClosed())throw new Error('浏览器已关闭，程序退出。');
    try {
      const url=new URL(page.url());
      if(url.origin===SITE.origin&&!/\/(login|cas)(\/|\?|$)/i.test(url.hash)){
        const token=await page.evaluate(()=>Boolean(sessionStorage.getItem('token')));
        const ready=token&&await page.locator('.filterContent > .header').isVisible();
        if(ready&&!listRequested){
          listRequested=true;
          await page.locator('.filterContent > .header .list').click();
        }
        if(ready&&validData){page.off('response',onResponse);if(!account)await saveSession(page);return;}
        if(token&&/^#\/home(?:[/?]|$)/.test(url.hash)&&!entered){
          log('已到图书馆首页，正在进入座位列表。');
          await page.goto(SITE.seats,{waitUntil:'commit'});entered=true;continue;
        }
      }else{listRequested=false;validData=false;}
      const trusted=['https://id.fudan.edu.cn',SITE.origin].includes(url.origin);
      if(trusted&&await page.locator('input[type=password]:visible').count()){
        const challenge=await page.locator('input[placeholder*=验证码]:visible, input[placeholder*=动态码]:visible, iframe[src*=captcha]:visible, .geetest_panel:visible').count();
        if(!manual&&!submitted&&(account||config.auto_login)&&!challenge&&await tryAutoLogin(page,credentials,Boolean(account))){
          submitted=true;
          log('已提交一次登录，等待认证完成。');
        }else if(!prompted&&!submitted){
          if(config.headless)throw new Error('登录会话已失效或需要人工验证，请运行 node src/open-study.mjs 完成认证。');
          prompted=true;log('请在复旦认证窗口完成登录/验证，成功后程序自动继续（最长3分钟）。');
        }
      }
    }catch(error){if(error.name==='TimeoutError'||!/Execution context was destroyed|Cannot find context/i.test(error.message))throw error;}
    await page.waitForTimeout(250);
  }
  page.off('response',onResponse);
  throw new Error('认证或预约页加载超时，请查看浏览器提示后重新运行首次登录。');
}
