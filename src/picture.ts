import { indexedImage } from './assets.ts';

// PICTURE entries are packed IFF PBM images with optional ByteRun1 rows.
export function readPicture(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = (at: number) => String.fromCharCode(...data.subarray(at, at + 4));
  const fail = () => { throw new Error('Neplatný obrázek IFF PBM.'); };
  if (data.length < 12 || tag(0) !== 'FORM' || tag(8) !== 'PBM ') fail();
  const end = view.getUint32(4) + 8;
  if (end > data.length) fail();
  let width = 0, height = 0, compression = 0;
  let body: Uint8Array | undefined, colors: Uint8Array | undefined;
  for (let at = 12; at + 8 <= end;) {
    const name = tag(at), length = view.getUint32(at + 4);
    const start = at + 8;
    if (start + length > end) fail();
    if (name === 'BMHD' && length >= 20) {
      width = view.getUint16(start); height = view.getUint16(start + 2);
      compression = data[start + 10];
    } else if (name === 'CMAP') colors = data.subarray(start, start + length);
    else if (name === 'BODY') body = data.subarray(start, start + length);
    at = start + length + (length & 1);
  }
  if (!body || !colors || colors.length > 768 || !width || !height || width > 1024 || height > 1024 || compression > 1) {
    return fail();
  }
  const stride = (width + 1) & ~1;
  const rows = new Uint8Array(stride * height);
  if (!compression) {
    if (body.length < rows.length) return fail();
    rows.set(body.subarray(0, rows.length));
  } else {
    let i = 0, j = 0;
    while (j < rows.length) {
      if (i >= body.length) return fail();
      const control = body[i++];
      if (control === 128) continue;
      const length = control < 128 ? control + 1 : 257 - control;
      if (j + length > rows.length || i + (control < 128 ? length : 1) > body.length) return fail();
      if (control < 128) { rows.set(body.subarray(i, i + length), j); i += length; }
      else rows.fill(body[i++], j, j + length);
      j += length;
    }
  }
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) pixels.set(rows.subarray(y * stride, y * stride + width), y * width);
  const palette = new Uint8Array(768);
  palette.set(colors);
  return { image: indexedImage(pixels, width, height, 1, false, 'PICTURE'), palette };
}
