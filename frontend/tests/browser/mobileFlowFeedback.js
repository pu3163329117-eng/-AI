async (page) => {
  if (new URL(page.url()).origin !== 'http://127.0.0.1:5174') throw Error('SYNTHETIC_LOCAL_QA_ONLY');
  await page.getByRole('textbox', { name: '发生了什么？', exact: true }).fill('一般般。');
  await page.getByRole('checkbox', { name: /我确认内容不含验证码/ }).check();
  await page.getByRole('button', { name: '提交给负责人', exact: true }).click();
  await page.locator('.feedback-submit-area [role="alert"]').waitFor();
  await page.getByRole('textbox', { name: '发生了什么？', exact: true }).fill('合成测试：手机长表单提交后应显示受理编号，并可以查看提交进展。');
  await page.getByRole('textbox', { name: '设备与浏览器 选填', exact: true }).fill('合成手机视口 390px / Chromium');
  await page.getByRole('button', { name: '提交给负责人', exact: true }).click();
  await page.getByRole('heading', { name: '这份提交已记录。', exact: true }).waitFor();
  const visibility = await page.getByRole('heading', { name: '这份提交已记录。', exact: true }).evaluate(element => ({ top: element.getBoundingClientRect().top, focused: element === document.activeElement, header: document.querySelector('.app-header').getBoundingClientRect().bottom }));
  if (!visibility.focused || visibility.top < visibility.header || visibility.top > 844) throw Error(`RECEIPT_NOT_VISIBLE_${JSON.stringify(visibility)}`);
  await page.screenshot({ path: 'output/playwright/mobile-flow-feedback-receipt-20261018.png', scale: 'css' });
  await page.getByRole('button', { name: '查看详情与回复', exact: true }).click();
  await page.getByRole('heading', { name: '这份提交的进展', exact: true }).waitFor();
  const detail = await page.getByRole('heading', { name: '这份提交的进展', exact: true }).evaluate(element => ({ top: element.getBoundingClientRect().top, focused: element === document.activeElement, header: document.querySelector('.app-header').getBoundingClientRect().bottom }));
  if (!detail.focused || detail.top < detail.header || detail.top > 844) throw Error(`DETAIL_NOT_VISIBLE_${JSON.stringify(detail)}`);
  await page.screenshot({ path: 'output/playwright/mobile-flow-feedback-detail-20261018.png', scale: 'css' });
  console.log(JSON.stringify({ result: 'SHORT_VALIDATION_RECEIPT_DETAIL_PASS', visibility, detail }));
}
