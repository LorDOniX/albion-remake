import { Binary } from './assets.ts';

function signed(byte: number) { return byte << 24 >> 24; }

/** Autodesk FLC, as stored in Albion's FLICS archive. A frame updates the same pixel and palette buffers. */
export class Flic {
  readonly width: number;
  readonly height: number;
  readonly frames: number;
  readonly frameMs: number;
  readonly palette = new Uint8Array(768);
  readonly pixels: Uint8Array;
  private readonly data: Binary;
  private frame = 0;

  constructor(bytes: Uint8Array, palette: Uint8Array) {
    const header = new Binary(bytes, 'FLIC');
    const size = header.u32();
    if (header.u16() !== 0xaf12 || size < 128 || size > bytes.length) header.fail('neplatná hlavička FLC');
    this.frames = header.u16();
    this.width = header.u16();
    this.height = header.u16();
    if (header.u16() !== 8 || !this.width || !this.height || this.width * this.height > 1024 * 1024 || !this.frames) {
      header.fail('neplatný formát snímku FLC');
    }
    header.skip(2);
    // SCRIPT.C converts the millisecond delay to whole 60 Hz ticks.
    this.frameMs = Math.max(1, Math.floor(header.u32() * 6 / 100)) * 1000 / 60;
    this.pixels = new Uint8Array(this.width * this.height);
    this.palette.set(palette.subarray(0, this.palette.length));
    this.data = new Binary(bytes.subarray(128, size), 'FLIC');
  }

  next(updatePalette = true) {
    // The extra ring frame reconstructs frame one from the last displayed frame.
    if (this.frame > this.frames) {
      this.data.offset = 0;
      this.readFrame(updatePalette);
      this.frame = 1;
    }
    this.readFrame(updatePalette);
    this.frame++;
  }

  private readFrame(updatePalette: boolean) {
    const data = this.data;
    for (;;) {
      const length = data.u32();
      if (length < 16) data.fail('neplatná délka snímku FLC');
      const frame = new Binary(data.bytes(length - 4), 'Snímek FLC');
      const type = frame.u16();
      if (type === 0xf100) continue; // Prefix metadata.
      if (type !== 0xf1fa) frame.fail('očekáván snímek FLC');
      const count = frame.u16();
      frame.skip(8);
      for (let i = 0; i < count; i++) {
        const size = frame.u32();
        if (size < 6) frame.fail('neplatná délka bloku FLC');
        const kind = frame.u16();
        const chunk = new Binary(frame.bytes(size - 6), 'Blok FLC');
        switch (kind) {
          case 4: if (updatePalette) this.readPalette(chunk); break;
          case 7: this.readDelta(chunk); break;
          case 13: this.pixels.fill(0); break;
          case 15: this.readRuns(chunk); break;
          case 16: {
            // Some shipped COPY chunks omit the final two pixels. Preserve those from the previous frame.
            const length = chunk.remaining === this.pixels.length - 2 ? chunk.remaining : this.pixels.length;
            this.pixels.set(chunk.bytes(length));
            break;
          }
          case 18: break; // Postage-stamp thumbnail.
          default: chunk.fail(`nepodporovaný blok FLC ${kind}`);
        }
      }
      return;
    }
  }

  private readPalette(chunk: Binary) {
    const packets = chunk.u16();
    let index = 0;
    for (let i = 0; i < packets; i++) {
      index += chunk.u8();
      const count = chunk.u8() || 256;
      if (index + count > 256) chunk.fail('barvy mimo paletu FLC');
      const colors = chunk.bytes(count * 3);
      // SCRIPT.C reserves the last 64 colors for the interface.
      if (index < 192) this.palette.set(colors.subarray(0, (192 - index) * 3), index * 3);
      index += count;
    }
  }

  private readRuns(chunk: Binary) {
    const { width, height, pixels } = this;
    for (let y = 0; y < height; y++) {
      chunk.u8(); // The row ends at its width, regardless of the obsolete packet count.
      for (let x = 0; x < width;) {
        const run = signed(chunk.u8());
        const count = Math.abs(run);
        if (!count || x + count > width) chunk.fail('běh přesahuje řádek FLC');
        const at = y * width + x;
        if (run > 0) pixels.fill(chunk.u8(), at, at + count);
        else pixels.set(chunk.bytes(count), at);
        x += count;
      }
    }
  }

  private readDelta(chunk: Binary) {
    const { width, height, pixels } = this;
    let lines = chunk.u16(), y = 0;
    while (lines > 0) {
      const opcode = chunk.u16();
      if (opcode >= 0xc000) { y += 0x10000 - opcode; continue; }
      if (y >= height) chunk.fail('změna leží mimo snímek FLC');
      if (opcode >= 0x8000) { pixels[y * width + width - 1] = opcode & 255; continue; }
      if (opcode >= 0x4000) chunk.fail('neplatný příkaz změny řádku FLC');
      let x = 0;
      for (let i = 0; i < opcode; i++) {
        x += chunk.u8();
        const run = signed(chunk.u8());
        const count = Math.abs(run) * 2;
        if (x + count > width) chunk.fail('změna přesahuje řádek FLC');
        const at = y * width + x;
        if (run < 0) {
          const a = chunk.u8(), b = chunk.u8();
          for (let k = 0; k < count; k += 2) { pixels[at + k] = a; pixels[at + k + 1] = b; }
        } else pixels.set(chunk.bytes(count), at);
        x += count;
      }
      y++;
      lines--;
    }
  }
}
