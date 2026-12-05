async (page) => {
  if (new URL(page.url()).origin !== 'http://127.0.0.1:5174') throw Error('SYNTHETIC_LOCAL_QA_ONLY');
  await page.getByRole('button', { name: '返回提交列表', exact: true }).click();
  await page.getByRole('button', { name: '再写一份', exact: true }).click();
  if (await page.evaluate(() => document.activeElement?.textContent) !== '使用反馈') throw Error('NEW_FORM_FOCUS_FAILED');
  await page.locator('.beta-support > details > summary').click();
  await page.getByRole('navigation', { name: '主导航', exact: true }).getByRole('link', { name: '复习', exact: true }).click();
  await page.locator('.review-list button').first().waitFor();
  await page.locator('.review-list button').first().click();
  const title = page.getByRole('heading', { name: /词义判断已完成，\s*再回看推理路径。/ });
  await title.waitFor();
  // Reopening a completed record intentionally starts at the page top. Exercise
  // the same scroll anchor used immediately after completing a live session.
  await title.evaluate(element => { element.scrollIntoView({ block: 'start' }); element.focus({ preventScroll: true }); });
  const visibility = await title.evaluate(element => ({ top: element.getBoundingClientRect().top, header: document.querySelector('.app-header').getBoundingClientRect().bottom }));
  if (visibility.top < visibility.header) throw Error(`SUMMARY_TITLE_OCCLUDED_${JSON.stringify(visibility)}`);
  await page.screenshot({ path: 'output/playwright/mobile-flow-summary-fixed-20261018.png', scale: 'css' });
  console.log(JSON.stringify({ result: 'NEW_FORM_FOCUS_AND_SUMMARY_ANCHOR_PASS', visibility }));
  await page.getByRole('button', { name: '返回今日训练', exact: true }).click();
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await page.getByRole('heading', { name: '登录学习账号', exact: true }).waitFor();
  console.log('SYNTHETIC_LOGOUT_PASS');
}
