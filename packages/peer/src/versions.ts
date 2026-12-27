import { downgradeTo, payloadIsSigned, versionOf } from './deps.ts';
import type { SyncEntry } from './messages.ts';
import type { RowView } from './deps.ts';

/**
 * **The downgrade as a view** (ADR-02 §4 as amended 2026-11-04; ADR-15 §4; PLAN M30-5). The rows a
 * view passes leave as the payload versions the peer reads (`payloadVersions` in its cursors; a
 * kind it does not name, version 1), each brought down through its kind's migration pairs. A row
 * whose payload no pair can bring down is not sent: a version newer than this build knows of
 * cannot be read by the peer anyway, and a row its schema would refuse is a row it would drop.
 *
 * **A signed row is never brought down** (ADR-37 §12 as amended 2026-11-28, rule L1, call S8): its
 * signature covers bytes rebuilt from the payload, so a downgraded copy could not be verified, and
 * an unsigned copy would make the peer trust this sender for the author's content. Such a row goes
 * as signed when the peer reads its version, and otherwise not at all; its author writes it in a
 * version every receiver reads.
 */
export function downgradeView(inner: RowView, reads: Readonly<Record<string, number>>): RowView {
  return {
    ...inner,
    project(row: SyncEntry): SyncEntry | null {
      const shown = inner.project(row);
      if (shown === null) return null;
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(shown.payload) as Record<string, unknown>;
      } catch {
        return shown;
      }
      if (
        typeof payload !== 'object' ||
        payload === null ||
        versionOf(payload) <= (reads[shown.kind] ?? 1)
      )
        return shown;
      if (payloadIsSigned(shown.kind)) return null;
      const down = downgradeTo(shown.kind, payload, reads[shown.kind] ?? 1);
      return down === null ? null : { ...shown, payload: JSON.stringify(down) };
    },
  };
}
