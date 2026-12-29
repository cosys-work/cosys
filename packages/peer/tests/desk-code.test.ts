import { describe, expect, it } from 'vitest';

import { decodeDeskCode, encodeDeskCode, MAX_DESK_ADDRESSES } from '../src/desk-code.ts';

const clinicKey = 'a'.repeat(64);
const endpointId = 'b'.repeat(64);

describe("a desk's code (ADR-35 §1; PLAN M51-9)", () => {
  it('reads back what it wrote, however it was typed', () => {
    const code = encodeDeskCode({ clinicKey, endpointId, addresses: ['192.168.1.20:41234', '[fe80::1]:41234'] });
    expect(code).toBe(`cosys-desk:1/${clinicKey}/${endpointId}/192.168.1.20:41234,[fe80::1]:41234`);
    expect(decodeDeskCode(` ${code.replace('cosys-desk', 'Cosys-Desk')} \n`)).toEqual({ clinicKey, endpointId, addresses: ['192.168.1.20:41234', '[fe80::1]:41234'] });
  });

  it('carries no host names and no more addresses than a desk has use for', () => {
    const code = encodeDeskCode({ clinicKey, endpointId, addresses: ['desk.example.com:80', ...Array.from({ length: 12 }, (_, n) => `10.0.0.${n}:9`)] });
    expect(decodeDeskCode(code)?.addresses).toHaveLength(MAX_DESK_ADDRESSES);
    expect(code).not.toContain('example');
    expect(decodeDeskCode(`cosys-desk:1/${clinicKey}/${endpointId}/desk.example.com:80`)).toBeNull();
  });

  it('refuses what is not one', () => {
    expect(decodeDeskCode('tapp://clinic/1/abc')).toBeNull();
    expect(decodeDeskCode(`cosys-desk:1/${clinicKey}/${endpointId}`)).toBeNull();
    expect(decodeDeskCode(`cosys-desk:1/${clinicKey.toUpperCase()}/${endpointId}/`)).toBeNull();
    expect(decodeDeskCode(`cosys-desk:1/${clinicKey}/${endpointId}/10.0.0.1:0`)).toBeNull();
    expect(decodeDeskCode(`cosys-desk:1/${clinicKey}/${endpointId}/10.0.0.1:70000`)).toBeNull();
    expect(decodeDeskCode(`cosys-desk:1/${clinicKey}/${endpointId}/`)).toEqual({ clinicKey, endpointId, addresses: [] });
  });
});
