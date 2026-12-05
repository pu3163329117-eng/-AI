async (page) => {
  if (new URL(page.url()).origin !== 'http://127.0.0.1:5174') throw Error('SYNTHETIC_LOCAL_QA_ONLY');
  await page.getByRole('main',{name:'首次使用产品导览',exact:true}).waitFor();
  await page.context().setOffline(true);
  await page.getByText('浏览器报告网络已断开',{exact:true}).waitFor();
  await page.screenshot({path:'output/playwright/resilience-tour-offline-20261018.png',scale:'css'});
  await page.context().setOffline(false);
  await page.getByRole('button',{name:'收起网络提示',exact:true}).click();
  let writes = 0;
  const routePattern = '**/api/v1/experience/tour';
  await page.route(routePattern, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    writes++;
    const result = await route.fetch();
    if (!result.ok()) throw Error('TOUR_SYNTHETIC_BACKEND_FAILED');
    if (writes === 1) return route.abort('failed');
    await route.fulfill({response:result});
  });
  try {
    await page.getByRole('button',{name:'下一步',exact:true}).click();
    await page.getByRole('button',{name:'重新读取进度',exact:true}).waitFor();
    if (!await page.getByRole('button',{name:'下一步',exact:true}).isDisabled()) throw Error('UNCERTAIN_TOUR_NOT_LOCKED');
    if (writes !== 1) throw Error('TOUR_WRITE_REPLAYED');
    await page.getByRole('button',{name:'重新读取进度',exact:true}).click();
    await page.locator('.tour-progress[aria-label="第 2 页，共 4 页"]').waitFor();
    if (writes !== 1) throw Error('TOUR_REREAD_WROTE');
  } finally { await page.unroute(routePattern); await page.context().setOffline(false); }
  await page.getByRole('button',{name:'下一步',exact:true}).click();
  await page.locator('.tour-progress[aria-label="第 3 页，共 4 页"]').waitFor();
  await page.getByRole('button',{name:'下一步',exact:true}).click();
  await page.getByRole('button',{name:'开始使用',exact:true}).click();
  await page.locator('.profile-form').waitFor();
  return {result:'TOUR_LOST_RESPONSE_RECOVERY_PASS',forwardPostCount:1,recoveryOnlyRead:true,completedTour:true};
}
