import {loadConfig} from './config.mjs';
import {launchBrowser,openReservation,saveSession} from './browser.mjs';
import {installSubmissionGuard} from './flow.mjs';
const config={...loadConfig(),headless:false};
let browser;
try{
  browser=await launchBrowser(config);
  await installSubmissionGuard(browser.context);
  console.log('预约浏览器直连。请完成复旦登录，成功后自动保存，无需回终端按回车。');
  await openReservation(browser.page,config,console.log,{manual:true});
  await saveSession(browser.page);
  console.log('预约页面已打开，会话已保存。请运行 npm start，输入 6 核对当前预约。');
}catch{console.error('登录未完成，请检查浏览器中的认证提示和网络连接。');process.exitCode=1;}
finally{if(browser)await browser.close();}
