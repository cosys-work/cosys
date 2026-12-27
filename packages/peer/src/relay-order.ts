import { siteRelayUrl, type OperatorEntry } from './operator-directory.ts';

/**
 * **The order of hosts, and ours per country** (ADR-38 §5, call O2; PLAN M58-6). Pure: the caller
 * hands in the entries it verified (`verifiedOperators`, never an entry read without its
 * signature), our relay as `endpoint.ts` names it, and the release's table of countries.
 *
 * A phone listens at one relay, its home, and a dial reaches it only through that relay. So the
 * order ADR-38 §5 gives for a session comes down to two answers:
 *
 * - **Where this phone listens** (`listening`): the relay of a listed operator in its country, a
 *   local body's before a national one's, or ours where none is listed. Its signed record names
 *   that operator by id (`DirectoryRecord.operators`), so a peer knows where to dial it.
 * - **Which relays a dial goes through** (`dialRelays`), after the known addresses `knownFirst`
 *   tries: the relays her record names, mapped onto entries this phone verified itself, then ours
 *   where her country's mode keeps it.
 *
 * **Bootstrap**, every country's mode unless the release says otherwise: ours serves a country
 * until an operator is listed there. A phone holding a verified entry for its country listens
 * there and not at ours; a dial goes through ours only to a peer whose record names no operator,
 * which is a session between two countries keeping ours until both ends have one. **Last resort**:
 * ours stays the last relay a dial to a peer in that country names, which reaches her where she
 * listens at ours (a phone that held no verified entry when it bound). A phone there still homes on
 * its operator's relay alone, never on ours beside it: iroh picks a home by latency, so a second
 * home could leave her at ours while her record names the operator (review of #697). Moving her to
 * ours when the operator's relay stops answering, and saying so in her record, is a rebind still
 * to be built (PLAN M58-6).
 *
 * **A clinic's own relay at its site** (ADR-38 §4; PLAN M58-4), from the provider's listing her
 * pairing kept and verified, is a relay to dial that clinic through, named with its certificate's pin
 * (`siteRelayUrl`): never a home, so a listing cannot move where she listens, and dialled only to
 * that clinic (`siteRelays`).
 */

/** How a release treats our relay and mailbox in a country (call O2). */
export type CountryMode = 'bootstrap' | 'last-resort';

/** The release's table: ISO 3166-1 country code to mode. A country not in it is `bootstrap`. */
export type CountryModes = Readonly<Record<string, CountryMode>>;

export function countryMode(modes: CountryModes, country: string | null): CountryMode {
  if (country === null) return 'bootstrap';
  return Object.hasOwn(modes, country) ? (modes[country] as CountryMode) : 'bootstrap';
}

/** An entry whose relay a phone may listen at or dial through: national or local, with a relay. */
function relayed(entry: OperatorEntry): entry is OperatorEntry & { relay: { url: string } } {
  return entry.kind !== 'site' && entry.relay !== null;
}

/**
 * This phone's country (ADR-38 §5): the one her verified operators' entries name when they name only
 * one, else the one her clinic's listing names, else null, and ours serves her. **The entries come
 * first** (coordinator's review of PLAN M58-4, 2026-12-01): a patient abroad paired with a clinic at
 * home keeps her own country's operator, and the listing's country stands only where the entries
 * settle none and her clinics' sites name one country.
 */
export function phoneCountry(
  verified: readonly OperatorEntry[],
  listingCountries: readonly string[] = [],
): string | null {
  const countries = new Set(verified.filter(relayed).map((entry) => entry.area.country));
  if (countries.size === 1) return [...countries][0] as string;
  // Her clinics' sites in two countries settle none either (review of PR 704).
  const listed = new Set(listingCountries);
  return listed.size === 1 ? ([...listed][0] as string) : null;
}

/** The operators this phone uses in its country: local bodies first, then national, by id. */
export function ownOperators(
  verified: readonly OperatorEntry[],
  country: string | null,
): readonly OperatorEntry[] {
  if (country === null) return [];
  const rank = (entry: OperatorEntry) => (entry.kind === 'local' ? 0 : 1);
  return verified
    .filter((entry) => relayed(entry) && entry.area.country === country)
    .sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Where this phone listens, and what its record says about it. */
export interface Listening {
  /** The home relay, its only one: the first own operator's, or ours. */
  readonly home: string;
  /** The ids its signed record names, the home's first; empty while it listens at ours. */
  readonly operators: readonly string[];
  /**
   * The relays it may dial through, each given its pass and never picked as home (ADR-15 §9's
   * dial-only relays): the other verified operators' relays, and ours when it is not the home, for
   * a peer whose record names no operator.
   */
  readonly dialOnly: readonly string[];
  /**
   * Other relays it may home on after `home`, when `home` stops answering: a clinic's desk homes
   * on its site's relay and keeps ours here, the clinic's allowance on it (ADR-38 §4; PLAN M58-4
   * (c)). Absent for a phone, which homes on one.
   */
  readonly alsoHome?: readonly string[];
}

export function listening(options: {
  /** Our relay, as `endpoint.ts` names it. */
  readonly ours: string;
  /** The entries the release carries, verified: where it may listen, and its country's. */
  readonly verified: readonly OperatorEntry[];
  readonly country: string | null;
  /**
   * Entries that arrived beside peers' records, verified the same way (PLAN M58-6): relays it may
   * dial through to reach those peers, never a home, so a peer cannot move where it listens.
   */
  readonly heard?: readonly OperatorEntry[];
  /**
   * The sites of the listings her pairings kept, verified (PLAN M58-4): relays to dial those
   * clinics through, each named with its pin, never a home.
   */
  readonly sites?: readonly OperatorEntry[];
  /**
   * The release's table (PLAN M58-6): where her country keeps ours as the **last resort**, a phone
   * homed at its operator's relay keeps ours as a second home, which iroh moves to only while the
   * operator's relay does not answer and leaves as soon as it does (`alsoHome`; the first home is
   * the preferred one). Absent or `bootstrap`, it keeps none.
   */
  readonly modes?: CountryModes;
}): Listening {
  const own = ownOperators(options.verified, options.country);
  const home = own.length === 0 ? options.ours : (own[0] as OperatorEntry).relay!.url;
  const lastResort =
    home !== options.ours && countryMode(options.modes ?? {}, options.country) === 'last-resort';
  const operators = own
    .filter((entry) => entry.relay!.url === home)
    .map((entry) => entry.id)
    .slice(0, 8);
  const dialOnly: string[] = [];
  for (const url of [
    ...options.verified.filter(relayed).map((entry) => entry.relay.url),
    ...(options.heard ?? []).filter(relayed).map((entry) => entry.relay.url),
    ...(options.sites ?? []).map(siteRelayUrl),
    options.ours,
  ]) {
    if (url === null || url === home || dialOnly.includes(url)) continue;
    if (lastResort && url === options.ours) continue;
    dialOnly.push(url);
  }
  return lastResort
    ? { home, operators, dialOnly, alsoHome: [options.ours] }
    : { home, operators, dialOnly };
}

/**
 * The relays a dial to her goes through, in order, after her known addresses. **Empty means do not
 * dial her** (review of #697): she listens at an operator this phone holds no verified entry for,
 * and her country keeps ours out. A dial naming no relay would go through this phone's own home,
 * which is not where she listens, so the caller skips the dial and the mailbox carries the rows.
 */
export function dialRelays(options: {
  readonly ours: string;
  /** Her record's `operators`, or undefined when it names none. */
  readonly hers: readonly string[] | undefined;
  readonly verified: readonly OperatorEntry[];
  readonly modes: CountryModes;
}): readonly string[] {
  if (options.hers === undefined || options.hers.length === 0) return [options.ours];
  const byId = new Map(options.verified.filter(relayed).map((entry) => [entry.id, entry]));
  const out: string[] = [];
  let country: string | null = null;
  for (const id of options.hers) {
    const entry = byId.get(id);
    if (entry === undefined) continue;
    country ??= entry.area.country;
    if (!out.includes(entry.relay.url)) out.push(entry.relay.url);
  }
  if (countryMode(options.modes, country) === 'last-resort' && !out.includes(options.ours)) {
    out.push(options.ours);
  }
  return out;
}

/**
 * **The relays a dial to a clinic goes through first** (ADR-38 §4; PLAN M58-4): the sites of her
 * listing whose desk is the endpoint being dialled, or whose id her signed record names, each named
 * with its pin. Pass only the sites of that clinic's own listing (`siteEntriesOf` over a listing
 * that verified): a site is a way to that clinic and to nobody else.
 */
export function siteRelays(options: {
  readonly sites: readonly OperatorEntry[] | undefined;
  /** Her record's `operators`, or undefined when it names none. */
  readonly hers: readonly string[] | undefined;
  /** The endpoint id being dialled, lowercase hex. */
  readonly endpointId: string;
}): readonly string[] {
  const out: string[] = [];
  for (const site of options.sites ?? []) {
    const named = options.hers?.includes(site.id) === true;
    if (!named && site.relay?.deskEndpoint !== options.endpointId) continue;
    const url = siteRelayUrl(site);
    if (url !== null && !out.includes(url)) out.push(url);
  }
  return out;
}
