import { siteRelayUrl } from './operator-directory.js';
import { poolDial, poolHomes } from './relay-pool.js';
export function countryMode(modes, country) {
    if (country === null)
        return 'bootstrap';
    return Object.hasOwn(modes, country) ? modes[country] : 'bootstrap';
}
/** An entry whose relay a phone may listen at or dial through: national or local, with a relay. */
function relayed(entry) {
    return entry.kind !== 'site' && entry.relay !== null;
}
/**
 * This phone's country (ADR-38 §5): the one her verified operators' entries name when they name only
 * one, else the one her clinic's listing names, else null, and ours serves her. **The entries come
 * first** (coordinator's review of PLAN M58-4, 2026-12-01): a patient abroad paired with a clinic at
 * home keeps her own country's operator, and the listing's country stands only where the entries
 * settle none and her clinics' sites name one country.
 */
export function phoneCountry(verified, listingCountries = []) {
    const countries = new Set(verified.filter(relayed).map((entry) => entry.area.country));
    if (countries.size === 1)
        return [...countries][0];
    // Her clinics' sites in two countries settle none either (review of PR 704).
    const listed = new Set(listingCountries);
    return listed.size === 1 ? [...listed][0] : null;
}
/** The operators this phone uses in its country: local bodies first, then national, by id. */
export function ownOperators(verified, country) {
    if (country === null)
        return [];
    const rank = (entry) => (entry.kind === 'local' ? 0 : 1);
    return verified
        .filter((entry) => relayed(entry) && entry.area.country === country)
        .sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
/** Every relay of ours, or null while there is one, or none. */
function poolOf(ours, { others, endpointId }) {
    if (ours === '' || endpointId === undefined || others === undefined || others.length === 0)
        return null;
    return [{ url: ours }, ...others];
}
export function listening(options) {
    const own = ownOperators(options.verified, options.country);
    const several = poolOf(options.ours, options);
    const mine = several === null ? [options.ours] : poolHomes(several, options.endpointId);
    const all = several === null ? [options.ours] : several.map((relay) => relay.url);
    const atOperator = own.length > 0;
    const home = atOperator ? own[0].relay.url : mine[0];
    const lastResort = atOperator && countryMode(options.modes ?? {}, options.country) === 'last-resort';
    // Ours it may move to while its home is silent: its second, or both under *last resort*.
    // After those, a paired person's device: only when no relay the release lists answers.
    const offered = options.offered ?? [];
    const alsoHome = [
        ...(atOperator ? (lastResort ? mine : []) : mine.slice(1)).filter((url) => url !== home),
        ...offered,
    ];
    const operators = own
        .filter((entry) => entry.relay.url === home)
        .map((entry) => entry.id)
        .slice(0, 8);
    const dialOnly = [];
    for (const url of [
        ...options.verified.filter(relayed).map((entry) => entry.relay.url),
        ...(options.heard ?? []).filter(relayed).map((entry) => entry.relay.url),
        ...(options.sites ?? []).map(siteRelayUrl),
        ...all,
    ]) {
        if (url === null || url === home || dialOnly.includes(url) || alsoHome.includes(url))
            continue;
        dialOnly.push(url);
    }
    return {
        home,
        operators,
        dialOnly,
        ...(alsoHome.length === 0 ? {} : { alsoHome }),
        ...(several === null ? {} : { pool: { homes: mine, all } }),
        ...(offered.length === 0 ? {} : { offered }),
    };
}
/**
 * The relays a dial to her goes through, in order, after her known addresses. **Empty means do not
 * dial her** (review of #697): she listens at an operator this phone holds no verified entry for,
 * and her country keeps ours out. A dial naming no relay would go through this phone's own home,
 * which is not where she listens, so the caller skips the dial and the mailbox carries the rows.
 */
export function dialRelays(options) {
    return [...listedRelays(options), ...(options.offered ?? [])];
}
function listedRelays(options) {
    // Ours, where she is: her own places among several, worked out from her endpoint id.
    const several = poolOf(options.ours, options);
    const ours = several === null ? [options.ours] : poolDial(several, options.endpointId);
    if (options.hers === undefined || options.hers.length === 0)
        return ours;
    const byId = new Map(options.verified.filter(relayed).map((entry) => [entry.id, entry]));
    const out = [];
    let country = null;
    for (const id of options.hers) {
        const entry = byId.get(id);
        if (entry === undefined)
            continue;
        country ??= entry.area.country;
        if (!out.includes(entry.relay.url))
            out.push(entry.relay.url);
    }
    if (countryMode(options.modes, country) === 'last-resort') {
        out.push(...ours.filter((url) => !out.includes(url)));
    }
    return out;
}
/**
 * **The relays a dial to a clinic goes through first** (ADR-38 §4; PLAN M58-4): the sites of her
 * listing whose desk is the endpoint being dialled, or whose id her signed record names, each named
 * with its pin. Pass only the sites of that clinic's own listing (`siteEntriesOf` over a listing
 * that verified): a site is a way to that clinic and to nobody else.
 */
export function siteRelays(options) {
    const out = [];
    for (const site of options.sites ?? []) {
        const named = options.hers?.includes(site.id) === true;
        if (!named && site.relay?.deskEndpoint !== options.endpointId)
            continue;
        const url = siteRelayUrl(site);
        if (url !== null && !out.includes(url))
            out.push(url);
    }
    return out;
}
