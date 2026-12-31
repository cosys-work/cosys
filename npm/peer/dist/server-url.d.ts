/**
 * A server's address without the slashes at its end, so a path can follow it.
 *
 * A loop and not `/\/+$/`: on a long run of slashes with something after it, that expression takes
 * time that grows with the square of the run.
 */
export declare function withoutTrailingSlashes(url: string): string;
