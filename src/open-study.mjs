// Read-only CLI: authenticate and open the verified study-space page.
import {loadConfig} from './config.mjs';
import {launchBrowser,openReservation,saveSession} from './browser.mjs';
import {installSubmissionGuard,observeStudy,enterStudy} from './flow.mjs';
import {Stop} from './policy.mjs';

const args=process.argv.slice(2);
if(args.some(arg=>!['--headless','--once'].includes(arg))){
  console.error('用法：node src/open-study.mjs [--headless] [--once]');
  process.exit(2);
}
const config=loadConfig();
if(args.includes('--headless'))config.headless=true;
let browser;
try{
  browser=await launchBrowser(config);
  await installSubmissionGuard(browser.context,{submit:false});
  const observer=observeStudy(browser.page);
  console.log('只读模式：准备登录并打开理科馆二层研习空间(203)。');
  await openReservation(browser.page,config,console.log);
  await enterStudy(browser.page,config,observer);
  await saveSession(browser.page);
  console.log('已登录并核对研习空间(203)页面及房间数据；未选座、未提交。');
  if(!args.includes('--once')){
    console.log(config.headless?'按 Ctrl+C 退出。':'页面保持打开；关闭浏览器或按 Ctrl+C 退出。');
    await new Promise(resolve=>{
      const done=()=>resolve();
      browser.context.once('close',done);
      process.once('SIGINT',done);
      process.once('SIGTERM',done);
    });
  }
}catch(error){
  console.error(error instanceof Stop?error.message:
    /^(登录会话|认证或|浏览器已关闭|已有登录|未找到)/.test(error.message)?error.message:
    error.name==='TimeoutError'?'页面等待超时，请检查网络和登录状态。':
    '打开失败，错误类型：'+error.name+'；请检查网络和登录状态。');
  process.exitCode=1;
}finally{
  if(browser)await browser.close().catch(()=>{});
}
