async (page) => {
  if (new URL(page.url()).origin !== 'http://127.0.0.1:5174') throw Error('SYNTHETIC_LOCAL_QA_ONLY');
  await page.getByRole('button', { name: '选择任意词组', exact: true }).click();
  await page.getByRole('button', { name: '第 1 段第 73 字，选择起始字“以”', exact: true }).click();
  await page.getByRole('button', { name: '第 1 段第 76 字，选择结束字“余”', exact: true }).click();
  await page.getByRole('button', { name: '回到证据与理由 ↑', exact: true }).click();
  await page.getByRole('button', { name: '将当前原文选段记为证据', exact: true }).click();
  await page.getByRole('textbox', { name: '我的推断理由', exact: true }).fill('人是借出者，书是物品，余是接受者，因此这里指别人把书借给我。');
  await page.getByRole('button', { name: '保存证据与理由', exact: true }).click();
  await page.getByText('证据链已保存，可刷新恢复。', { exact: true }).waitFor();
  await page.getByRole('button', { name: '提交判断', exact: true }).click();
  await page.getByRole('button', { name: '查看本关总结 →', exact: true }).waitFor();
  await page.getByRole('button', { name: '查看本关总结 →', exact: true }).click();
  await page.getByRole('heading', { name: /词义判断已完成，\s*再回看推理路径。/ }).waitFor();
  await page.screenshot({ path: 'output/playwright/mobile-flow-summary-20261018.png', scale: 'css' });
  console.log('TRANSFER_SAVE_JUDGMENT_SUMMARY_PASS');
}
