"""Disassembles every module of 3DM.LIB into <out>/<module>.asm with function labels and fixup targets.

Usage: python3 tools/3dm/disasm.py original-source-code/MS-DOS/051195/3DM.LIB <out-dir>
Needs clang (i386 ELF assembler) and objdump (llvm) on the PATH.
"""
import os
import re
import subprocess
import sys

from omf import parse, target_name


def disassemble(module, out):
    for si, seg in enumerate(module['segs']):
        if not seg or seg['name'] != '_TEXT' or not seg['size']:
            continue
        name = module['name']
        code = bytes(module['data'][si])
        open(os.path.join(out, name + '.bin'), 'wb').write(code)
        # Labels at the public symbols, the code itself included between them.
        pubs = sorted((off, n) for n, s, off in module['pub'] if s == si)
        lines, last = ['.text', '.code32'], 0
        for off, n in pubs + [(len(code), None)]:
            if off > last:
                lines.append(f'.incbin "{name}.bin", {last}, {off - last}')
            if n:
                lines.append(n.replace('$', '_') + ':')
            last = off
        open(os.path.join(out, name + '.s'), 'w').write('\n'.join(lines) + '\n')
        subprocess.run(['clang', '-target', 'i386-pc-linux-gnu', '-c', name + '.s', '-o', name + '.o'], cwd=out, check=True)
        listing = subprocess.run(['objdump', '-d', '--no-show-raw-insn', '-M', 'intel', name + '.o'],
                                 cwd=out, capture_output=True, text=True, check=True).stdout
        # Append the fixup targets: without them every global address reads as 0.
        fixups = {f['off']: target_name(module, f) for f in module['fix'] if f['seg'] == si}
        rows = []
        for line in listing.splitlines():
            m = re.match(r'\s*([0-9a-f]+):\s*(.*)', line)
            rows.append((int(m.group(1), 16), m.group(2)) if m else (None, line))
        addresses = [a for a, _ in rows if a is not None] + [len(code)]
        result, n = [], 0
        for address, text in rows:
            if address is None:
                result.append(text)
                continue
            following = addresses[n + 1]
            n += 1
            notes = [fixups[o] for o in range(address, following) if o in fixups]
            result.append(f'{address:6x}: {text}' + ('    ; -> ' + ', '.join(notes) if notes else ''))
        open(os.path.join(out, name + '.asm'), 'w').write('\n'.join(result) + '\n')
        print(name, len(result), 'lines')


if __name__ == '__main__':
    library, out = sys.argv[1], sys.argv[2]
    os.makedirs(out, exist_ok=True)
    for module in parse(library):
        disassemble(module, out)
