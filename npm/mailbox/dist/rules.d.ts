/**
 * The rules a mailbox enforces about itself. CouchDB runs them on every write, so they hold whatever
 * a client does. The roles come from the token (`tokens.ts`): `deposit` or `collect`, for one database,
 * and `dep-<key>` for the one sender the holder may write as.
 *
 * @module
 */
/**
 * How far a frame's date may sit from the server's clock, either way, and how long a frame is kept:
 * a twelfth of a Julian year, 30.4375 days. The depositor writes the date, so it is bounded: a frame
 * dated in the past would be swept at once, and one dated in the future never. The window is wide
 * because a phone's clock can be badly wrong and its mail should still land.
 */
export declare const FRAME_WINDOW_MS: number;
/** The function, as source, because that is how CouchDB takes it. */
export declare const VALIDATE_DOC_UPDATE: string;
/** The rules as the document CouchDB keeps them in. */
export declare const DESIGN_DOCUMENT: {
    readonly _id: string;
    readonly validate_doc_update: string;
};
