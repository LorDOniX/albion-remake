"""Turn the Czech DOS normal bitmap font into a scalable browser font (stdlib only)."""
import os
import re
import struct
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
def find_file(rel: str) -> Path:
    candidates = [
        ROOT / rel,
        ROOT.parent / 'albion-deploy' / rel,
    ]
    if env := os.environ.get('ALBION_DATA'):
        candidates.insert(0, Path(env) / rel.removeprefix('original-game-czech-language/'))
    for path in candidates:
        if path.is_file():
            return path
    raise FileNotFoundError(f'Missing {rel}; checked {", ".join(str(p) for p in candidates)}')

archive = find_file('original-game-czech-language/XLDLIBS/FONTS0.XLD').read_bytes()
assert archive[:8] == b'XLD0I\0\x02\0'
size, = struct.unpack_from('<I', archive, 8)
bitmap = archive[16:16 + size]
source = find_file('original-source-code/MS-DOS/051195/ALBION/SRC/UI/FONT.C').read_text(encoding='latin1')
widths = list(map(int, re.findall(r'\d+', re.sub(r'/\*.*?\*/', '',
    source.split('Normal_width_table[] = {', 1)[1].split('}', 1)[0], flags=re.S))))
characters = (dict(zip('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890', range(1, 63))) |
    dict(zip('.:,;\'”"?!/()#%&*+-=><♂♀', [70,71,72,73,74,76,76,77,78,79,80,81,82,83,85,84,86,87,88,89,90,92,93])) |
    dict(zip('éáäóúůýí', [94,95,96,104,105,106,107,108])) |
    {' ': 0, '·': 70, '\u00a0': 0, '„': 76, '“': 76, '’': 74, '‘': 74, '–': 87, '—': 87, '×': 24})

U = 128
ASC, DESC = 7 * U, -2 * U

def pack(fmt, *values):
    return struct.pack('>' + fmt, *values)

def align(data):
    return data + bytes(-len(data) % 4)

def checksum(data):
    return sum(value for value, in struct.iter_unpack('>I', align(data))) & 0xffffffff

def glyph(rows, mark):
    # Encode one clockwise contour per run of ink pixels.
    points, ends = [], []

    def rectangle(left, bottom, right, top):
        points.extend(((left, bottom), (left, top), (right, top), (right, bottom)))
        ends.append(len(points) - 1)

    for y, row in enumerate(rows):
        for run in re.finditer(b'[^\0]+', row):
            left, right = run.start() * U, run.end() * U
            top, bottom = (7 - y) * U, (6 - y) * U
            rectangle(left, bottom, right, top)
    if not points:
        return b'', (0, 0, 0, 0)
    if mark:
        center = (min(x for x, _ in points) + max(x for x, _ in points)) // 2
        bottom = max(y for _, y in points) + U // 2
        middle = bottom + 3 * U // 4
        top = bottom + 3 * U // 2
        if mark == '\u030c':  # Caron
            rectangle(center - U // 2, bottom, center + U // 2, middle)
            for x in (center - 3 * U // 2, center + U // 2):
                rectangle(x, middle, x + U, top)
        elif mark == '\u0301':  # Acute: narrow enough to fit above I without crossing its advance.
            rectangle(center - 3 * U // 4, bottom, center + U // 4, middle)
            rectangle(center, middle, center + 3 * U // 4, top)
        elif mark == '\u0308':  # Diaeresis
            for x in (center - 3 * U // 2, center + U // 2):
                rectangle(x, middle, x + U, top)
        elif mark == '\u030a':  # Ring
            left, right = center - U, center + U
            edge = U // 2
            rectangle(left, bottom, right, bottom + edge)
            rectangle(left, top - edge, right, top)
            rectangle(left, bottom + edge, left + edge, top - edge)
            rectangle(right - edge, bottom + edge, right, top - edge)
    x, y = zip(*points)
    deltas = lambda coords: pack(f'{len(coords)}h', *(b - a for a, b in zip((0, *coords), coords)))
    return (pack('5h', len(ends), min(x), min(y), max(x), max(y)) + pack(f'{len(ends)}H', *ends) +
        pack('H', 0) + b'\x01' * len(points) + deltas(x) + deltas(y), (min(x), max(x), max(y), len(points)))

rows_for = lambda index: [bitmap[(index - 1) * 64 + y * 8:(index - 1) * 64 + (y + 1) * 8] for y in range(8)]
glyphs = {'\0': ([], 4 * U, None)}
for character, index in characters.items():
    rows = rows_for(index) if index else []
    width = widths[index] if 0 < index < len(widths) else max((len(row.rstrip(b'\0')) for row in rows), default=2)
    glyphs[character] = rows, (width + 1) * U, None

# Add marks above the complete DOS capitals and German umlauts without shifting the letter or changing its advance.
for character in 'ÁÉÍÓÚÝŮÄÖÜöü':
    base, mark = unicodedata.normalize('NFD', character)
    rows, advance, _ = glyphs[base]
    glyphs[character] = rows, advance, mark

# Use the original letter shapes with a distinct, centered caron. The lowercase
# ď and ť use the Czech side mark, while their capitals take the centered caron.
for character in 'čďěňřšťžČĎĚŇŘŠŤŽ':
    base, mark = unicodedata.normalize('NFD', character)
    rows, advance, _ = glyphs[base]
    if character == 'ť':
        glyphs[character] = rows_for(102), 5 * U, None
    elif character == 'ď':
        rows = rows.copy()
        rows[0] = rows[0][:5] + b'\x01\x01\0'
        rows[1] = rows[1][:5] + b'\x01\0\0'
        glyphs[character] = rows, 8 * U, None
    else:
        glyphs[character] = rows, advance, mark

mapping = sorted((ord(char), index) for index, char in enumerate(glyphs) if index) + [(0xffff, 0)]
n = len(mapping)
search = 2 ** (n.bit_length() - 1)
words = ([code for code, _ in mapping] + [0] + [code for code, _ in mapping] +
    [(index - code) & 0xffff for code, index in mapping] + [0] * n)
cmap = pack('4H', 0, 1, 3, 1) + pack('I', 12) + pack('7H', 4, 16 + 8*n, 0, 2*n,
    2*search, search.bit_length() - 1, 2*(n-search)) + pack(f'{len(words)}H', *words)


def build_font(family, monospaced=False):
    data, locations, metrics = b'', [], b''
    max_points = max_right = max_advance = max_top = 0
    min_left = min_right_bearing = 0
    for rows, advance, mark in glyphs.values():
        encoded, (left, right, top, points) = glyph(rows, mark)
        locations.append(len(data))
        data += align(encoded)
        if monospaced:
            advance = 8 * U
        metrics += pack('Hh', advance, left)
        max_points, max_top = max(max_points, points), max(max_top, top)
        max_right, max_advance = max(max_right, right), max(max_advance, advance)
        min_left, min_right_bearing = min(min_left, left), min(min_right_bearing, advance - right)

    names = [(1, family), (2, 'Regular'), (4, family), (6, family.replace(' ', ''))]
    name_records, name_strings = b'', b''
    for kind, name in names:
        encoded = name.encode('utf-16-be')
        name_records += pack('6H', 3, 1, 0x409, kind, len(encoded), len(name_strings))
        name_strings += encoded

    tables = {
        'OS/2': pack('Hh3H', 0, 5*U, 400, 5, 0) + bytes(32) + pack('4I4s3H3h2H',
            1, 0, 0, 0, b'ALBN', 64, 32, max(mapping[-2][0], 255), ASC, DESC, 0, max_top, -DESC),
        'cmap': cmap, 'glyf': data, 'hmtx': metrics,
        'head': pack('4I 2H 2Q 4h 3H 2h', 0x10000, 0x10000, 0, 0x5f0f3cf5, 3, 9*U,
            2082844800, 2082844800, min_left, -U, max_right, max_top, 0, 8, 2, 1, 0),
        'hhea': pack('I3hH11hH', 0x10000, ASC, DESC, 0, max_advance, min_left, min_right_bearing, max_right,
            1, 0, 0, 0, 0, 0, 0, 0, len(glyphs)),
        'loca': pack(f'{len(locations)+1}I', *locations, len(data)),
        'maxp': pack('I14H', 0x10000, len(glyphs), max_points, max_points // 4, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0),
        'name': pack('3H', 0, len(names), 6 + len(name_records)) + name_records + name_strings,
        'post': pack('IIhhIIIII', 0x30000, 0, 0, U, int(monospaced), 0, 0, 0, 0),
    }
    count = len(tables)
    power = 2 ** (count.bit_length() - 1)
    font = pack('I4H', 0x10000, count, 16*power, power.bit_length() - 1, 16*(count-power))
    offset, body, head = 12 + count * 16, b'', 0
    for tag, table in sorted(tables.items()):
        start = offset + len(body)
        font += pack('4s3I', tag.encode('ascii'), checksum(table), start, len(table))
        body += align(table)
        if tag == 'head':
            head = start
    font = bytearray(font + body)
    struct.pack_into('>I', font, head + 8, (0xb1b0afba - checksum(font)) & 0xffffffff)
    return font


out_dir = ROOT / 'fonts'
out_dir.mkdir(exist_ok=True)
(out_dir / 'albion-dos.ttf').write_bytes(build_font('Albion DOS'))
(out_dir / 'albion-dos-mono.ttf').write_bytes(build_font('Albion DOS Mono', monospaced=True))
print(f'Wrote {out_dir / "albion-dos.ttf"} and {out_dir / "albion-dos-mono.ttf"} ({len(glyphs)} glyphs)')
