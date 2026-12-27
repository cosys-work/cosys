/** Where the clip was filmed, as a camera writes it: what the stripper removes. */
export declare const FILMED_AT = "+27.7172+085.3240/";
/** An MP4 of `durationMs`, 640 by 360, h264, carrying `FILMED_AT` and a creation time. */
export declare function taggedMp4(durationMs?: number): Uint8Array;
/** Whether `needle` occurs in `bytes`. */
export declare function contains(bytes: Uint8Array, needle: string): boolean;
