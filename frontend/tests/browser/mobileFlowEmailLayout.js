async (page) => {
  if (new URL(page.url()).origin !== 'http://127.0.0.1:5174') throw Error('SYNTHETIC_LOCAL_QA_ONLY');
  let mailRequests = 0;
  // Only a synthetic signed-out session response is substituted. No real code
  // is requested or verified and no provider credentials are present in QA.
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: { mode: 'invite', authenticated: false, user: null, profile_id: null, csrf_token: null, admin_enabled: false, login_method: 'email_code' } }));
  await page.route('**/api/v1/auth/email/request', route => { mailRequests++; return route.abort(); });
  await page.reload();
  await page.getByRole('heading', { name: '邮箱验证码登录', exact: true }).waitFor();
  for (const width of [360, 390, 1280]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 });
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw Error(`EMAIL_LAYOUT_OVERFLOW_${width}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'output/playwright/mobile-flow-email-login-20261018.png', scale: 'css' });
  await page.getByRole('button', { name: '首次体验？使用邀请码加入', exact: true }).click();
  await page.getByRole('heading', { name: '邮箱验证 · 首次加入', exact: true }).waitFor();
  const invitation = page.locator('#auth-invite');
  if (await invitation.getAttribute('autocapitalize') !== 'none' || await invitation.getAttribute('autocorrect') !== 'off') throw Error('INVITE_MOBILE_KEYBOARD_CONFIG_INVALID');
  await page.screenshot({ path: 'output/playwright/mobile-flow-email-join-20261018.png', scale: 'css' });
  await page.getByRole('button', { name: '已有账号？返回登录', exact: true }).click();
  await page.unroute('**/api/v1/auth/email/request');
  await page.route('**/api/v1/auth/email/request', route => { mailRequests++; return route.fulfill({ json: { ok: true, challenge_id: 'synthetic-only-challenge', expires_in_seconds: 600, resend_after_seconds: 60 } }); });
  await page.locator('#auth-email').fill('synthetic@example.invalid');
  await page.getByRole('button', { name: '获取邮箱验证码', exact: true }).click();
  await page.locator('#auth-code').waitFor();
  if (await page.evaluate(() => document.activeElement?.id) !== 'auth-code') throw Error('CODE_FOCUS_FAILED');
  await page.getByRole('button', { name: '修改邮箱', exact: true }).click();
  if (await page.evaluate(() => document.activeElement?.id) !== 'auth-email') throw Error('EMAIL_FOCUS_FAILED');
  if (!await page.getByRole('button', { name: /秒后可获取验证码/ }).isDisabled()) throw Error('COOLDOWN_BYPASSED');
  if (mailRequests !== 1) throw Error('EXTRA_SYNTHETIC_MAIL_REQUEST');
  console.log(JSON.stringify({ result: 'EMAIL_LOGIN_LAYOUT_PASS', widths: [360, 390, 1280], mailRequests }));
}
