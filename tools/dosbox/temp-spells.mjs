// node tools/dosbox/temp-spells.mjs SAVE.001 [SAVE.002 …]: prints the temporary spells of a DOS save (version 1.38).
// GAME.H Party_data: Light_spell at 0x12 and Temporary_spells[12 characters][3] at 0x16, each { Duration, Strength }
// as signed words; the durations are hours, MAGIC.C Update_temporary_spells counts them down in GAMETIME.C Next_hour.
// The member slots (Party_data.Member_nrs) are at 0x196, one character number (1 Tom, 2 Rainer…) per two bytes.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const MAGIC = 0x25051971;
const TYPES = ['útok', 'obrana', 'odolnost vůči magii'];

for (const file of process.argv.slice(2)) {
  const bytes = readFileSync(file);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nameLength = view.getUint16(0, true);
  const nameStart = 4;
  const name = bytes.subarray(nameStart, nameStart + nameLength).toString('latin1').replace(/\0.*$/, '');
  const magicAt = nameStart + nameLength;
  if (view.getUint32(magicAt, true) !== MAGIC) {
    console.log(`${basename(file)}: není uložená pozice Albionu`);
    continue;
  }
  const header = magicAt + 8;
  const word = offset => view.getUint16(header + offset, true);
  const signed = offset => view.getInt16(header + offset, true);
  const day = word(4), hour = word(6), minute = word(8);
  console.log(`${basename(file)} „${name}“ – den ${day}, ${hour}:${String(minute).padStart(2, '0')}, mapa ${word(10)}`);
  console.log(`  Světlo: ${signed(0x12)} h, síla ${signed(0x14)}`);
  for (let slot = 0; slot < 6; slot++) {
    const id = bytes[header + 0x196 + slot * 2];
    if (!id || id > 12) continue;
    const spells = TYPES.map((type, index) => {
      const at = 0x16 + (id - 1) * 12 + index * 4;
      return `${type} ${signed(at)} h / síla ${signed(at + 2)}`;
    });
    console.log(`  postava ${id} (pozice ${slot + 1}): ${spells.join(', ')}`);
  }
}
