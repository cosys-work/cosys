import { bytesToHex } from '@cosys/crypto';
import { identityFromSeed, type SyncEntry } from '@cosys/peer';
import { postArrivalRefusal } from '@cosys/posts/landing';
import { describe, expect, it } from 'vitest';

import { postToPatients } from '../src/posts.ts';
import { createMemoryState } from '../src/state.ts';

/** A lab's posts through its bridge (PLAN S4): one row per patient, each for her alone. */
const bridge = identityFromSeed('bridge-lab-1', new Uint8Array(32).fill(41));
const BRIDGE = bytesToHex(bridge.publicKey);
const her = 'a'.repeat(64);
const him = 'b'.repeat(64);
const lookup = { kindOf: () => undefined, kindsCarrying: () => [] };

async function paired(...patients: string[]) {
  const state = createMemoryState();
  for (const [index, patient] of patients.entries())
    await state.pair(`csv:lab-a/${index}`, patient);
  return state;
}

describe('a lab’s post through its bridge', () => {
  it('goes to each paired patient as her own row, which her phone lands as the bridge’s', async () => {
    const sent: { patient: string; rows: readonly SyncEntry[] }[] = [];
    const report = await postToPatients({
      identity: bridge,
      outbox: { deliverRows: async (patient, rows) => (sent.push({ patient, rows }), rows) },
      state: await paired(her, him),
      text: '  Closed on Saturday; results as usual on Monday.  ',
    });
    expect(report).toEqual({ posted: 2, failed: [] });
    expect(sent.map((one) => one.patient).sort()).toEqual([her, him]);
    for (const { patient, rows } of sent) {
      expect(rows).toHaveLength(1);
      const [row] = rows;
      expect(row!.kind).toBe('public:post');
      // Addressed to her alone: nothing on it names the other patient.
      expect(row!.payload).not.toContain(patient === her ? him : her);
      expect(
        postArrivalRefusal(row!, { sender: BRIDGE, self: patient, cohorts: new Map(), lookup }),
      ).toBeNull();
      // And from nobody but the bridge.
      expect(
        postArrivalRefusal(row!, {
          sender: 'c'.repeat(64),
          self: patient,
          cohorts: new Map(),
          lookup,
        }),
      ).toBe('not_from_author');
    }
  });

  it('says whose deposit failed, so it can be tried again, and writes nothing empty', async () => {
    const report = await postToPatients({
      identity: bridge,
      outbox: {
        deliverRows: async (patient, rows) => {
          if (patient === him) throw new Error('no directory record');
          return rows;
        },
      },
      state: await paired(her, him),
      text: 'A new fasting panel.',
    });
    expect(report).toEqual({ posted: 1, failed: [him] });
    expect(
      await postToPatients({
        identity: bridge,
        outbox: { deliverRows: async () => [] },
        state: await paired(her),
        text: '   ',
      }),
    ).toEqual({ posted: 0, failed: [] });
  });
});
