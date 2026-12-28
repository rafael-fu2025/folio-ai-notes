import { test, expect, type Page } from '@playwright/test';

/**
 * Browser verification for note-image editing (isolated local-mode server):
 *  - clicking an inserted image selects it and opens the floating image toolbar
 *  - alignment / width / link / alt edits persist to the note Markdown
 *  - right-clicking an image shows image-specific menu items
 *  - drag-resizing the bottom-right handle persists a pixel width
 *  - reloading keeps the edited image presentation
 */
const BASE = process.env.FOLIO_TEST_BASE_URL || 'http://127.0.0.1:3109';

// 320x200 PNG (large enough to click and drag-resize in the browser).
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAACYUlEQVR4nO3TQQ0AIBDAsHOEFQzg3wYe+JAlTSpgn806G4ia7wXAMwNDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCLsLr5IsbvAVsAAAAAElFTkSuQmCC',
  'base64'
);

async function waitForWorkspace(page: Page) {
  await page.goto('/');
  await expect(page.getByText('Folio', { exact: false }).first()).toBeVisible({ timeout: 20000 });
  await page.waitForLoadState('networkidle').catch(() => {});
}

async function fetchStoredContent(page: Page, id: string): Promise<string> {
  const res = await page.request.get(`/api/notes/${id}`);
  expect(res.ok()).toBeTruthy();
  const data = (await res.json()) as { content: string };
  return data.content;
}

test.describe('note image editing (local mode)', () => {
  test('select image, edit size/alignment/link, right-click menu, drag resize, reload', async ({
    page,
  }) => {
    await waitForWorkspace(page);

    // Upload a real image attachment first.
    const upload = await page.request.post('/api/attachments', {
      multipart: {
        file: { name: 'pixel.png', mimeType: 'image/png', buffer: PNG_BYTES },
      },
    });
    expect(upload.status()).toBe(201);
    const attachment = (await upload.json()) as { url: string; markdown: string };

    const title = `Image editing ${Date.now()}`;
    const seed = await page.request.post('/api/notes', {
      data: {
        title,
        content: `Before image\n\n${attachment.markdown}\n\nAfter image`,
      },
    });
    expect(seed.ok()).toBeTruthy();
    const created = (await seed.json()) as { id: string };

    const row = page.locator('section[aria-label="Note list"]').getByRole('button', { name: title }).first();
    await expect(row).toBeVisible({ timeout: 15000 });
    await row.click();
    await expect(page.getByLabel('Note title')).toHaveValue(title, { timeout: 10000 });

    const editor = page.locator('.note-editor');
    await expect(editor).toBeVisible({ timeout: 10000 });
    const imageNode = editor.locator('[data-note-image-node]').first();
    await expect(imageNode).toBeVisible({ timeout: 10000 });

    // Click the image → it becomes selected and the floating toolbar appears.
    await imageNode.locator('img').click();
    const toolbar = page.getByTestId('image-floating-toolbar');
    await expect(toolbar).toBeVisible({ timeout: 5000 });
    await expect(imageNode).toHaveClass(/is-selected/);

    // Align center from the toolbar.
    await toolbar.getByRole('button', { name: 'Align center' }).click();
    await expect(imageNode).toHaveAttribute('data-align', 'center');

    // Resize via the size dialog: open and pick "Medium (50%)".
    await toolbar.getByRole('button', { name: 'Resize image' }).click();
    const settings = page.getByRole('dialog', { name: /Image Settings/i });
    await expect(settings).toBeVisible();
    await settings.getByRole('button', { name: 'Medium (50%)' }).click();
    // Also add alt text and caption in the same dialog.
    await settings.getByLabel('Alt text').fill('Pixel diagram');
    await settings.getByLabel('Caption').fill('Figure 1');
    await settings.getByLabel('Link').fill('example.com/page');
    await settings.getByRole('button', { name: 'Save changes' }).click();
    await expect(settings).toHaveCount(0);

    // The note Markdown now carries the HTML image form with link wrapper.
    await expect
      .poll(async () => fetchStoredContent(page, created.id), { timeout: 15000, intervals: [300, 700, 1200] })
      .toContain(
        `<a href="https://example.com/page"><img src="${attachment.url}" alt="Pixel diagram" title="Figure 1" width="50%" data-align="center" /></a>`
      );

    // Right-click the image → image-specific menu items.
    await imageNode.locator('img').click({ button: 'right' });
    const menu = page.getByRole('menu').first();
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Image Settings…' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: /Resize \(50%\)/ })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Align' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Edit Image Link…' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Remove Image Link' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Edit Alt Text & Caption…' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Replace Image…' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Remove Image', exact: true })).toBeVisible();

    // Remove the link from the context menu.
    await menu.getByRole('menuitem', { name: 'Remove Image Link' }).click();
    await expect
      .poll(async () => fetchStoredContent(page, created.id), { timeout: 10000, intervals: [300, 700] })
      .toContain(`<img src="${attachment.url}" alt="Pixel diagram" title="Figure 1" width="50%" data-align="center" />`);

    // Drag the resize handle to the right → persists a pixel width.
    await imageNode.locator('img').click();
    await expect(toolbar).toBeVisible();
    const handle = imageNode.locator('[data-resize-handle]');
    const handleBox = await handle.boundingBox();
    expect(handleBox).not.toBeNull();
    const before = await fetchStoredContent(page, created.id);
    await page.mouse.move(handleBox!.x + handleBox!.width / 2, handleBox!.y + handleBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox!.x + 80, handleBox!.y + 40, { steps: 6 });
    await page.mouse.up();
    await expect
      .poll(async () => fetchStoredContent(page, created.id), { timeout: 10000, intervals: [300, 700] })
      .not.toBe(before);
    const resized = await fetchStoredContent(page, created.id);
    expect(resized).toMatch(new RegExp(`<img src="${attachment.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" alt="Pixel diagram" title="Figure 1" width="\\d+" data-align="center" />`));

    // Reload: the edited image presentation is preserved.
    await page.reload();
    await row.click();
    await expect(page.getByLabel('Note title')).toHaveValue(title, { timeout: 10000 });
    const reloadedNode = page.locator('.note-editor [data-note-image-node]').first();
    await expect(reloadedNode).toHaveAttribute('data-align', 'center');
    const reloadedImg = reloadedNode.locator('img');
    await expect(reloadedImg).toHaveAttribute('alt', 'Pixel diagram');
    await expect(reloadedImg).toHaveAttribute('title', 'Figure 1');
  });
});
