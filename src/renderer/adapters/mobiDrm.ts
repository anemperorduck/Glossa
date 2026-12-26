/**
 * Checks PalmDOC / MOBI / AZW3 header for DRM encryption flag
 * (PalmDB record 0, offset 12, uint16 != 0).
 */
export function hasMobiDrm(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 96) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ident = String.fromCharCode(...bytes.slice(60, 68));
  if (ident !== 'BOOKMOBI' && ident !== 'TEXtREAd') {
    return false;
  }
  const numRecords = view.getUint16(76, false);
  if (numRecords < 1 || bytes.byteLength < 86) return false;
  const record0Offset = view.getUint32(78, false);
  if (record0Offset + 14 > bytes.byteLength) return false;
  const encryption = view.getUint16(record0Offset + 12, false);
  return encryption !== 0;
}
