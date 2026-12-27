/**
 * The logger's types: levels, the shape of a record and of a field, the sink a record is
 * written to, and the codes every catalogue declares.
 *
 * ADR-12 §Diagnostic logging. Distinct from `usage_events` (pilot counters, ADR-02) and
 * from the deferred telemetry batch (Milestone 5). Nothing here is transmitted.
 *
 * @module
 */
/** The four levels, lowest first. */
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'];
/** Ordering, so a console threshold is a comparison rather than a set membership test. */
export const LEVEL_ORDER = { debug: 0, info: 1, warn: 2, error: 3 };
