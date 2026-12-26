import { adoptPayloadSchema, ulid, type AdoptPayload } from './deps.ts';
import { environment } from './environment.ts';
import type { DeviceIdentity } from './identity.ts';
import type { SyncEntry } from './messages.ts';

/**
 * **Her adoption of a release** (ADR-21 §7 as amended 2026-11-24, call N4; PLAN M62-3): a row on her
 * own log, as a grant is, naming the release her devices run for a product. The install holding her
 * account key writes it; a linked install asks for it (`REQUESTED_ACTS`), and the sibling sync carries
 * it to her other installs. It never travels to anyone else (`@cosys/record/kinds`), so another
 * person's adoption never reaches her phone.
 */
export function createAdoption(
  identity: DeviceIdentity,
  payload: AdoptPayload,
  now: number = environment().now(),
): SyncEntry {
  const at = new Date(now).toISOString();
  return {
    id: ulid(now),
    kind: 'adopt',
    occurredAt: at,
    recordedAt: at,
    deviceId: identity.deviceId,
    source: 'manual',
    supersedesId: null,
    targetId: null,
    payload: JSON.stringify(adoptPayloadSchema.parse(payload)),
    glucoseMgdl: null,
    aiModelId: null,
    aiSuggestion: null,
  };
}
