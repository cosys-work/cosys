/**
 * An address without the slashes at its end, in one pass. A pattern such as `/\/+$/` takes time that
 * grows with the square of a long run of slashes.
 */
export function withoutEndSlashes(address: string): string {
  let end = address.length;
  while (address[end - 1] === '/') end -= 1;
  return address.slice(0, end);
}
