/**
 * A small modality for this package's suites. `@cosys/peer` names no kind of record: an app
 * registers its own kinds and views, and these tests need some to share. The names are a diary's,
 * the rules are the least that the tests read, and nothing here is medical advice.
 *
 * `vitest.config.mts` loads it before every peer suite.
 */
import { registerKinds } from '@cosys/record/kinds';
import type { SyncEntry } from '@cosys/record/row';
import { registerRowFields } from '@cosys/record/row-fields';
import { registerKeptCategories } from '@cosys/record/schema/sharing';
import { registerViews, type RowView } from '@cosys/record/views';
import { z } from 'zod';

declare module '@cosys/record/row-fields' {
  interface RowFields {
    glucoseMgdl: number | null;
    aiModelId: string | null;
    aiSuggestion: string | null;
  }
}

/** Where a reading should sit, and who says so. */
interface Range {
  readonly lowMgdl: number;
  readonly highMgdl: number;
  readonly source?: string;
}

/** The lines an alert is about, each with who drew it. */
interface Lines {
  readonly underUrgentMgdl: number;
  readonly underLowMgdl: number;
  readonly referralMgdl: number;
  readonly sources: Readonly<Record<'under_urgent' | 'under_low' | 'at_or_over_referral', string>>;
}

declare module '@cosys/record/views' {
  interface ViewContext {
    readonly band?: Range | { readonly fasting: Range; readonly postMeal: Range };
    readonly lines?: Lines;
  }
}

const travels = (...kinds: string[]) =>
  Object.fromEntries(kinds.map((kind) => [kind, { travels: true }]));

registerKinds('diary', {
  ...travels('glucose', 'insulin', 'medication', 'meal', 'activity', 'symptom', 'note', 'document'),
  ...travels('lab_result', 'blood_pressure', 'weight'),
  ...travels('view:glucose_band', 'view:glucose_alert', 'view:medication_taken', 'view:plan'),
  // What a holder answers with stays with the person it answers.
  holder_receipt: { travels: false, control: true },
  // What the person writes back goes to the one it names, never out under a share.
  message: { travels: false },
  order: { travels: false },
  checklist_response: { travels: false },
});

/** Rows another unit signs about the person, which no revocation or erasure of theirs reaches. */
const DESK = [
  'plan_override',
  'checklist',
  'measurement',
  'lab_result',
  'ack',
  'message',
  'form',
  'education',
  'appointment',
  'invoice',
  'prescription',
  'slots',
];
registerKinds(
  'desk',
  Object.fromEntries(
    DESK.map((name) => [`clinic:${name}`, { travels: false, authoredByAnother: true }]),
  ),
);

registerRowFields('diary', {
  glucoseMgdl: { schema: z.int().nullable(), empty: null },
  aiModelId: { schema: z.string().max(120).nullable(), empty: null },
  aiSuggestion: { schema: z.string().max(65_536).nullable(), empty: null },
});

registerKeptCategories(
  'desk',
  Object.fromEntries(
    ['clinic_rows', 'pairing_record', 'consent', 'audit_log'].map((name) => [
      name,
      { minRetentionYears: 5 },
    ]),
  ),
);

const read = (row: SyncEntry): Record<string, unknown> | null => {
  try {
    const payload: unknown = JSON.parse(row.payload);
    return typeof payload === 'object' && payload !== null
      ? (payload as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

/** The row under the same id, as another kind that says only `payload`. */
const narrowed = (row: SyncEntry, kind: string, payload: object): SyncEntry => ({
  ...row,
  kind,
  payload: JSON.stringify(payload),
  glucoseMgdl: null,
  aiModelId: null,
  aiSuggestion: null,
});

/** A view over one kind. A retraction passes when it is of that kind, or when nobody can tell. */
function over(name: string, kind: string, show: (row: SyncEntry) => SyncEntry | null): RowView {
  return {
    name,
    attachments: false,
    project: (row) => {
      if (row.kind === kind) return show(row);
      if (row.kind !== 'tombstone') return null;
      const target = read(row)?.['targetKind'];
      return typeof target !== 'string' || target === kind ? row : null;
    },
  };
}

function past(value: number, lines: Lines): keyof Lines['sources'] | null {
  if (value < lines.underUrgentMgdl) return 'under_urgent';
  if (value < lines.underLowMgdl) return 'under_low';
  return value >= lines.referralMgdl ? 'at_or_over_referral' : null;
}

function placed(value: number, range: Range): string {
  if (value < range.lowMgdl) return 'below';
  return value > range.highMgdl ? 'above' : 'in_band';
}

registerViews('diary', {
  glucose_band: {
    reads: 'glucose',
    writes: 'view:glucose_band',
    make: ({ band, lines }) => {
      if (band === undefined)
        throw new RangeError('a band view needs the target band the app has in force');
      const both = 'fasting' in band ? band : null;
      const one = 'fasting' in band ? null : band;
      for (const range of both ? [both.fasting, both.postMeal] : [one!])
        if (range.lowMgdl >= range.highMgdl)
          throw new RangeError('a target band needs a low below its high');
      return over('glucose_band', 'glucose', (row) => {
        const value = row.glucoseMgdl;
        if (value === null) return null;
        const context = read(row)?.['context'];
        const range =
          one ??
          (context === 'fasting' ? both!.fasting : context === 'after_meal' ? both!.postMeal : null);
        const boundary = lines ? past(value, lines) : null;
        return narrowed(row, 'view:glucose_band', {
          ...(range && { band: placed(value, range) }),
          ...(range?.source && { source: range.source }),
          ...(boundary && { boundary }),
        });
      });
    },
  },
  glucose_alert: {
    reads: 'glucose',
    writes: 'view:glucose_alert',
    make: ({ lines }) => {
      if (lines === undefined)
        throw new RangeError('an alert view needs the default lines the app has in force');
      return over('glucose_alert', 'glucose', (row) => {
        const boundary = row.glucoseMgdl === null ? null : past(row.glucoseMgdl, lines);
        return (
          boundary &&
          narrowed(row, 'view:glucose_alert', { boundary, source: lines.sources[boundary] })
        );
      });
    },
  },
  medication_taken: {
    reads: 'medication',
    writes: 'view:medication_taken',
    make: () =>
      over('medication_taken', 'medication', (row) => {
        const status = read(row)?.['status'];
        return typeof status === 'string'
          ? narrowed(row, 'view:medication_taken', { status })
          : null;
      }),
  },
  plan: {
    reads: 'view:plan',
    writes: 'view:plan',
    make: () => ({
      name: 'plan',
      attachments: false,
      project: (row) => (row.kind === 'view:plan' ? row : null),
    }),
  },
});
