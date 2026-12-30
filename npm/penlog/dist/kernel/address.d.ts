/**
 * An address without the slashes at its end, in one pass. A pattern such as `/\/+$/` takes time that
 * grows with the square of a long run of slashes.
 */
export declare function withoutEndSlashes(address: string): string;
