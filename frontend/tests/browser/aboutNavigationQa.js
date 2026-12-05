async (page) => {
  if (new URL(page.url()).origin !== 'http://127.0.0.1:5174') throw Error('SYNTHETIC_LOCAL_QA_ONLY');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // Start in the first disposable account after its password-only local login.
  if (await page.getByRole('main', { name: '产品功能介绍', exact: true }).count()) await page.keyboard.press('Escape');
  if (await page.getByRole('main', { name: '首次使用产品导览', exact: true }).count()) {
    for (let step = 1; step <= 3; step++) {
      await page.getByRole('button', { name: '下一步', exact: true }).click();
      await page.getByLabel(`第 ${step + 1} 页，共 4 页`).waitFor();
    }
    await page.getByRole('button', { name: '开始使用', exact: true }).click();
  }
  const nav = page.getByRole('navigation', { name: '主导航', exact: true });
  await nav.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  const more = nav.getByRole('button', { name: /更多导航/ });
  await more.click();
  await nav.getByRole('link', { name: '关于我们', exact: true }).click();
  await page.getByRole('heading', { name: '关于我们', exact: true }).waitFor();
  await page.reload();
  await page.getByRole('heading', { name: '关于我们', exact: true }).waitFor();
  if (!page.url().endsWith('#/about')) throw Error('NO_PROFILE_ABOUT_BOOKMARK_LOST');
  await page.getByRole('button', { name: '进入今日训练', exact: true }).click();
  if (await page.getByRole('textbox', { name: '怎么称呼你？' }).count()) {
    await page.getByRole('textbox', { name: '怎么称呼你？' }).fill('合成导航测试');
    await page.getByRole('button', { name: /保存资料，查看推荐文章/ }).click();
  }
  await page.getByRole('button', { name: /开始今日关卡/ }).waitFor();
  const checks = [];
  for (const width of [320, 360, 390, 704, 705, 820, 1280]) {
    await page.setViewportSize({ width, height: width >= 704 ? 1000 : 844 });
    await more.click();
    const metrics = await nav.evaluate(element => {
      const panel = element.querySelector('.header-more-panel');
      const bounds = panel.getBoundingClientRect();
      return { width: innerWidth, scroll: document.documentElement.scrollWidth,
        left: bounds.left, right: bounds.right,
        controls: Array.from(element.querySelectorAll('a:not([aria-disabled="true"]),button')).map(item => ({
          text: item.textContent.trim(), width: item.getBoundingClientRect().width, height: item.getBoundingClientRect().height,
        })) };
    });
    if (metrics.scroll > width + 1 || metrics.left < 0 || metrics.right > width + 1) throw Error(`NAV_OVERFLOW_${JSON.stringify(metrics)}`);
    if (metrics.controls.some(control => control.width < 44 || control.height < 44)) throw Error(`NAV_TOUCH_${JSON.stringify(metrics)}`);
    if (await nav.getByRole('link', { name: '内容管理', exact: true }).count()) throw Error('LEARNER_ADMIN_LINK');
    await page.keyboard.press('Escape');
    if (await more.getAttribute('aria-expanded') !== 'false' || !await more.evaluate(element => element === document.activeElement)) throw Error('ESCAPE_FOCUS');
    for (const [name, route, secondary] of [
      ['今日训练', 'home', false], ['专项练习', 'practice', false], ['复习', 'review', false],
      ['能力地图', 'skills', true], ['能力试测', 'assessment', true], ['学习报告', 'report', true],
      ['我的', 'profile', true], ['关于我们', 'about', true],
    ]) {
      if (secondary) await more.click();
      await nav.getByRole('link', { name, exact: true }).click();
      await page.waitForURL(`**/#/${route}`);
      await page.locator('.page-view main h1').first().waitFor();
      const size = await page.evaluate(() => document.documentElement.scrollWidth);
      if (size > width + 1) throw Error(`PAGE_OVERFLOW_${name}_${width}_${size}`);
      checks.push({ width, page: name, overflow: false });
    }
    if (width === 390) {
      await page.screenshot({ path: 'output/playwright/about-navigation-mobile-20261018.png', fullPage: true, scale: 'css' });
      await more.click();
      await page.screenshot({ path: 'output/playwright/about-navigation-menu-20261018.png', scale: 'css' });
      await page.keyboard.press('Escape');
    }
    if (width === 1280) await page.screenshot({ path: 'output/playwright/about-navigation-desktop-20261018.png', fullPage: true, scale: 'css' });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await nav.getByRole('link', { name: '今日训练', exact: true }).click();
  await page.getByRole('button', { name: /开始今日关卡/ }).click();
  await page.getByRole('radiogroup', { name: '选择词义', exact: true }).waitFor();
  await page.getByRole('radio').first().check();
  const trainingUrl = page.url();
  await more.click();
  await nav.getByRole('link', { name: '关于我们', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: '放弃未保存的修改？', exact: true });
  await confirmation.waitFor();
  await confirmation.getByRole('button', { name: '取消，保留当前状态', exact: true }).click();
  if (page.url() !== trainingUrl || !await page.getByRole('radio').first().isChecked()) throw Error('CANCEL_LOST_DRAFT');
  await more.click();
  await nav.getByRole('link', { name: '关于我们', exact: true }).click();
  await confirmation.getByRole('button', { name: '确认离开', exact: true }).click();
  await page.getByRole('heading', { name: '关于我们', exact: true }).waitFor();
  if (await more.getAttribute('aria-expanded') !== 'false') throw Error('MENU_LEFT_OPEN');
  await page.getByRole('button', { name: '重新了解产品功能', exact: true }).click();
  await page.getByRole('main', { name: '产品功能介绍', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: '关于我们', exact: true }).waitFor();
  await page.locator('.beta-support > details > summary').click();
  await page.getByRole('textbox', { name: '发生了什么？', exact: true }).fill('合成测试：关于我们页面介绍清楚，希望持续完善手机阅读体验。');
  await page.getByRole('checkbox', { name: /我确认内容不含验证码/ }).check();
  await page.getByRole('button', { name: '提交给负责人', exact: true }).click();
  await page.getByRole('heading', { name: '这份提交已记录。', exact: true }).waitFor();
  await page.getByRole('button', { name: '查看详情与回复', exact: true }).click();
  await page.getByRole('heading', { name: '这份提交的进展', exact: true }).waitFor();
  await page.locator('.feedback-detail').getByText(/页面 #\/about · 版本/).waitFor();
  console.log(JSON.stringify({ result: 'ABOUT_NAVIGATION_PASS', checks: checks.length, results: checks,
    dirtyCancelPreserved: true, dirtyConfirmNavigated: true, tourReplay: true, aboutFeedbackRoundtrip: true }));
}
