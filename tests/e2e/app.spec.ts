import { test, expect, type Page } from '@playwright/test';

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

async function waitForWorkspace(page: Page) {
  await page.goto('/');
  await expect(page.getByText('Folio', { exact: false }).first()).toBeVisible({ timeout: 20000 });
  await page.waitForLoadState('networkidle').catch(() => {});
}

async function openNoteFromList(page: Page, title: string) {
  const row = page.locator('section[aria-label="Note list"]').getByRole('button', { name: title }).first();
  await expect(row).toBeVisible({ timeout: 15000 });
  await row.click();
  await expect(page.getByLabel('Note title')).toHaveValue(title, { timeout: 10000 });
}

async function fetchNote(page: Page, id: string): Promise<{ content: string; title: string }> {
  const res = await page.request.get(`/api/notes/${id}`);
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as { content: string; title: string };
}

test.describe('workspace (local mode)', () => {
  test.skip(!LOCAL_MODE, 'requires FOLIO_LOCAL_MODE=true on loopback');

  test('loads workspace, creates and persists a formatted note', async ({ page }) => {
    await waitForWorkspace(page);

    // Create a note and wait until the newly created (empty-titled) note is active
    await page.getByRole('button', { name: /new note/i }).first().click();
    const title = page.getByLabel('Note title');
    await expect(title).toBeVisible({ timeout: 10000 });
    await expect(title).toHaveValue('', { timeout: 10000 });
    const unique = `E2E note ${Date.now()}`;
    await title.fill(unique);

    // The write / split / read mode selector is gone — one formatted editor.
    await expect(page.getByRole('button', { name: 'write', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'split', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'read', exact: true })).toHaveCount(0);

    const editor = page.locator('.note-editor');
    await expect(editor).toBeVisible({ timeout: 10000 });
    await editor.click();

    // Format with the toolbar instead of typing Markdown syntax.
    await page.getByRole('button', { name: 'Heading 2', exact: true }).click();
    await page.keyboard.type('E2E heading');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Task checklist', exact: true }).click();
    await page.keyboard.type('test task @alice due:2026-12-31');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Bold', exact: true }).click();
    await page.keyboard.type('bold');
    await page.keyboard.press('Control+b');
    await page.keyboard.type(' content.');

    // Formatting is visible while editing (no raw Markdown markers).
    await expect(editor.locator('h2')).toContainText('E2E heading');
    await expect(editor.locator('strong').first()).toContainText('bold');
    await expect(editor.locator('ul[data-type="taskList"] input[type="checkbox"]')).toHaveCount(1);
    const liveText = await editor.innerText();
    expect(liveText).not.toContain('**');
    expect(liveText).not.toContain('## ');
    expect(liveText).not.toContain('- [ ]');

    // Wait for the debounced saves to land on the server (the dev server may
    // compile the PATCH route on first use, which can take a few seconds).
    await expect
      .poll(
        async () => {
          const res = await page.request.get(`/api/notes?q=${encodeURIComponent(unique)}`);
          if (!res.ok()) return null;
          const data = (await res.json()) as {
            notes?: Array<{ id: string; title: string; content?: string }>;
          };
          const note = data.notes?.find((n) => n.title === unique);
          if (!note) return null;
          return {
            id: note.id,
            saved: Boolean(
              note.content?.includes('## E2E heading') &&
                note.content?.includes('- [ ] test task @alice due:2026-12-31') &&
                note.content?.includes('**bold**')
            ),
          };
        },
        { timeout: 20000, intervals: [300, 500, 1000] }
      )
      .toMatchObject({ saved: true });
    await page.reload();
    await openNoteFromList(page, unique);

    const reloaded = page.locator('.note-editor');
    await expect(reloaded.locator('h2')).toContainText('E2E heading');
    await expect(reloaded.locator('strong').first()).toContainText('bold');
    await expect(reloaded.locator('ul[data-type="taskList"]')).toContainText('test task @alice');
    await expect(reloaded.locator('ul[data-type="taskList"] input[type="checkbox"]')).toHaveCount(1);

    // The stored note is still Markdown with the expected structures.
    const listRes = await page.request.get(`/api/notes?q=${encodeURIComponent(unique)}`);
    expect(listRes.ok()).toBeTruthy();
    const list = (await listRes.json()) as { notes: Array<{ id: string; title: string }> };
    const found = list.notes.find((n) => n.title === unique);
    expect(found).toBeTruthy();
    const stored = await fetchNote(page, found!.id);
    expect(stored.content).toContain('## E2E heading');
    expect(stored.content).toContain('- [ ] test task @alice due:2026-12-31');
    expect(stored.content).toContain('**bold**');
  });

  test('edits stored Markdown as formatted text and preserves every structure', async ({ page }) => {
    await waitForWorkspace(page);
    const stamp = Date.now();
    const title = `Seeded rich ${stamp}`;
    const wikiTarget = `Wiki Target ${stamp}`;
    const seed = [
      '# Seeded Heading',
      '',
      '## Section',
      '',
      'Some **bold** and *italic* text with a [link](https://example.com).',
      '',
      '- [ ] Task @Owner due:2026-12-31',
      '- [x] Done item',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| A | 1 |',
      '',
      '> quoted line',
      '',
      '---',
      '',
      '![diagram](https://example.com/a.png)',
      '',
      `See [[${wikiTarget}]].`,
    ].join('\n');

    const targetRes = await page.request.post('/api/notes', {
      data: { title: wikiTarget, content: 'Target note body.', folder: 'Unfiled' },
    });
    expect(targetRes.ok()).toBeTruthy();

    const seedRes = await page.request.post('/api/notes', {
      data: { title, content: seed, folder: 'Unfiled' },
    });
    expect(seedRes.ok()).toBeTruthy();
    const created = (await seedRes.json()) as { id: string };

    await page.reload();
    await openNoteFromList(page, title);
    const editor = page.locator('.note-editor');
    await expect(editor).toBeVisible({ timeout: 10000 });

    // Formatted rendering
    await expect(editor.locator('h1')).toContainText('Seeded Heading');
    await expect(editor.locator('h2')).toContainText('Section');
    await expect(editor.locator('strong').first()).toContainText('bold');
    await expect(editor.locator('em').first()).toContainText('italic');
    await expect(editor.locator('a[href="https://example.com"]')).toContainText('link');
    await expect(editor.locator('ul[data-type="taskList"] input[type="checkbox"]')).toHaveCount(2);
    await expect(editor.locator('ul[data-type="taskList"] input[type="checkbox"]').nth(1)).toBeChecked();
    await expect(editor.locator('table')).toBeVisible();
    await expect(editor.locator('blockquote')).toContainText('quoted line');
    await expect(editor.locator('hr')).toHaveCount(1);
    await expect(editor.locator('img[alt="diagram"]')).toBeVisible();
    await expect(editor.locator(`[data-wikilink="${wikiTarget}"]`)).toBeVisible();

    // No raw Markdown syntax is visible while editing.
    const text = await editor.innerText();
    expect(text).not.toContain('**');
    expect(text).not.toContain('## ');
    expect(text).not.toContain('- [ ]');
    expect(text).not.toContain('- [x]');
    expect(text).not.toContain('| ---');
    expect(text).not.toContain('[[');

    // Opening a note without editing never rewrites it.
    await page.waitForTimeout(1500);
    const untouched = await fetchNote(page, created.id);
    expect(untouched.content).toBe(seed);

    // Edit the note and wait for the debounced save.
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' Edited.');
    await page.waitForTimeout(1200);

    const saved = await fetchNote(page, created.id);
    expect(saved.content).toContain('Edited.');
    expect(saved.content).toContain('# Seeded Heading');
    expect(saved.content).toContain('## Section');
    expect(saved.content).toContain('**bold**');
    expect(saved.content).toContain('*italic*');
    expect(saved.content).toContain('[link](https://example.com)');
    expect(saved.content).toContain('- [ ] Task @Owner due:2026-12-31');
    expect(saved.content).toContain('- [x] Done item');
    expect(saved.content).toContain('| Name');
    expect(saved.content).toMatch(/^\|\s*-{3,}\s*\|\s*-{3,}\s*\|$/m);
    expect(saved.content).toContain('> quoted line');
    expect(saved.content).toMatch(/^---$/m);
    expect(saved.content).toContain('![diagram](https://example.com/a.png)');
    expect(saved.content).toContain(`[[${wikiTarget}]]`);
  });

  test('slash commands, wiki-link autocomplete, context menu and undo work in the formatted editor', async ({ page }) => {
    await waitForWorkspace(page);
    const stamp = Date.now();
    const title = `Editor tools ${stamp}`;
    const wikiTarget = `Linked Note ${stamp}`;

    const targetRes = await page.request.post('/api/notes', {
      data: { title: wikiTarget, content: 'Linked body.', folder: 'Unfiled' },
    });
    expect(targetRes.ok()).toBeTruthy();
    const seedRes = await page.request.post('/api/notes', {
      data: { title, content: 'alpha beta gamma', folder: 'Unfiled' },
    });
    expect(seedRes.ok()).toBeTruthy();
    const created = (await seedRes.json()) as { id: string };

    await page.reload();
    await openNoteFromList(page, title);
    const editor = page.locator('.note-editor');
    await expect(editor).toBeVisible({ timeout: 10000 });

    // Editor context menu formats the selection
    await editor.click();
    await page.keyboard.press('Control+a');
    await editor.click({ button: 'right', position: { x: 20, y: 12 } });
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: /Copy Selection/i })).toBeVisible();
    await menu.getByRole('menuitem', { name: /^Bold/ }).click();
    await expect(editor.locator('strong').first()).toContainText('alpha beta gamma');

    // Toolbar Undo reverts the formatting through the workspace undo stack
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(editor.locator('strong')).toHaveCount(0);
    await expect(editor).toContainText('alpha beta gamma');

    // Slash menu inserts a block (horizontal rule)
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/');
    const slashMenu = page.getByRole('listbox', { name: 'Insert block' });
    await expect(slashMenu).toBeVisible();
    await slashMenu.getByRole('option', { name: /Divider/ }).click();
    await expect(editor.locator('hr')).toHaveCount(1);

    // Wiki-link autocomplete inserts a wiki-link node
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' See [[');
    const wikiMenu = page.getByRole('listbox', { name: 'Link note' });
    await expect(wikiMenu).toBeVisible();
    await wikiMenu.getByRole('option', { name: new RegExp(wikiTarget) }).click();
    await expect(editor.locator(`[data-wikilink="${wikiTarget}"]`)).toBeVisible();

    await page.waitForTimeout(1200);
    const saved = await fetchNote(page, created.id);
    expect(saved.content).toContain('alpha beta gamma');
    expect(saved.content).toMatch(/^---$/m);
    expect(saved.content).toContain(`[[${wikiTarget}]]`);
  });

  test('command palette opens with keyboard shortcut', async ({ page }) => {
    await waitForWorkspace(page);
    await page.keyboard.press('Control+K');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('shared note page renders formatted Markdown and scrolls', async ({ page }) => {
    await waitForWorkspace(page);
    const title = `Shared note ${Date.now()}`;
    const body = [
      '# Shared Heading',
      '',
      'Some **bold** and *italic* text with a [link](https://example.com).',
      'Second line in the same paragraph.',
      '',
      '- [ ] open task',
      '- [x] done task',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| A | 1 |',
      '',
      '> quoted line',
      '',
      'See [[Meeting Notes]].',
      ...Array.from({ length: 60 }, (_, i) => `\n## Section ${i + 1}\n\nParagraph ${i + 1} with **bold** text.`),
    ].join('\n');
    const seedRes = await page.request.post('/api/notes', {
      data: { title, content: body, folder: 'Unfiled' },
    });
    expect(seedRes.ok()).toBeTruthy();
    const created = (await seedRes.json()) as { id: string };
    const shareRes = await page.request.post(`/api/notes/${created.id}/share`, { data: {} });
    expect(shareRes.ok()).toBeTruthy();
    const share = (await shareRes.json()) as { sharePath: string };

    // Open the share link as an anonymous viewer (fresh context, no session)
    const anon = await page.context().browser()!.newContext({ viewport: { width: 1440, height: 900 } });
    const sharePage = await anon.newPage();
    await sharePage.goto(share.sharePath, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const md = sharePage.locator('.markdown-body');
    await expect(md).toBeVisible({ timeout: 15000 });

    // Formatted output — no raw Markdown syntax
    await expect(md.locator('strong').first()).toContainText('bold');
    await expect(md.locator('em').first()).toContainText('italic');
    await expect(md.locator('a[href="https://example.com"]')).toContainText('link');
    await expect(md.locator('input[type="checkbox"]')).toHaveCount(2);
    await expect(md.locator('table')).toBeVisible();
    await expect(md.locator('blockquote')).toContainText('quoted line');
    await expect(md.locator('.wiki-link')).toContainText('Meeting Notes');
    await expect(md.locator('br').first()).toBeAttached();
    const text = await md.innerText();
    expect(text).not.toContain('**bold**');
    expect(text).not.toContain('## Section');
    expect(text).not.toContain('- [ ]');
    expect(text).not.toContain('| ---');

    // The page scrolls inside the viewport (body is overflow-hidden in the root layout)
    const scroll = await sharePage.evaluate(() => {
      const el = document.querySelector('.overflow-y-auto');
      if (!el) return null;
      el.scrollTop = el.scrollHeight;
      return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight };
    });
    expect(scroll).not.toBeNull();
    expect(scroll!.max).toBeGreaterThan(500);
    expect(scroll!.top).toBe(scroll!.max);
    const lastHeading = await sharePage.evaluate(() => {
      const hs = Array.from(document.querySelectorAll('.markdown-body h2'));
      const last = hs[hs.length - 1];
      if (!last) return null;
      const r = last.getBoundingClientRect();
      return { text: last.textContent, visible: r.top >= 0 && r.bottom <= window.innerHeight };
    });
    expect(lastHeading).toEqual({ text: 'Section 60', visible: true });

    await anon.close();
    await page.request.delete(`/api/notes/${created.id}`);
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
    await page.getByLabel('Password', { exact: true }).fill('secret123');
    await page.getByRole('button', { name: /create account/i }).click();

    // Workspace loads after registration
    await expect(page.getByRole('button', { name: /new note/i }).first()).toBeVisible({ timeout: 20000 });

    // Create a note
    await page.getByRole('button', { name: /new note/i }).first().click();
    const title = page.getByLabel('Note title');
    await expect(title).toHaveValue('', { timeout: 10000 });
    const noteTitle = `Secure note ${Date.now()}`;
    await title.fill(noteTitle);
    const editor = page.locator('.note-editor');
    await expect(editor).toBeVisible({ timeout: 10000 });
    await editor.click();
    await page.keyboard.type('Private content for secure mode test.');
    await expect(editor).toContainText('Private content for secure mode test.');
    // Wait until the debounced saves have landed on the server (the dev server
    // compiles the PATCH route on first use, so this can take a few seconds).
    await expect
      .poll(
        async () => {
          const res = await page.request.get('/api/notes?q=' + encodeURIComponent(noteTitle));
          if (!res.ok()) return null;
          const data = (await res.json()) as { notes?: Array<{ content: string }> };
          return data.notes?.[0]?.content ?? null;
        },
        { timeout: 20000, intervals: [300, 500, 1000] }
      )
      .toContain('Private content for secure mode test.');

    // Sign out via account modal
    await page.getByRole('button', { name: 'Workspace account' }).click();
    await page.getByRole('button', { name: /sign out/i }).click();
    await expect(page.getByRole('tab', { name: 'Sign In' })).toBeVisible({ timeout: 15000 });

    // Sign back in
    await page.getByLabel('Email').fill(unique);
    await page.getByLabel('Password', { exact: true }).fill('secret123');
    await page.getByRole('button', { name: /^sign in$/i }).click();
    await expect(page.getByRole('button', { name: /new note/i }).first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(noteTitle).first()).toBeVisible({ timeout: 15000 });
  });
});
