// Run only against the disposable password-mode invite QA launcher.
async (page) => {
  if (new URL(page.url()).origin !== 'http://127.0.0.1:5174') throw Error('SYNTHETIC_LOCAL_QA_ONLY');
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('heading',{name:'登录学习账号',exact:true}).waitFor();
  await page.locator('#auth-username').fill('qa_tour_one');
  let writes = 0;
  const listener = request => { if (request.url().includes('/api/') && request.method() !== 'GET') writes++; };
  page.on('request', listener);
  try {
    await page.context().setOffline(true);
    await page.getByText('浏览器报告网络已断开',{exact:true}).waitFor();
    for (const width of [320,390,820,1280]) {
      await page.setViewportSize({width,height:844});
      if (await page.evaluate(()=>document.documentElement.scrollWidth > innerWidth+1)) throw Error(`OFFLINE_OVERFLOW_${width}`);
    }
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:'output/playwright/resilience-login-offline-20261018.png',scale:'css'});
    await page.context().setOffline(false);
    await page.getByText('浏览器报告网络已恢复',{exact:true}).waitFor();
    if (await page.locator('#auth-username').inputValue() !== 'qa_tour_one') throw Error('LOGIN_DRAFT_LOST');
    if (writes !== 0) throw Error('NETWORK_EVENT_REPLAYED_WRITE');
    await page.getByRole('button',{name:'收起网络提示',exact:true}).click();
  } finally { await page.context().setOffline(false); page.off('request',listener); }
  await page.getByRole('textbox',{name:'密码',exact:true}).fill('WenyanSynthetic-One-2026!');
  await page.getByRole('button',{name:'登录并继续',exact:true}).click();
  await page.getByRole('heading',{level:1}).waitFor();
  return {result:'LOGIN_CONNECTIVITY_PASS',widths:[320,390,820,1280],networkTriggeredApiWrites:writes,draftPreserved:true};
}
