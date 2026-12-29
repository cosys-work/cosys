import { describe, expect, it } from 'vitest';

import type { OperatorEntry } from '../src/operator-directory.ts';
import type { CountryMode } from '../src/relay-order.ts';
import {
  countryMode,
  dialRelays,
  listening,
  ownOperators,
  phoneCountry,
  siteRelays,
} from '../src/relay-order.ts';

/** The order of hosts and ours per country (ADR-38 §5, call O2; PLAN M58-6), on invented operators. */
const OURS = 'https://relay.ours.localhost';

function operator(
  id: string,
  kind: 'national' | 'local' | 'site',
  country: string,
  url: string | null,
): OperatorEntry {
  return {
    version: 1,
    id,
    name: `Example operator ${id}`,
    kind,
    area: { country, subdivision: kind === 'local' ? `${country}-P3` : null },
    contact: 'operations@example.org',
    relay: url === null ? null : { url, certPin: null, deskEndpoint: null },
    mailbox: null,
    models: null,
    issuedAt: '2026-11-01T00:00:00Z',
    expiresAt: '2027-11-01T00:00:00Z',
  } as OperatorEntry;
}

const npNational = operator('np-national', 'national', 'NP', 'https://relay.np.localhost');
const npLocal = operator('np-local', 'local', 'NP', 'https://relay.np-p3.localhost');
const inNational = operator('in-national', 'national', 'IN', 'https://relay.in.localhost');
const npSite = operator('np-site', 'site', 'NP', 'https://127.0.0.1:7843');
const npNoRelay = operator('np-mailbox-only', 'national', 'NP', null);
/** A clinic's site with its pin and its desk (PLAN M58-4). */
const PIN = 'A'.repeat(43) + '=';
const DESK = 'cd'.repeat(32);
const pinnedSite = {
  ...operator('np-clinic-site', 'site', 'NP', null),
  relay: { url: 'https://127.0.0.1:7843', certPin: PIN, deskEndpoint: DESK },
} as OperatorEntry;
const SITE_URL = `https://127.0.0.1:7843#pin=${PIN}`;

describe('a phone’s country and its own operators', () => {
  it('takes the one country her entries name, else her clinic’s, else none', () => {
    expect(phoneCountry([npNational, inNational], ['IN'])).toBe('IN');
    // A patient abroad paired with a clinic at home keeps her own country (PLAN M58-4).
    expect(phoneCountry([inNational], ['NP'])).toBe('IN');
    expect(phoneCountry([], ['NP'])).toBe('NP');
    expect(phoneCountry([], ['NP', 'NP'])).toBe('NP');
    // Her clinics' sites in two countries settle none (review of PR 704).
    expect(phoneCountry([], ['NP', 'IN'])).toBeNull();
    expect(phoneCountry([npNational, npLocal])).toBe('NP');
    expect(phoneCountry([npNational, inNational])).toBeNull();
    expect(phoneCountry([])).toBeNull();
    // A site's or a relay-less entry says nothing about where she listens.
    expect(phoneCountry([npSite, npNoRelay, inNational])).toBe('IN');
  });

  it('uses a local body before a national one, and never a site or an entry with no relay', () => {
    expect(ownOperators([npNational, npSite, npLocal, npNoRelay, inNational], 'NP')).toEqual([
      npLocal,
      npNational,
    ]);
    expect(ownOperators([npNational], null)).toEqual([]);
  });

  it('reads a country missing from the table as bootstrap', () => {
    expect(countryMode({}, 'NP')).toBe('bootstrap');
    expect(countryMode({ NP: 'last-resort' }, 'NP')).toBe('last-resort');
    expect(countryMode({ NP: 'last-resort' }, null)).toBe('bootstrap');
    // Not a key the table inherits.
    expect(countryMode({}, 'toString')).toBe('bootstrap');
  });
});

describe('where a phone listens', () => {
  it('listens at ours, naming no operator, while none is listed in her country', () => {
    expect(listening({ ours: OURS, verified: [inNational], country: 'NP' })).toEqual({
      home: OURS,
      operators: [],
      dialOnly: ['https://relay.in.localhost'],
    });
  });

  it('in bootstrap, stops listening at ours once her country has a listed operator, and dials ours only for others', () => {
    const at = listening({
      ours: OURS,
      verified: [npNational, npLocal, inNational],
      country: 'NP',
    });
    expect(at.home).toBe('https://relay.np-p3.localhost');
    expect(at.operators).toEqual(['np-local']);
    expect(at.dialOnly).toEqual(['https://relay.np.localhost', 'https://relay.in.localhost', OURS]);
  });

  it('has one home in bootstrap, so her record never names a relay she is not at (review of #697)', () => {
    const cases: readonly (Readonly<Record<string, CountryMode>> | undefined)[] = [
      undefined,
      {},
      { NP: 'bootstrap' },
      { IN: 'last-resort' },
    ];
    for (const modes of cases)
      expect(listening({ ours: OURS, verified: [npNational], country: 'NP', modes })).toEqual({
        home: 'https://relay.np.localhost',
        operators: ['np-national'],
        dialOnly: [OURS],
      });
  });

  it('in last resort, keeps ours as a second home for while her operator does not answer (PLAN M58-6)', () => {
    // iroh keeps the first home whenever it answers; ours stands in only while it does not. Her
    // record still names her operator: a dialler appends ours for a last-resort country
    // (`dialRelays`), so she is reached at either.
    const at = listening({
      ours: OURS,
      verified: [npNational, inNational],
      country: 'NP',
      modes: { NP: 'last-resort' },
    });
    expect(at).toEqual({
      home: 'https://relay.np.localhost',
      operators: ['np-national'],
      dialOnly: ['https://relay.in.localhost'],
      alsoHome: [OURS],
    });
    expect(
      dialRelays({
        ours: OURS,
        hers: at.operators,
        verified: [npNational],
        modes: { NP: 'last-resort' },
      }),
    ).toEqual(['https://relay.np.localhost', OURS]);
    // With no operator of her own, ours is the home, and nothing more.
    expect(
      listening({
        ours: OURS,
        verified: [inNational],
        country: 'NP',
        modes: { NP: 'last-resort' },
      }),
    ).toEqual({
      home: OURS,
      operators: [],
      dialOnly: ['https://relay.in.localhost'],
    });
  });

  it('dials through what peers’ records brought, but never homes there or takes its country from it', () => {
    const at = listening({
      ours: OURS,
      verified: [npNational],
      country: 'NP',
      heard: [inNational, npSite],
    });
    expect(at.home).toBe('https://relay.np.localhost');
    expect(at.dialOnly).toEqual(['https://relay.in.localhost', OURS]);
    // Heard alone, an entry is no home: she listens at ours.
    expect(listening({ ours: OURS, verified: [], country: null, heard: [npNational] }).home).toBe(
      OURS,
    );
  });

  it('dials a clinic’s site by its pin, never homes there, and leaves an unpinned one out (PLAN M58-4)', () => {
    const at = listening({ ours: OURS, verified: [], country: 'NP', sites: [pinnedSite, npSite] });
    expect(at).toEqual({ home: OURS, operators: [], dialOnly: [SITE_URL] });
    const own = listening({
      ours: OURS,
      verified: [npNational],
      country: 'NP',
      sites: [pinnedSite],
    });
    expect(own.home).toBe('https://relay.np.localhost');
    expect(own.dialOnly).toEqual([SITE_URL, OURS]);
  });

  it('names every own operator that shares the home relay, and none that does not', () => {
    const renamed = operator('np-local-2', 'local', 'NP', 'https://relay.np-p3.localhost');
    const at = listening({
      ours: OURS,
      verified: [npLocal, renamed, npNational],
      country: 'NP',
    });
    expect(at.operators).toEqual(['np-local', 'np-local-2']);
  });
});

describe('which relays a dial goes through', () => {
  it('goes through ours to a peer whose record names no operator', () => {
    expect(dialRelays({ ours: OURS, hers: undefined, verified: [npNational], modes: {} })).toEqual([
      OURS,
    ]);
  });

  it('goes through her operators’ relays as this phone verified them, never ours in bootstrap', () => {
    expect(
      dialRelays({
        ours: OURS,
        hers: ['np-local', 'np-national'],
        verified: [npNational, npLocal],
        modes: {},
      }),
    ).toEqual(['https://relay.np-p3.localhost', 'https://relay.np.localhost']);
  });

  it('keeps ours last for a peer in a last-resort country', () => {
    expect(
      dialRelays({
        ours: OURS,
        hers: ['np-national'],
        verified: [npNational],
        modes: { NP: 'last-resort' },
      }),
    ).toEqual(['https://relay.np.localhost', OURS]);
  });

  it('names no host for an id this phone holds no verified entry for, nor for a site', () => {
    // Her record is hers to sign, but the hosts are only those this phone verified.
    expect(
      dialRelays({ ours: OURS, hers: ['np-unknown', 'np-site'], verified: [npSite], modes: {} }),
    ).toEqual([]);
  });
});

describe('a clinic’s own relay at its site (PLAN M58-4)', () => {
  it('is the way to that clinic’s desk, or to the site her record names, and to nobody else', () => {
    expect(siteRelays({ sites: [pinnedSite], hers: undefined, endpointId: DESK })).toEqual([
      SITE_URL,
    ]);
    expect(
      siteRelays({ sites: [pinnedSite], hers: ['np-clinic-site'], endpointId: 'ef'.repeat(32) }),
    ).toEqual([SITE_URL]);
    expect(siteRelays({ sites: [pinnedSite], hers: [], endpointId: 'ef'.repeat(32) })).toEqual([]);
    expect(siteRelays({ sites: undefined, hers: undefined, endpointId: DESK })).toEqual([]);
    // A site with no pin is no way at all: its certificate is under no root.
    expect(siteRelays({ sites: [npSite], hers: ['np-site'], endpointId: DESK })).toEqual([]);
  });
});
