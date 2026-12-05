async (page) => {
  if (new URL(page.url()).origin !== 'http://127.0.0.1:5174') throw Error('SYNTHETIC_LOCAL_QA_ONLY');
  // This entire email transport is synthetic; it never reaches a provider or
  // creates an authenticated account in the disposable password-mode backend.
  const signedOut = {mode:'invite',authenticated:false,user:null,profile_id:null,csrf_token:null,admin_enabled:false,login_method:'email_code'};
  const signedIn = {...signedOut,authenticated:true,user:{id:'synthetic-email-user',username:'synthetic-email',email:'synthetic@example.com',role:'learner'},csrf_token:'synthetic-only-token'};
  let session = signedOut, reads = 0, sends = 0, verifies = 0;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/auth/session') { reads++; return route.fulfill({json:session}); }
    if (path === '/api/v1/auth/email/request') { sends++; return route.fulfill({json:{ok:true,challenge_id:'synthetic-challenge',expires_in_seconds:600,resend_after_seconds:60}}); }
    if (path === '/api/v1/auth/email/verify') { verifies++; session = signedIn; return route.abort('failed'); }
    if (path === '/api/v1/experience/tour') return route.fulfill({json:{version:'2026-10-v1',step:0,completed:false,completed_at:null}});
    return route.abort('blockedbyclient');
  });
  await page.setViewportSize({width:390,height:844});
  await page.reload();
  await page.getByRole('heading',{name:'邮箱验证码登录',exact:true}).waitFor();
  await page.locator('#auth-email').fill('synthetic@example.com');
  await page.getByRole('button',{name:'获取邮箱验证码',exact:true}).click();
  await page.locator('#auth-code').fill('123456');
  const readsBeforeFocus = reads;
  await page.context().setOffline(true);
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.getByText('浏览器报告网络已断开',{exact:true}).waitFor();
  if (reads !== readsBeforeFocus) throw Error('SIGNED_OUT_FOCUS_REPLACED_FORM');
  if (await page.locator('#auth-email').inputValue() !== 'synthetic@example.com' || await page.locator('#auth-code').inputValue() !== '123456') throw Error('DRAFT_LOST');
  await page.screenshot({path:'output/playwright/resilience-email-draft-offline-20261018.png',scale:'css'});
  await page.context().setOffline(false);
  await page.getByText('浏览器报告网络已恢复',{exact:true}).waitFor();
  await page.getByRole('button',{name:'验证并继续',exact:true}).click({timeout:15000});
  await page.getByRole('main',{name:'首次使用产品导览',exact:true}).waitFor();
  if (sends !== 1 || verifies !== 1 || reads - readsBeforeFocus !== 1) throw Error('AUTH_NOT_SINGLE_READ_RECONCILIATION');
  return {result:'SYNTHETIC_EMAIL_RECOVERY_PASS',codeSends:1,verificationWrites:1,ambiguousVerifySessionReads:1,draftSurvivesOfflineFocus:true,realEmailsSent:0};
}
