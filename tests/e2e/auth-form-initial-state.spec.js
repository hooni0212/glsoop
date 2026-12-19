const { test, expect } = require('@playwright/test');

const pages = ['login', 'signup', 'verify-email', 'forgot-password', 'reset-password'];

test('인증 스크립트가 없을 때 입력값이 URL에 붙거나 인증 API로 제출되지 않는다', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const urls = [];
  page.on('request', request => urls.push(request.url()));
  try {
    for (const name of pages) {
      await page.setExtraHTTPHeaders({ Origin: baseURL });
      await page.goto(`${baseURL}/html/${name}.html`);
      await expect(page.locator('[data-auth-submit]')).toBeDisabled();
      await expect(page.locator('form')).toHaveAttribute('method', 'post');
      await expect(page.locator('form')).toHaveAttribute('action', '/api/auth-form-unavailable');
      // Even native/programmatic submission bypassing the disabled button
      // must be a POST to an inert endpoint, never a credential-bearing GET.
      const responsePromise = page.waitForResponse(response => response.url().endsWith('/api/auth-form-unavailable'));
      await page.evaluate(() => {
        const form = document.querySelector('form');
        const field = document.createElement('input');
        field.name = 'pw'; field.value = 'synthetic-sensitive-marker'; form.append(field);
        HTMLFormElement.prototype.submit.call(form);
      });
      const response = await responsePromise;
      expect(response.request().method()).toBe('POST');
      expect(response.status()).toBe(503);
      expect(await response.text()).not.toContain('synthetic-sensitive-marker');
      expect(page.url()).not.toContain('?');
    }
    expect(urls.some(url => url.includes('synthetic-sensitive-marker'))).toBe(false);
  } finally { await context.close(); }
});

test('로그인 스크립트 로딩 실패 시에도 제출은 잠긴 상태다', async ({ page }) => {
  await page.route('**/js/login.js', route => route.abort());
  await page.goto('/html/login.html');
  await page.locator('input[name=email]').fill('local-test@glsoop.test');
  await page.locator('input[name=pw]').fill('SyntheticOnly123!');
  await expect(page.locator('[data-auth-submit]')).toBeDisabled();
  await page.locator('input[name=pw]').press('Enter');
  await expect(page).toHaveURL(/\/html\/login.html$/);
});
