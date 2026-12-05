async (page) => {
  if (new URL(page.url()).origin !== 'http://127.0.0.1:5174') throw Error('SYNTHETIC_LOCAL_QA_ONLY');
  await page.locator('.beta-support > details > summary').click();
  const message = page.getByRole('textbox',{name:'发生了什么？',exact:true});
  await message.fill('合成网络测试：模拟反馈实际保存成功但响应丢失，确认原编号显式核对不产生重复记录。');
  await page.getByRole('checkbox',{name:/我确认内容不含验证码/}).check();
  const requests = [];
  const pattern = '**/api/v1/support/feedback';
  await page.route(pattern, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    requests.push(route.request().postDataJSON());
    const response = await route.fetch();
    if (response.status() !== 201) throw Error('SYNTHETIC_FEEDBACK_BACKEND_FAILED');
    if (requests.length === 1) return route.abort('failed');
    await route.fulfill({response});
  });
  try {
    await page.getByRole('button',{name:'提交给负责人',exact:true}).click();
    await page.getByRole('button',{name:'核对上次提交',exact:true}).waitFor();
    if (requests.length !== 1) throw Error('AUTOMATIC_WRITE_REPLAY');
    if (!await page.getByRole('button',{name:'提交给负责人',exact:true}).isDisabled()) throw Error('UNKNOWN_WRITE_NOT_LOCKED');
    await page.context().setOffline(true);
    await page.getByText('浏览器报告网络已断开',{exact:true}).waitFor();
    await page.context().setOffline(false);
    await page.getByText('浏览器报告网络已恢复',{exact:true}).waitFor();
    if (requests.length !== 1) throw Error('ONLINE_REPLAYED_WRITE');
    await page.getByRole('button',{name:'核对上次提交',exact:true}).click();
    await page.getByRole('heading',{name:'这份提交已记录。',exact:true}).waitFor();
    if (requests.length !== 2 || JSON.stringify(requests[0]) !== JSON.stringify(requests[1])) throw Error('RECOVERY_REPLACED_ID_OR_CONTENT');
    await page.screenshot({path:'output/playwright/resilience-feedback-receipt-20261018.png',scale:'css'});
  } finally { await page.context().setOffline(false); await page.unroute(pattern); }
  let reads = 0;
  const detailPattern = '**/api/v1/support/feedback/*';
  await page.route(detailPattern, async route => {
    reads++;
    if (reads === 1) return route.fulfill({status:503,json:{error:{code:'SERVER_UNAVAILABLE'}}});
    await route.continue();
  });
  try {
    await page.getByRole('button',{name:'查看详情与回复',exact:true}).click();
    await page.locator('.feedback-detail [role="alert"]').waitFor();
    if (reads !== 1) throw Error('DETAIL_RETRIED_WITHOUT_USER');
    await page.getByRole('button',{name:'刷新详情与回复',exact:true}).click();
    await page.getByRole('heading',{name:'你提交的内容',exact:true}).waitFor();
    if (reads !== 2) throw Error('DETAIL_RETRY_COUNT');
    await page.screenshot({path:'output/playwright/resilience-feedback-detail-20261018.png',scale:'css'});
    await page.getByRole('button',{name:'返回提交列表',exact:true}).click();
    await page.getByRole('button',{name:'查看我的最近提交',exact:true}).click();
    await page.locator('.feedback-history li').waitFor();
    if (await page.locator('.feedback-history li').count() !== 1) throw Error('DUPLICATE_FEEDBACK_RECORD');
  } finally { await page.unroute(detailPattern); }
  return {result:'FEEDBACK_LOST_RESPONSE_AND_READ_FAILURE_PASS',postRequests:requests.length,sameIdAndPayload:true,storedFeedbackCount:1,detailFailureThenExplicitRead:true};
}
