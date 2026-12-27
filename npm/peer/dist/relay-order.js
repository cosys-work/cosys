import { siteRelayUrl } from './operator-directory.js';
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
export function listening(options) {
    const own = ownOperators(options.verified, options.country);
    const home = own.length === 0 ? options.ours : own[0].relay.url;
    const lastResort = home !== options.ours && countryMode(options.modes ?? {}, options.country) === 'last-resort';
    const operators = own
        .filter((entry) => entry.relay.url === home)
        .map((entry) => entry.id)
        .slice(0, 8);
    const dialOnly = [];
    for (const url of [
        ...options.verified.filter(relayed).map((entry) => entry.relay.url),
        ...(options.heard ?? []).filter(relayed).map((entry) => entry.relay.url),
        ...(options.sites ?? []).map(siteRelayUrl),
        options.ours,
    ]) {
        if (url === null || url === home || dialOnly.includes(url))
            continue;
        if (lastResort && url === options.ours)
            continue;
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
export function dialRelays(options) {
    if (options.hers === undefined || options.hers.length === 0)
        return [options.ours];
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
