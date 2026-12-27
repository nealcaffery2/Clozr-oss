/**
 * GET /v2/balance. The key stays here. Callers cache the number.
 */
import { readBalance } from './telnyx-billing.ts';

const TELNYX = 'https://api.telnyx.com/v2';

/** Spendable dollars, or null when Telnyx did not answer. Never throws the key. */
export async function readTelnyxAvailable(key: string): Promise<number | null> {
  try {
    const res = await fetch(`${TELNYX}/balance`, { headers: { authorization: `Bearer ${key}` } });
    const json = await res.json().catch(() => ({})) as { data?: unknown };
    if (!res.ok) return null;
    const b = readBalance(json?.data);
    return b ? b.available : null;
  } catch {
    return null;
  }
}
