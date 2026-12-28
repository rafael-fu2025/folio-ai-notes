import { test, expect, type Page } from '@playwright/test';
import { startMockAiServer } from '../helpers/mockAiServer';

/**
 * Browser verification for note-safety UX (local mode, isolated schema):
 *  - Trash view lists a deleted note, Restore brings it back, Delete forever
 *    and Empty Trash use the custom confirm dialog
 *  - Approval card renders the server-built preview (title, "Not empty · N
 *    words", flags, excerpt) instead of a bare noteId
 *  - Editing the note after the proposal and clicking Approve shows the stale
 *    re-review message and keeps the note
 *
 * The approval test starts its own in-process mock AI server, so it only needs
 * a local-mode Folio server on loopback (FOLIO_E2E_LOCAL_MODE=true):
 *   FOLIO_E2E_NO_SERVER=1 FOLIO_TEST_BASE_URL=http://127.0.0.1:3108 \
 *   FOLIO_E2E_LOCAL_MODE=true npx playwright test tests/e2e/note-safety.ui.spec.ts
 */
const LOCAL_MODE = process.env.FOLIO_E2E_LOCAL_MODE !== 'false';

/** Drive the mock model from a keyword in the latest user message. */
function safetyChatResponder(body: any) {
  const msgs: Array<{ role: string; content?: unknown }> = Array.isArray(body?.messages) ? body.messages : [];
  const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
  const userText = typeof lastUser?.content === 'string' ? lastUser.content : '';
  const lastUserIdx = msgs.map((m) => m.role).lastIndexOf('user');
  const hasToolResult = msgs.slice(lastUserIdx + 1).some((m) => m.role === 'tool');
  if (hasToolResult) return 'Done.';
  if (userText.includes('SAFETY_GET_NOTE:')) {
    const noteId = userText.split('SAFETY_GET_NOTE:')[1].trim().split(/\s/)[0];
    return { content: '', toolCalls: [{ id: 'call_ui_get', name: 'get_note', arguments: { noteId } }] };
  }
  if (userText.includes('SAFETY_DELETE_CONFIRMED:')) {
    const [noteId, revision] = userText.split('SAFETY_DELETE_CONFIRMED:')[1].trim().split(':');
    return {
      content: '',
      toolCalls: [
        {
          id: 'call_ui_delete',
          name: 'delete_note',
          arguments: { noteId, confirmNonEmpty: true, expectedRevision: revision },
        },
      ],
    };
  }
  return 'Done.';
}

async function waitForWorkspace(page: Page) {
  await page.goto('/');
  await expect(page.getByText('Folio', { exact: false }).first()).toBeVisible({ timeout: 20000 });
  await page.waitForLoadState('networkidle').catch(() => {});
}

test.describe('note safety UI (local mode)', () => {
  test.skip(!LOCAL_MODE, 'requires FOLIO_LOCAL_MODE=true on loopback');

  test('trash view lists, restores, and permanently deletes notes', async ({ page }) => {
    await waitForWorkspace(page);
    const title = `Trash me ${Date.now()}`;
    const seedRes = await page.request.post('/api/notes', {
      data: { title, content: 'This note has real content that must survive a trip to Trash.' },
    });
    expect(seedRes.ok()).toBeTruthy();
    const created = (await seedRes.json()) as { id: string };

    // Delete through the UI: open the note, use the note menu → Move to Trash.
    const row = page.locator('section[aria-label="Note list"]').getByRole('button', { name: title }).first();
    await expect(row).toBeVisible({ timeout: 15000 });
    await row.click();
    await expect(page.getByLabel('Note title')).toHaveValue(title, { timeout: 10000 });
    await page.getByRole('button', { name: 'More note actions' }).click();
    await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
    const dialog = page.getByRole('dialog', { name: /Move Note to Trash/i });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Move to Trash' }).click();
    await expect(page.getByText('Note moved to Trash')).toBeVisible({ timeout: 10000 });

    // Wait for the deferred delete to hit the server (6s) and the note to be trashed.
    await expect
      .poll(
        async () => {
          const res = await page.request.get('/api/notes/' + created.id);
          return res.status();
        },
        { timeout: 20000, intervals: [500, 1000, 1500] }
      )
      .toBe(404);

    // Trash view shows it with its content preview (not "Empty note").
    await page.getByRole('button', { name: /^Trash\b/ }).first().click();
    await expect(page.getByTestId('trash-view')).toBeVisible({ timeout: 10000 });
    const trashRow = page.getByTestId('trash-row').filter({ hasText: title });
    await expect(trashRow).toBeVisible({ timeout: 10000 });
    await expect(trashRow).toContainText('real content');
    await expect(trashRow).toContainText(/word/);

    // Restore brings it back into the workspace.
    await trashRow.getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByText(`Restored "${title}"`)).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel('Note title')).toHaveValue(title, { timeout: 10000 });
    const restoredRes = await page.request.get('/api/notes/' + created.id);
    expect(restoredRes.status()).toBe(200);

    // Delete it again, then permanently delete from Trash via the custom dialog.
    await page.request.delete('/api/notes/' + created.id);
    await page.getByRole('button', { name: /^Trash\b/ }).first().click();
    const trashRow2 = page.getByTestId('trash-row').filter({ hasText: title });
    await expect(trashRow2).toBeVisible({ timeout: 10000 });
    await trashRow2.getByRole('button', { name: 'Delete forever' }).click();
    const confirm = page.getByRole('dialog', { name: /Delete forever/i });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Delete forever' }).click();
    await expect(page.getByText('Deleted permanently')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('trash-row').filter({ hasText: title })).toHaveCount(0);
  });

  test('approval card shows the note preview and re-reviews a changed note', async ({ page }) => {
    await waitForWorkspace(page);
    const mock = await startMockAiServer();
    mock.setChatResponse(safetyChatResponder);
    try {
    // Point the workspace AI at the in-process mock server.
    const cfg = await page.request.put('/api/admin/ai', {
      data: {
        provider: 'local',
        endpointUrl: `${mock.baseUrl}/v1/chat/completions`,
        model: 'mock-model',
        temperature: 0.3,
        tone: 'concise',
        systemPrompt: 'You are Folio.',
      },
    });
    expect(cfg.ok()).toBeTruthy();

    const title = `Approval target ${Date.now()}`;
    const body = 'Foundation University Acting Dean of CCS research content with enough words to be clearly non-empty.';
    const seed = await page.request.post('/api/notes', {
      data: { title: '', content: body, folder: 'Unfiled' },
    });
    expect(seed.ok()).toBeTruthy();
    const created = (await seed.json()) as { id: string };
    // Reload so the workspace opens the newly seeded note as the active note.
    await page.reload();
    await expect(page.getByLabel('Note title')).toHaveValue('', { timeout: 15000 });

    // Get the revision the model will cite.
    const getRes = await page.request.post('/api/ai/chat', {
      data: { question: `SAFETY_GET_NOTE:${created.id}`, scope: 'all', agentic: true, stream: false },
    });
    expect(getRes.ok()).toBeTruthy();
    const getData = (await getRes.json()) as { toolCalls?: Array<{ name: string; output?: string }> };
    const getOut = JSON.parse(getData.toolCalls?.find((c) => c.name === 'get_note')?.output || '{}') as {
      revision?: string;
    };
    expect(getOut.revision).toBeTruthy();

    // Ask the assistant to delete the confirmed note.
    const composer = page.getByLabel('Ask AI about your notes');
    await expect(composer).toBeVisible({ timeout: 15000 });
    await composer.fill(`SAFETY_DELETE_CONFIRMED:${created.id}:${getOut.revision}`);
    await page.getByRole('button', { name: 'Send message' }).click();

    // Approval card with preview (title "Untitled note", not-empty badge, excerpt).
    const preview = page.getByTestId('approval-preview').first();
    await expect(preview).toBeVisible({ timeout: 20000 });
    await expect(preview).toContainText('Delete note');
    await expect(preview).toContainText('Untitled note');
    await expect(preview).toContainText(/Not empty · \d+ words/);
    await expect(preview).toContainText('Foundation University Acting Dean of CCS');

    // Edit the note after the proposal, then Approve → stale re-review message.
    const edited = await page.request.patch('/api/notes/' + created.id, {
      data: { content: `${body} Updated after the proposal.` },
    });
    expect(edited.ok()).toBeTruthy();
    await page.getByRole('button', { name: 'Approve', exact: true }).first().click();
    await expect(page.getByText(/changed since this action was proposed/i)).toBeVisible({ timeout: 10000 });
    // Note still exists and the card stays pending with the updated preview.
    const stillThere = await page.request.get('/api/notes/' + created.id);
    expect(stillThere.status()).toBe(200);
    await expect(preview).toContainText('Updated after the proposal', { timeout: 10000 });

    // Approve again → moved to Trash.
    await page.getByRole('button', { name: 'Approve', exact: true }).first().click();
    await expect(page.getByText(/moved to Trash/i).first()).toBeVisible({ timeout: 10000 });
    await expect
      .poll(
        async () => (await page.request.get('/api/notes/' + created.id)).status(),
        { timeout: 10000, intervals: [300, 600, 1000] }
      )
      .toBe(404);

    // Restore from Trash so the isolated schema is left tidy.
    await page.getByRole('button', { name: /^Trash\b/ }).first().click();
    const row = page.getByTestId('trash-row').filter({ hasText: 'Updated after the proposal' }).first();
    await expect(row).toBeVisible({ timeout: 10000 });
    await row.getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByLabel('Note title')).toHaveValue('', { timeout: 10000 });
    } finally {
      await mock.close();
    }
  });
});
