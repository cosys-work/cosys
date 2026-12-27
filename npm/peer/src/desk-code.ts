/**
 * A desk's code (ADR-35 §1; PLAN M51-9): which of the clinic's computers this is and where it is on
 * the clinic's network, for a phone in the room to dial with no relay.
 *
 * `cosys-desk:1/<clinic key>/<desk endpoint id>/<ip:port>,<ip:port>`
 *
 * It sits beside the clinic's pairing code rather than inside it. The pairing code is an entry the
 * operator signed, and a phone on an earlier version refuses one with more fields than it knows, so
 * a desk address added to it would stop those phones pairing. A phone that does not know this code
 * never reads it. Nothing in it is believed: the session's handshake proves the clinic's key, so a
 * code that names a wrong endpoint fails to connect and the phone falls back to the relay.
 *
 * @module
 */

export const DESK_CODE_PREFIX = 'cosys-desk:1/';

export interface DeskCode {
  /** The clinic key, lowercase hex: which paired clinic this desk is. */
  readonly clinicKey: string;
  /** The desk's own endpoint id, lowercase hex (`irohDeskEndpointId`). */
  readonly endpointId: string;
  /** Where it is bound on the clinic's network, `ip:port` or `[ipv6]:port`. */
  readonly addresses: readonly string[];
}

const HEX_64 = /^[0-9a-f]{64}$/;
/** An IPv4 `a.b.c.d:port` or a bracketed IPv6 `[…]:port`: nothing that names a host. */
const ADDRESS = /^(?:(?:\d{1,3}\.){3}\d{1,3}|\[[0-9A-Fa-f:.]+\]):\d{1,5}$/;
/** As many addresses as a computer on one network has use for. */
export const MAX_DESK_ADDRESSES = 8;

export function encodeDeskCode(code: DeskCode): string {
  if (!HEX_64.test(code.clinicKey) || !HEX_64.test(code.endpointId)) throw new TypeError('a desk code names a clinic key and an endpoint in lowercase hex');
  const addresses = code.addresses.filter((address) => ADDRESS.test(address)).slice(0, MAX_DESK_ADDRESSES);
  return `${DESK_CODE_PREFIX}${code.clinicKey}/${code.endpointId}/${addresses.join(',')}`;
}

/** The desk code in a scanned or typed text, or null for anything else. Whitespace is ignored. */
export function decodeDeskCode(input: string): DeskCode | null {
  const trimmed = input.replace(/\s+/g, '');
  if (trimmed.slice(0, DESK_CODE_PREFIX.length).toLowerCase() !== DESK_CODE_PREFIX) return null;
  const parts = trimmed.slice(DESK_CODE_PREFIX.length).split('/');
  if (parts.length !== 3) return null;
  const [clinicKey, endpointId, list] = parts as [string, string, string];
  if (!HEX_64.test(clinicKey) || !HEX_64.test(endpointId)) return null;
  const addresses = list === '' ? [] : list.split(',');
  if (addresses.length > MAX_DESK_ADDRESSES || addresses.some((address) => !ADDRESS.test(address) || !portOk(address))) return null;
  return { clinicKey, endpointId, addresses };
}

function portOk(address: string): boolean {
  const port = Number(address.slice(address.lastIndexOf(':') + 1));
  return Number.isInteger(port) && port > 0 && port < 65536;
}
