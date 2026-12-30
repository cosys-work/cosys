/**
 * `@cosys/meta`: the SDK for MACER and MAVEN (ADR-42).
 *
 * MACER (ADR-37) says what a record is; MAVEN (ADR-41) says what reads and writes records. This
 * package gives both sides as plain TypeScript with no dependencies:
 *
 * - `levels`: metatypes, archetypes, concepts and relations as values to build and compose, the kernel's
 *   sealed and a user's open.
 * - `macer`: a record and its concept, and a closed registry that admits or refuses a record.
 * - `log`: the pen-only log and the SQL pen guard (ADR-37 §15).
 * - `archetype`: each archetype's merge with the equations it claims, and when a step needs a seal.
 * - `effect`: the kernel effect signature, every verb with its equations (ADR-41 §4), and the UDM
 *   step's outcome: a response, an effect, or a deferral naming the seal it waits for.
 * - `model`: boxes as folds of their log, views, as-of reads.
 * - `seal`: seal rules (quorum, witness, lease) and when a seal counts.
 * - `time`: time-based MACER: versions, strike-outs, witnessed closes, private drafts.
 * - `nat`: natural transformations: translations that commute with views, handler independence,
 *   and translations as lenses (GetPut, PutGet, injectivity).
 * - `cond`: the condenser, MA's first operator: a view as a fold with a merge, and the coordination
 *   its merge needs.
 * - `access`: relation tuples as grant records, rewrite rules as data, and a bounded, monotone
 *   check with revocation by retraction or epoch (ADR-44).
 * - `glossary`: the shared terms (team, role, policy, circle, seal, grant) as concepts, with the
 *   record kinds of each app that are records of them.
 * - `laws`: the seeded property-test kit and the laws above.
 *
 * @module
 */

export * from './levels.ts';
export * from './macer.ts';
export * from './log.ts';
export * from './archetype.ts';
export * from './effect.ts';
export * from './model.ts';
export * from './seal.ts';
export * from './time.ts';
export * from './nat.ts';
export * from './cond.ts';
export * from './access.ts';
export * from './glossary.ts';
export * from './laws.ts';
