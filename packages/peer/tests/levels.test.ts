import { describe, expect, it } from 'vitest';

import { ulid } from '../src/deps.ts';
import { grantView, type GrantPayload } from '../src/grants.ts';
import { batchBodySchema, VIEW_NAME_MAX_LENGTH, type SyncEntry } from '../src/messages.ts';
import type { AlertLines, TargetBand } from './health-views.ts';

/**
 * The three levels at the wire (PLAN M11 F05, ADR-18 §2 and §3 as amended 2026-09-25).
 *
 * The acceptance the triage wrote: **a Band or Alerts-only peer receives no numeric field in any
 * payload.** Asserted over every row a projection emits, by decoding each payload and walking it,
 * rather than by looking for a known field name, so a number that arrives under a new name fails
 * here too.
 */

const peer = 'a'.repeat(64);
const band: TargetBand = { lowMgdl: 70, highMgdl: 125, source: 'who_pen' };
const lines: AlertLines = {
  underUrgentMgdl: 54,
  underLowMgdl: 70,
  referralMgdl: 325,
  sources: { under_urgent: 'ada_2026', under_low: 'who_pen', at_or_over_referral: 'who_pen' },
};

let clock = Date.UTC(2026, 8, 20, 6, 0, 0);
function row(kind: string, payload: object, glucoseMgdl: number | null = null): SyncEntry {
  clock += 60 * 60 * 1000;
  const at = new Date(clock).toISOString();
  return {
    id: ulid(clock),
    kind: kind as SyncEntry['kind'],
    occurredAt: at,
    recordedAt: at,
    deviceId: 'device-patient',
    source: 'manual',
    supersedesId: null,
    targetId: null,
    payload: JSON.stringify(payload),
    glucoseMgdl,
    aiModelId: null,
    aiSuggestion: null,
  };
}

const reading = (mgdl: number) =>
  row('glucose', { valueMgdl: mgdl, context: 'fasting', enteredUnit: 'mg/dL' }, mgdl);

const record: SyncEntry[] = [
  reading(48),
  reading(62),
  reading(110),
  reading(160),
  reading(340),
  row('medication', { name: 'Metformin', doseText: '500 mg', status: 'taken' }),
  row('medication', { name: 'Metformin', doseText: '500 mg', status: 'skipped' }),
  row('meal', { description: 'dal bhat, 2 cups', selfTag: 'amber' }),
  row('note', { text: 'felt 2 times dizzy' }),
  row('blood_pressure', { systolicMmhg: 128, diastolicMmhg: 82 }),
  row('lab_result', { analyte: 'hba1c', value: 7.4, unit: '%', reportDate: '2026-09-01' }),
];

const grant = (fields: Partial<GrantPayload>): GrantPayload => ({
  peer,
  view: 'full',
  attachments: false,
  ...fields,
});

function sent(g: GrantPayload): SyncEntry[] {
  const view = grantView(g, { band, lines });
  return record.map((entry) => view.project(entry)).filter((entry) => entry !== null);
}

function numbersIn(value: unknown, path = '$'): string[] {
  if (typeof value === 'number') return [path];
  if (Array.isArray(value))
    return value.flatMap((item, index) => numbersIn(item, `${path}[${index}]`));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, child]) => numbersIn(child, `${path}.${key}`));
  }
  return [];
}

const BAND = grant({ view: 'glucose_band', alsoViews: ['medication_taken'] });
const ALERTS = grant({ view: 'glucose_alert' });

describe('a Band or Alerts-only peer receives no number', () => {
  it.each([
    ['Band', BAND],
    ['Alerts only', ALERTS],
  ])('%s: no numeric field in any payload, and no promoted value', (_, level) => {
    const rows = sent(level);
    expect(rows.length).toBeGreaterThan(0);
    for (const entry of rows) {
      expect(numbersIn(JSON.parse(entry.payload)), `${entry.kind} ${entry.payload}`).toEqual([]);
      expect(entry.glucoseMgdl).toBeNull();
    }
  });
});

describe('Band', () => {
  it('sends each reading as its band, its source and any line it is past, and nothing else', () => {
    const rows = sent(BAND);
    const bands = rows
      .filter((entry) => entry.kind === 'view:glucose_band')
      .map((entry) => JSON.parse(entry.payload));
    expect(bands).toEqual([
      { band: 'below', source: 'who_pen', boundary: 'under_urgent' },
      { band: 'below', source: 'who_pen', boundary: 'under_low' },
      { band: 'in_band', source: 'who_pen' },
      { band: 'above', source: 'who_pen' },
      { band: 'above', source: 'who_pen', boundary: 'at_or_over_referral' },
    ]);
  });

  it('sends whether medicines were taken, never which', () => {
    const taken = sent(BAND).filter((entry) => entry.kind === 'view:medication_taken');
    expect(taken.map((entry) => JSON.parse(entry.payload))).toEqual([
      { status: 'taken' },
      { status: 'skipped' },
    ]);
    for (const entry of taken) expect(entry.payload).not.toContain('Metformin');
  });

  it('sends no meal, note, blood pressure or lab result', () => {
    const kinds = new Set(sent(BAND).map((entry) => entry.kind));
    expect([...kinds].sort()).toEqual(['view:glucose_band', 'view:medication_taken']);
  });
});

describe('Alerts only', () => {
  it('sends a row only for a reading past a line, naming the line and whose it is', () => {
    const rows = sent(ALERTS);
    expect(rows.every((entry) => entry.kind === 'view:glucose_alert')).toBe(true);
    expect(rows.map((entry) => JSON.parse(entry.payload))).toEqual([
      { boundary: 'under_urgent', source: 'ada_2026' },
      { boundary: 'under_low', source: 'who_pen' },
      { boundary: 'at_or_over_referral', source: 'who_pen' },
    ]);
  });

  it('keeps the source row’s id, so the merge and the cursor mean what they say', () => {
    const rows = sent(ALERTS);
    expect(rows.map((entry) => entry.id)).toEqual([record[0]!.id, record[1]!.id, record[4]!.id]);
  });
});

describe('views in one grant', () => {
  it('are refused when they overlap, rather than resolved by picking one', () => {
    expect(() =>
      grantView(grant({ view: 'glucose_band', alsoViews: ['glucose_alert'] }), { band, lines }),
    ).toThrow(/overlap/);
    expect(() =>
      grantView(grant({ view: 'full', alsoViews: ['medication_taken'] }), { band, lines }),
    ).toThrow(/overlap/);
  });

  it('need the lines the app has in force, and never invent them', () => {
    expect(() => grantView(ALERTS, { band })).toThrow(/default lines/);
  });
});

describe('the name a batch declares', () => {
  // The review of PR #121 (2026-10-16): the receiver bounded the name at 40 characters and the
  // Band level with close-watch on came to 47, so every batch under it failed to parse.
  it('fits the receiver’s bound for every combination a grant accepts, close-watch included', () => {
    const others = ['glucose_band', 'glucose_alert', 'medication_taken', 'plan'] as const;
    const names: string[] = [grantView(grant({ view: 'full' }), { band, lines }).name];
    for (let mask = 1; mask < 1 << others.length; mask += 1) {
      const views = others.filter((_, index) => mask & (1 << index));
      if (views.includes('glucose_band') && views.includes('glucose_alert')) continue;
      const [view, ...alsoViews] = views;
      names.push(grantView(grant({ view: view!, ...(alsoViews.length > 0 ? { alsoViews } : {}) }), { band, lines }).name);
    }
    expect(names).toContain('grant:glucose_band+medication_taken');
    for (const name of names) {
      // `closeWatchView`'s name: the inner view's and `CLOSE_WATCH_SUFFIX`, which are the clinic
      // modality's.
      const declared = `${name}+close_watch`;
      expect(batchBodySchema.safeParse({ deviceId: 'd', after: null, rows: [], view: declared }).success).toBe(true);
      expect(declared.length).toBeLessThanOrEqual(VIEW_NAME_MAX_LENGTH);
    }
  });
});
