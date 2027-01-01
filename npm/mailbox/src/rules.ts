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
export const FRAME_WINDOW_MS: number = (365.25 / 12) * 24 * 60 * 60 * 1000;

/** The function, as source, because that is how CouchDB takes it. */
export const VALIDATE_DOC_UPDATE: string = `function (newDoc, oldDoc, userCtx, secObj) {
  var roles = (userCtx && userCtx.roles) || [];
  function has(role) { return roles.indexOf(role) !== -1; }

  if (has('_admin')) { return; }

  // Deletion is the recipient's alone. A depositor that could delete could also erase the
  // evidence of what it deposited.
  if (newDoc._deleted) {
    if (!has('collect')) { throw ({ forbidden: 'only the recipient may remove a frame' }); }
    return;
  }

  if (!has('deposit')) { throw ({ forbidden: 'not allowed to deposit here' }); }

  // Frames never change: an editable frame is one an operator could alter before it is collected.
  if (oldDoc) { throw ({ forbidden: 'a frame cannot be changed once deposited' }); }

  // Nothing beside the frame: a field nobody bounds, or a file attached, is room without limit.
  var known = { _id: 1, _rev: 1, _revisions: 1, from: 1, frame: 1, at: 1, stamp: 1 };
  for (var field in newDoc) {
    if (!known.hasOwnProperty(field)) { throw ({ forbidden: 'a frame carries nothing else' }); }
  }
  // The service's receipt stamp (stamp.ts), bounded to its four fields and their sizes. Its
  // signature is the receiver's to check; here it is only kept from being room without limit.
  if (newDoc.stamp !== undefined) {
    var stamp = newDoc.stamp;
    if (typeof stamp !== 'object' || stamp === null || Array.isArray(stamp)) { throw ({ forbidden: 'a stamp is a digest, a time, a key and a signature' }); }
    var parts = { digest: 1, at: 1, key: 1, signature: 1 };
    for (var part in stamp) {
      if (!parts.hasOwnProperty(part)) { throw ({ forbidden: 'a stamp is a digest, a time, a key and a signature' }); }
    }
    if (typeof stamp.digest !== 'string' || !/^[0-9a-f]{64}$/.test(stamp.digest)) { throw ({ forbidden: 'a stamp names a digest in hex' }); }
    if (typeof stamp.key !== 'string' || !/^[0-9a-f]{64}$/.test(stamp.key)) { throw ({ forbidden: 'a stamp names its key in hex' }); }
    if (typeof stamp.signature !== 'string' || !/^[0-9a-f]{128}$/.test(stamp.signature)) { throw ({ forbidden: 'a stamp carries a signature in hex' }); }
    if (typeof stamp.at !== 'string' || stamp.at.length > 32) { throw ({ forbidden: 'a stamp is dated' }); }
  }
  if (String(newDoc._id).length > 128) { throw ({ forbidden: 'that name is too long' }); }

  if (typeof newDoc.from !== 'string' || !/^[0-9a-f]{64}$/.test(newDoc.from)) {
    throw ({ forbidden: 'a frame names its sender in hex' });
  }
  // The allowlist: the token must carry the role for the key the document claims, so a
  // depositor cannot write under someone else's name.
  if (!has('dep-' + newDoc.from)) { throw ({ forbidden: 'that sender is not on the allowlist' }); }

  if (typeof newDoc.frame !== 'string') { throw ({ forbidden: 'a frame carries sealed bytes' }); }
  // 64 KiB of container, base64: the ceiling the wire format already has (wire.ts).
  if (newDoc.frame.length > 131072) { throw ({ forbidden: 'that frame is larger than the format allows' }); }
  if (typeof newDoc.at !== 'string') { throw ({ forbidden: 'a frame is dated, for the TTL sweep' }); }
  // The sweep compares dates as strings, so a date is written one way: toISOString's, in UTC.
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{3})?Z$/.test(newDoc.at)) {
    throw ({ forbidden: 'a frame is dated in UTC, as toISOString writes it' });
  }
  var at = Date.parse(newDoc.at);
  if (isNaN(at) || Math.abs(at - new Date().getTime()) > ${FRAME_WINDOW_MS}) {
    throw ({ forbidden: 'that frame is dated too far from now' });
  }
}`;

/** The rules as the document CouchDB keeps them in. */
export const DESIGN_DOCUMENT: { readonly _id: string; readonly validate_doc_update: string } = {
  _id: '_design/mailbox',
  validate_doc_update: VALIDATE_DOC_UPDATE,
};
