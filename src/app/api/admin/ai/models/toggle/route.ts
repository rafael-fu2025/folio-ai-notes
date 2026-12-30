import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, assertSameOrigin, HttpError, readJson } from '@/lib/api';
import { maskAiConfig } from '@/lib/aiConfigMask';
import { writeAuditLog } from '@/lib/auditLog';
import { requireAdminUser } from '@/lib/auth';
import { getAvailableModelOptions } from '@/lib/modelOptions';
import { normalizeModelOptionsForStorage } from '@/lib/logoLibrary';
import { getPool } from '@/lib/db';
import { getAiConfigFromDb, saveGlobalAiConfig } from '@/lib/workspaceRepo';

export const dynamic = 'force-dynamic';

const toggleModelSchema = z.object({
  modelId: z.string().trim().min(1).max(200),
  disabled: z.boolean(),
});

/**
 * PATCH /api/admin/ai/models/toggle — disable (hide from selector) or re-enable
 * one configured model without losing its display name or logo.
 */
export async function PATCH(req: Request) {
  try {
    assertSameOrigin(req);
    const admin = await requireAdminUser();
    const body = await readJson(req, toggleModelSchema, 8_192);

    const existing = await getAiConfigFromDb();
    const currentModels = getAvailableModelOptions(existing);
    const idx = currentModels.findIndex((m) => m.id === body.modelId);
    if (idx < 0) {
      throw new HttpError(404, 'Model is not in the active AI configuration.');
    }

    const nextModels = currentModels.map((m) => {
      if (m.id !== body.modelId) return m;
      if (body.disabled) return { ...m, disabled: true };
      const copy = { ...m };
      delete copy.disabled;
      return copy;
    });

    const enabledModels = nextModels.filter((m) => !m.disabled);
    if (enabledModels.length === 0) {
      throw new HttpError(
        400,
        'At least one model must remain enabled so users can keep using AI features.'
      );
    }

    const nextDefault =
      enabledModels.find((m) => m.id === existing.model) ?? enabledModels[0];

    const saved = await saveGlobalAiConfig({
      models: nextModels,
      model: nextDefault.id,
      modelDisplayName: nextDefault.displayName || '',
      modelLogo: nextDefault.logo || '',
    });

    // Keep the active saved provider profile in sync so switching/reloading
    // never reverts the disabled/hidden model state.
    if (saved.activeProfileId) {
      try {
        const normalized = normalizeModelOptionsForStorage(saved.models || [], saved.logoLibrary || []);
        await getPool().query(
          `UPDATE system_ai_profiles
           SET models = $1::jsonb,
               model = $2,
               model_display_name = $3,
               updated_at = now()
           WHERE id = $4`,
          [
            JSON.stringify(normalized.models),
            saved.model,
            saved.modelDisplayName || '',
            saved.activeProfileId,
          ]
        );
      } catch {
        // Non-fatal; global settings are already persisted.
      }
    }

    await writeAuditLog(
      admin.id,
      body.disabled ? 'ai.model_disabled' : 'ai.model_enabled',
      'ai_model',
      body.modelId,
      {
        modelId: body.modelId,
        disabled: body.disabled,
        activeModel: saved.model,
      }
    );

    return NextResponse.json({
      ok: true,
      aiConfig: maskAiConfig(saved, { includeEndpointUrl: true, includeLogoLibrary: true }),
    });
  } catch (err) {
    return apiError(err);
  }
}
