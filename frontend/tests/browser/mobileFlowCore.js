async (page) => {
  if (new URL(page.url()).origin !== 'http://127.0.0.1:5174') throw Error('SYNTHETIC_LOCAL_QA_ONLY');
  await page.getByRole('button', { name: '选择任意词组', exact: true }).click();
  await page.getByRole('button', { name: '第 3 段第 105 字，选择起始字“于”', exact: true }).click();
  await page.getByRole('button', { name: '第 3 段第 106 字，选择结束字“物”', exact: true }).click();
  await page.getByRole('button', { name: '回到证据与理由 ↑', exact: true }).click();
  await page.getByRole('button', { name: '将当前原文选段记为证据', exact: true }).click();
  await page.getByRole('textbox', { name: '我的推断理由', exact: true }).fill('借助');
  if (!await page.getByRole('button', { name: '保存证据与理由', exact: true }).isDisabled()) throw Error('SHORT_REASON_NOT_BLOCKED');
  await page.getByText('理由至少写 5 个字，还差 3 个字。', { exact: true }).waitFor();
  await page.screenshot({ path: 'output/playwright/mobile-flow-short-reason-20261018.png', scale: 'css' });
  await page.getByRole('textbox', { name: '我的推断理由', exact: true }).fill('于物引出所借助的外物，结合车马舟楫的例子，说明君子善于借助外物。');
  await page.getByRole('button', { name: '保存证据与理由', exact: true }).click();
  await page.getByText('证据链已保存，可刷新恢复。', { exact: true }).waitFor();
  await page.reload();
  await page.getByText('证据链已保存，可刷新恢复。', { exact: true }).waitFor();
  if (!await page.getByRole('radio', { name: '借助', exact: true }).isChecked()) throw Error('ANSWER_RESTORE_FAILED');
  if (!(await page.getByRole('textbox', { name: '我的推断理由', exact: true }).inputValue()).includes('于物引出')) throw Error('REASON_RESTORE_FAILED');
  await page.getByRole('button', { name: '提交判断', exact: true }).click();
  await page.getByRole('button', { name: '进入陌生文挑战 →', exact: true }).waitFor();
  await page.getByRole('button', { name: '进入陌生文挑战 →', exact: true }).click();
  await page.getByText('换一段原文，再试一次', { exact: true }).waitFor();
  console.log('CORE_RANGE_SHORT_REASON_SAVE_REFRESH_AND_TRANSFER_PASS');
}
