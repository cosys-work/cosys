/**
 * Queries over the tables of the tests, by whether a later record can take an answer back. Their
 * plans, as DataFusion makes them, are in `plans.json`; `node live/plans.mjs` writes it again.
 */
export const TABLES = {
    r: {
        concept: 'reading@1',
        columns: {
            id: { path: '@id', type: 'text' },
            e: { path: '@entity', type: 'text' },
            n: { path: 'n', type: 'int' },
            x: { path: 'deep.x', type: 'text' },
            yes: { path: 'yes', type: 'bool' },
        },
    },
    s: {
        concept: 'note@1',
        columns: {
            about: { path: '@ref.about', type: 'text' },
            q: { path: 'q', type: 'text' },
        },
    },
};
/** Tables whose rows are parts of a record. */
export const VIEWS = {
    points: {
        concept: 'level@1',
        each: { kind: 'points', path: 'v', step: 'step' },
        columns: {
            at: { path: '@at', type: 'int' },
            level: { path: '@value', type: 'real' },
            unit: { path: 'unit', type: 'text' },
        },
    },
    cells: {
        concept: 'heat@1',
        each: {
            kind: 'cells',
            cells: 'v',
            axes: [
                { path: 'y', size: 2 },
                { path: 'x', size: 3 },
            ],
        },
        columns: {
            y: { path: '@at.y', type: 'int' },
            x: { path: '@at.x', type: 'int' },
            heat: { path: '@value', type: 'real' },
            block: { path: '@id', type: 'text' },
        },
    },
    links: {
        concept: 'level@1',
        each: { kind: 'links' },
        columns: {
            record: { path: '@id', type: 'text' },
            role: { path: '@role', type: 'text' },
            target: { path: '@target', type: 'text' },
        },
    },
};
/** Asked of those, and all free. */
export const VIEWED = [
    'select at, level from points where at >= 6 and at <= 10',
    'select unit, count(*) c, max(level) high from points group by unit',
    'select x, max(heat) high from cells where y = 3 and x < 5 group by x',
    "select target from links where role = 'about'",
    'select count(*) c from points',
];
export const FREE = [
    'select id, n from r where n >= 2',
    "select id from r where 2 <= n and n < 5 and e = 'p1'",
    'select id, cast(x as double) d from r where cast(x as double) > 0.5',
    "select id from r where e like 'p%' and n in (1, 2, 3) and not (n between 7 and 9)",
    "select id, case when n > 2 then 'high' else lower(e) end z from r where yes",
    'select id from r where n is null or n <> 3',
    'select r.id, s.q from r join s on r.id = s.about where n > 1',
    'select r.id from r cross join s',
    'select a.id, b.id as other from r a join r b on a.n = b.n where a.n >= 4',
    'select id from r where id in (select about from s)',
    'select id from r where exists (select 1 from s where s.about = r.id)',
    'select distinct e from r',
    'select e from r union select q from s',
    'select e from r union all select q from s',
    'select e from r intersect select q from s',
    'select id from r order by n, id',
    'select count(*) c from r',
    'select count(distinct e) c from r',
    'select e, count(*) c, max(n) high, min(n) low from r group by e',
    'select e, count(*) filter (where n > 2) c from r group by e',
    'select n / 2 half, count(*) c from r group by n / 2',
    'select e, count(distinct n) c from r group by e',
    'select count(*) c from r group by e, yes',
    'select e, e as again, count(*) c from r group by e, yes',
    'select yes, n, count(n) c, min(n) low from r group by yes, n',
    'select max(e) last, min(id) first, max(n) high from r',
    'select max(n) high, count(*) c from r where n > 1000000',
    'select e from r group by e having count(*) >= 3',
    'select e from r group by e having not (count(*) < 3)',
    'select e from r group by e having 3 <= count(*) and min(n) <= 1',
    'select e from r group by e having max(n) > 4 or count(*) > 5',
    'with a as (select e, count(*) c from r group by e) select a.e, s.q from a join s on a.c >= 2',
    'select max(c) m from (select count(*) c from r group by e)',
    'select s.q, count(*) c, max(r.n) high from r join s on r.id = s.about group by s.q',
];
export const NOT_FREE = [
    'select r.id, s.q from r left join s on r.id = s.about',
    'select r.id, s.q from r full join s on r.id = s.about',
    'select id from r where id not in (select about from s where about is not null)',
    'select id from r where not exists (select 1 from s where s.about = r.id)',
    'select e from r except select q from s',
    'select count(*) + 1 c from r',
    'select id from r order by n, id limit 2',
    'select e, sum(n) t from r group by e',
    'select avg(n) a from r',
    'select e from r group by e having count(*) < 3',
    'select e from r group by e having count(*) = 2',
    'select e from r group by e having max(n) <= 3',
    'select e from r group by e having min(n) >= 2',
    'select e from r group by e having not (count(*) >= 3)',
    'select e, count(*) = 2 as two from r group by e',
    'select e, max(n) - min(n) spread from r group by e',
    'select c, count(*) k from (select count(*) c from r group by e) group by c',
    'select distinct c from (select count(*) c from r group by e)',
    'select min(c) m from (select count(*) c from r group by e)',
    'select id from r where n = (select max(n) from r)',
    'select id from r where n >= all (select n from r where n is not null)',
    'select id, row_number() over (partition by e order by n, id) k from r',
    'select e, count(*) c from r group by rollup (e)',
];
/** Plans that read the same each time they are run, and differ each time they are made. */
export const CLOCKED = [
    "select id from r where date_part('year', now()) > 2000",
    'select id, cast(current_date as text) d from r',
];
/** Queries that also read `hits`, a table made from what a search found. */
export const GIVEN = [
    'select r.id, r.n, cast(hits.distance as double) d from r join hits on r.id = hits.id where n >= 2',
    'select id from hits',
    'select id from r where id not in (select id from hits)',
];
