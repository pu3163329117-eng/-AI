async (page) => {
  if (new URL(page.url()).origin !== 'http://127.0.0.1:5174') throw Error('SYNTHETIC_LOCAL_QA_ONLY');
  await page.getByRole('heading', { name: '关于我们', exact: true }).waitFor();
  const help = page.locator('.beta-support > details');
  if (await help.evaluate(element => element.open)) await help.locator(':scope > summary').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'output/playwright/about-navigation-mobile-final-20261018.png', fullPage: true, scale: 'css' });
  const era = page.locator('.about-context-layers strong').last();
  if (await era.evaluate(element => getComputedStyle(element).whiteSpace) !== 'nowrap') throw Error('ERA_LABEL_CAN_WRAP');
  await page.locator('.about-context-layers').screenshot({ path: 'output/playwright/about-navigation-context-final-20261018.png', scale: 'css' });
  await page.evaluate(() => window.scrollTo(0, 0));
}
