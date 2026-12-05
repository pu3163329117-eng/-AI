async (page) => {
  if (new URL(page.url()).origin !== 'http://127.0.0.1:5174') throw Error('SYNTHETIC_LOCAL_QA_ONLY');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const results = [];
  for (const width of [360, 390, 820, 1280]) {
    await page.setViewportSize({ width, height: width >= 820 ? 1000 : 844 });
    for (const name of ['今日训练', '能力地图', '专项练习', '复习', '我的', '学习报告', '能力试测']) {
      await page.getByRole('navigation', { name: '主导航', exact: true }).getByRole('link', { name, exact: true }).click();
      await page.locator('.page-view main h1').first().waitFor();
      const result = await page.evaluate(() => ({
        title: document.title, width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
        heading: document.querySelector('.page-view main h1')?.textContent,
      }));
      if (result.scrollWidth > width + 1) throw Error(`PAGE_OVERFLOW_${name}_${width}_${result.scrollWidth}`);
      if (!result.heading?.trim()) throw Error(`MISSING_HEADING_${name}_${width}`);
      results.push({ page: name, ...result });
      if (width === 390 && ['复习', '学习报告'].includes(name)) await page.screenshot({ path: `output/playwright/mobile-flow-${name === '复习' ? 'review' : 'report'}-20261018.png`, scale: 'css' });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('navigation', { name: '主导航', exact: true }).getByRole('link', { name: '今日训练', exact: true }).click();
  console.log(JSON.stringify({ result: 'LAYOUT_PASS', checks: results.length, results }));
}
