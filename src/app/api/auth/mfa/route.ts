import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, assertSameOrigin, HttpError, readJson } from '@/lib/api';
import { requireUser, verifyPasswordAsync } from '@/lib/auth';
import { decryptSecret, encryptSecret } from '@/lib/crypto';
import { ensureDatabaseReady, getPool, withTransaction } from '@/lib/db';
import { enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import {
  buildOtpAuthUri,
  findMatchingRecoveryHashIndex,
  generateRecoveryCodes,
  generateTotpQrDataUrl,
  generateTotpSecret,
  hashRecoveryCode,
  verifyTotpCode,
} from '@/lib/totp';

export const dynamic = 'force-dynamic';

const mfaActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('setup') }),
  z.object({
    action: z.literal('enable'),
    code: z.string().trim().min(6).max(32),
  }),
  z.object({
    action: z.literal('disable'),
    password: z.string().min(1).max(128),
    code: z.string().trim().min(6).max(32),
  }),
]);

export async function GET() {
  try {
    const user = await requireUser();
    if (user.isDefaultLocal) {
      return NextResponse.json({ enabled: false, recoveryCodesRemaining: 0, localMode: true });
    }
    await ensureDatabaseReady();
    const res = await getPool().query<{
      mfa_enabled: boolean;
      mfa_recovery_hashes: string[] | null;
    }>(
      `SELECT COALESCE(mfa_enabled, false) AS mfa_enabled, mfa_recovery_hashes
       FROM users WHERE id = $1 LIMIT 1`,
      [user.id]
    );
    const row = res.rows[0];
    return NextResponse.json({
      enabled: Boolean(row?.mfa_enabled),
      recoveryCodesRemaining: Array.isArray(row?.mfa_recovery_hashes)
        ? row.mfa_recovery_hashes.length
        : 0,
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const user = await requireUser();
    if (user.isDefaultLocal) {
      throw new HttpError(400, 'Two-factor authentication is unavailable in local owner mode.');
    }
    await enforceRateLimitKeyAsync(`auth:mfa:manage:${user.id}`, {
      max: 15,
      windowMs: 15 * 60_000,
    });

    const body = await readJson(req, mfaActionSchema, 16_384);
    await ensureDatabaseReady();

    if (body.action === 'setup') {
      const secret = generateTotpSecret();
      const enc = encryptSecret(secret);
      await getPool().query(
        `UPDATE users SET mfa_pending_secret_enc = $1 WHERE id = $2`,
        [enc, user.id]
      );
      const otpauthUri = buildOtpAuthUri(user.email, secret, 'Folio');
      const qrDataUrl = await generateTotpQrDataUrl(otpauthUri);
      return NextResponse.json(
        {
          secret,
          otpauthUri,
          qrDataUrl,
        },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (body.action === 'enable') {
      const recoveryCodes = await withTransaction(async (client) => {
        const res = await client.query<{ mfa_pending_secret_enc: string | null }>(
          `SELECT mfa_pending_secret_enc FROM users WHERE id = $1 FOR UPDATE`,
          [user.id]
        );
        const pendingEnc = res.rows[0]?.mfa_pending_secret_enc;
        if (!pendingEnc) {
          throw new HttpError(400, 'Start two-factor setup before verifying a code.');
        }
        const secret = decryptSecret(pendingEnc);
        if (!secret) {
          throw new HttpError(400, 'Pending two-factor secret could not be decrypted. Start setup again.');
        }
        const verified = verifyTotpCode(secret, body.code);
        if (!verified.valid) {
          throw new HttpError(400, 'Invalid 6-digit code. Check your authenticator app and try again.');
        }

        const codes = generateRecoveryCodes(8);
        const hashes = codes.map(hashRecoveryCode);
        await client.query(
          `UPDATE users
           SET mfa_enabled = true,
               mfa_secret_enc = $1,
               mfa_pending_secret_enc = NULL,
               mfa_recovery_hashes = $2::text[],
               mfa_last_totp_step = $3
           WHERE id = $4`,
          [pendingEnc, hashes, verified.matchedStep, user.id]
        );
        return codes;
      });
      return NextResponse.json({ ok: true, enabled: true, recoveryCodes });
    }

    // action === 'disable'
    await withTransaction(async (client) => {
      const res = await client.query<{
        password_hash: string;
        mfa_enabled: boolean;
        mfa_secret_enc: string | null;
        mfa_recovery_hashes: string[] | null;
        mfa_last_totp_step: string | number | null;
      }>(
        `SELECT password_hash, mfa_enabled, mfa_secret_enc, mfa_recovery_hashes, mfa_last_totp_step
         FROM users WHERE id = $1 FOR UPDATE`,
        [user.id]
      );
      const row = res.rows[0];
      if (!row || !row.mfa_enabled) {
        throw new HttpError(400, 'Two-factor authentication is not enabled.');
      }
      if (!(await verifyPasswordAsync(body.password, row.password_hash))) {
        throw new HttpError(401, 'Invalid password.');
      }
      const secret = decryptSecret(row.mfa_secret_enc);
      const totpCheck = secret
        ? verifyTotpCode(secret, body.code, { lastUsedStep: row.mfa_last_totp_step ? Number(row.mfa_last_totp_step) : null })
        : { valid: false, matchedStep: null };
      const hashes = Array.isArray(row.mfa_recovery_hashes) ? row.mfa_recovery_hashes : [];
      const recoveryIdx = totpCheck.valid ? -1 : findMatchingRecoveryHashIndex(body.code, hashes);
      if (!totpCheck.valid && recoveryIdx < 0) {
        throw new HttpError(401, 'Invalid authenticator or recovery code.');
      }

      await client.query(
        `UPDATE users
         SET mfa_enabled = false,
             mfa_secret_enc = NULL,
             mfa_pending_secret_enc = NULL,
             mfa_recovery_hashes = '{}',
             mfa_last_totp_step = NULL
         WHERE id = $1`,
        [user.id]
      );
    });

    return NextResponse.json({ ok: true, enabled: false });
  } catch (err) {
    return apiError(err);
  }
}
