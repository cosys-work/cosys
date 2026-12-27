/**
 * Your app: what people write down, and how it reads. This one is a small peer review. A paper goes
 * round, people report on it, and drafts of a report stay on the device they were written on.
 */
import { z } from 'zod';

import { defineRows, type Device } from './cosy/rows.ts';

/** People here pass on each other's reports, so two reviewers need never meet. */
export const passOn = true;

export const rows = defineRows('review', {
  'review:paper': { travels: true, body: z.object({ title: z.string().min(1).max(300), sha256: z.string().length(64) }) },
  'review:report': {
    travels: true,
    body: z.object({ paper: z.string(), advice: z.enum(['accept', 'revise', 'reject']), text: z.string().min(1).max(20_000) }),
  },
  'review:draft': { travels: false, body: z.object({ paper: z.string(), text: z.string() }) },
});

export function papers(device: Device) {
  const reports = rows.current(device, 'review:report');
  return rows.current(device, 'review:paper').map((paper) => ({
    ...paper,
    // Nobody reviews their own paper.
    reports: reports.filter((report) => report.body.paper === paper.id && report.by !== paper.by),
  }));
}
