export function decodeUtf8({
  bytes,
  bom,
}: {
  bytes: Uint8Array;
  bom: 'preserve' | 'strip';
}): string {
  return new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: bom === 'preserve',
  }).decode(bytes);
}
