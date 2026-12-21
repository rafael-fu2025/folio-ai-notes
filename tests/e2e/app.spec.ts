import { test, expect } from '@playwright/test';

/**
 * Browser smoke tests.
 *
 * Local-mode suite (default):
 *   FOLIO_E2E_NO_SERVER=1 FOLIO_TEST_BASE_URL=http://127.0.0.1:3101 \
 *   FOLIO_E2E_LOCAL_MODE=true npx playwright test tests/e2e/app.spec.ts
 *
 * Secure-mode suite:
 *   FOLIO_E2E_NO_SERVER=1 FOLIO_TEST_BASE_URL=http://127.0.0.1:3102 \
 *   FOLIO_E2E_LOCAL_MODE=false npx playwright test tests/e2e/app.spec.ts
 */
const LOCAL_MODE = process.env.FOLIO_E2E_LOCAL_MODE !== 'false';

test.describe('workspace (local mode)', () => {
  test.skip(!LOCAL_MODE, 'requires FOLIO_LOCAL_MODE=true on loopback');

  test('loads workspace, creates and persists a note', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Folio', { exact: false }).first()).toBeVisible({ timeout: 20000 });

    // Create a note and wait until the newly created (empty-titled) note is active
    await page.getByRole('button', { name: /new note/i }).first().click();
    const title = page.getByLabel('Note title');
    await expect(title).toBeVisible({ timeout: 10000 });
    await expect(title).toHaveValue('', { timeout: 10000 });
    const unique = `E2E note ${Date.now()}`;
    await title.fill(unique);

    const editor = page.locator('textarea').first();
    await editor.fill('# E2E heading\n\n- [ ] test task @alice due:2026-12-31\n\nSome **bold** content.');

    // Wait for debounced save
    await page.waitForTimeout(1200);
    await page.reload();
    await expect(page.getByLabel('Note title')).toHaveValue(unique, { timeout: 15000 });

    // Read mode renders markdown
    await page.getByRole('button', { name: 'read', exact: true }).click();
    await expect(page.locator('.markdown-body h1')).toContainText('E2E heading');
    await expect(page.locator('.markdown-body strong')).toContainText('bold');
  });

  test('command palette opens with keyboard shortcut', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Folio', { exact: false }).first()).toBeVisible({ timeout: 20000 });
    await page.keyboard.press('Control+K');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
    await page.keyboard.press('Escape');
  });
});

test.describe('auth flow (secure mode)', () => {
  test.skip(LOCAL_MODE, 'requires FOLIO_LOCAL_MODE=false');

  test('unauthenticated users see sign-in screen', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('tab', { name: 'Sign In' })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('tab', { name: 'Create Account' })).toBeVisible();
  });

  test('register, create a note, sign out, sign back in', async ({ page }) => {
    await page.goto('/');
    const unique = `e2e-${Date.now()}@test.local`;

    // Register a new account
    await page.getByRole('tab', { name: 'Create Account' }).click();
    await page.getByLabel('Name').fill('E2E User');
    await page.getByLabel('Email').fill(unique);
    await page.getByLabel('Password').fill('secret123');
    await page.getByRole('button', { name: /create account/i }).click();

    // Workspace loads after registration
    await expect(page.getByRole('button', { name: /new note/i }).first()).toBeVisible({ timeout: 20000 });

    // Create a note
    await page.getByRole('button', { name: /new note/i }).first().click();
    const title = page.getByLabel('Note title');
    await expect(title).toHaveValue('', { timeout: 10000 });
    const noteTitle = `Secure note ${Date.now()}`;
    await title.fill(noteTitle);
    await page.locator('textarea').first().fill('Private content for secure mode test.');
    await page.waitForTimeout(1200);

    // Sign out via account modal
    await page.getByRole('button', { name: 'Workspace account' }).click();
    await page.getByRole('button', { name: /sign out/i }).click();
    await expect(page.getByRole('tab', { name: 'Sign In' })).toBeVisible({ timeout: 15000 });

    // Sign back in
    await page.getByLabel('Email').fill(unique);
    await page.getByLabel('Password').fill('secret123');
    await page.getByRole('button', { name: /^sign in$/i }).click();
    await expect(page.getByRole('button', { name: /new note/i }).first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(noteTitle).first()).toBeVisible({ timeout: 15000 });
  });
});
