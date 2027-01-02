/**
 * **Which packages a release carries, and how one names another.** Each `@cosys` package has its own
 * version, with one exception: a release of `@cosys/crypto` or `@cosys/record` carries every package,
 * all at one version, since two copies of either in one app do not work together.
 *
 * So a package names those two by their exact version, and any other `@cosys` package by a range,
 * `^x.y.z`: the version it was released with, or a later one that breaks nothing. An app then
 * gets a fix in `@cosys/peer` without a release of `@cosys/bridge`.
 *
 * `@cosys/inq` names `@cosys/penlog` exactly too, for another reason: it is the stable package, and carries
 * the PenLog it was tested with. A newer PenLog reaches its users in a new InQ, and no release of
 * PenLog takes InQ along.
 *
 * `packages` is a map from each package's name to `{ version, needs }`, where `needs` is its `@cosys`
 * dependencies, by name, as its manifest asks for them.
 */
export const SHARED = ['@cosys/crypto', '@cosys/record'];

/** By package, those it names exactly and keeps until its own next release. */
export const PINNED = { '@cosys/inq': ['@cosys/penlog'] };

/** Whether `name` stays with the version of `other` that it was released with. */
export const pins = (name, other) => PINNED[name]?.includes(other) ?? false;

const parts = (version) => version.split('.').map(Number);

/** Below zero, zero or above, as `a` is before, equal to or after `b`. */
export const compare = (a, b) => {
  const [x, y] = [parts(a), parts(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

/** Whether `x.y.z` or `^x.y.z` takes a version. Every package is past 1.0.0, so `^` holds the major. */
export const accepts = (range, version) =>
  range.startsWith('^')
    ? parts(range.slice(1))[0] === parts(version)[0] && compare(version, range.slice(1)) >= 0
    : range === version;

/** How `by`, released now, asks for its sibling `name` at `version`. */
export const rangeFor = (name, version, by) =>
  SHARED.includes(name) || pins(by, name) ? version : `^${version}`;

const nextPatch = (version) => {
  const [major, minor, patch] = parts(version);
  return `${major}.${minor}.${patch + 1}`;
};

/**
 * The packages a release carries, by name, with their new versions. `names` are the ones to release at
 * `version`; none, or `crypto` or `record` among them, is every package. A package that asks for a
 * released one in a way that refuses the new version goes too, at its own next patch: after a new
 * major, or where it still names one exact version.
 *
 * @throws When a name is unknown, or a package is already at `version` or past it.
 */
export function planRelease(packages, names, version) {
  for (const name of names) if (!packages.has(name)) throw new Error(`there is no ${name} here`);
  const all = names.length === 0 || names.some((name) => SHARED.includes(name));
  const plan = new Map((all ? [...packages.keys()] : names).map((name) => [name, version]));
  for (const name of plan.keys()) {
    const now = packages.get(name).version;
    if (compare(version, now) <= 0) throw new Error(`${name} is at ${now}, and ${version} is not after it`);
  }
  // A Map visits what is added to it during the loop, so this follows the packages that go along.
  for (const [released, next] of plan)
    for (const [name, { version: now, needs }] of packages)
      if (!plan.has(name) && !pins(name, released) && needs[released] !== undefined && !accepts(needs[released], next))
        plan.set(name, nextPatch(now));
  return plan;
}

/**
 * Every `@cosys` dependency that does not take the sibling's version here, as a sentence. One that is
 * pinned may be behind, and has to be an exact version that there was.
 */
export const rangeProblems = (packages) =>
  [...packages].flatMap(([name, { needs }]) =>
    Object.entries(needs)
      .filter(([other, range]) => {
        const at = packages.get(other).version;
        return pins(name, other) ? range.startsWith('^') || compare(range, at) > 0 : !accepts(range, at);
      })
      .map(([other, range]) => `${name} asks for ${other} ${range}, and it is at ${packages.get(other).version}`),
  );
