"""Reads a Watcom OMF library (3DM.LIB): modules with their segments, public symbols, externals and fixups."""
import struct


def _name(b, i):
    n = b[i]
    return b[i + 1:i + 1 + n].decode('latin1'), i + 1 + n


def _index(b, i):
    v = b[i]
    if v & 0x80:
        return ((v & 0x7f) << 8) | b[i + 1], i + 2
    return v, i + 1


def parse(path):
    data = open(path, 'rb').read()
    modules, cur, pos, pagesize = [], None, 0, None
    while pos < len(data):
        t = data[pos]
        ln = struct.unpack_from('<H', data, pos + 1)[0]
        body = data[pos + 3:pos + 3 + ln - 1]
        if t == 0xF0:  # library header: page size
            pagesize = ln + 3
            pos += pagesize
            continue
        if t == 0xF1:  # library end
            break
        if t == 0x80:  # THEADR
            cur = dict(name=_name(body, 0)[0], lnames=[''], segs=[None], ext=[None], pub=[], data={}, fix=[])
            modules.append(cur)
        elif t == 0x96:  # LNAMES
            i = 0
            while i < len(body):
                n, i = _name(body, i)
                cur['lnames'].append(n)
        elif t in (0x98, 0x99):  # SEGDEF
            attr, i = body[0], 1
            if (attr >> 5) == 0:
                i += 3
            size = struct.unpack_from('<I' if t == 0x99 else '<H', body, i)[0]
            i += 4 if t == 0x99 else 2
            nm, i = _index(body, i)
            cl, i = _index(body, i)
            cur['segs'].append(dict(name=cur['lnames'][nm], cls=cur['lnames'][cl], size=size))
            cur['data'][len(cur['segs']) - 1] = bytearray(size)
        elif t in (0x8C, 0xB4):  # EXTDEF
            i = 0
            while i < len(body):
                n, i = _name(body, i)
                _, i = _index(body, i)
                cur['ext'].append(n)
        elif t in (0x90, 0x91, 0xB6, 0xB7):  # PUBDEF
            _, i = _index(body, 0)
            s, i = _index(body, i)
            if s == 0:
                i += 2
            while i < len(body):
                n, i = _name(body, i)
                off = struct.unpack_from('<I' if t & 1 else '<H', body, i)[0]
                i += 4 if t & 1 else 2
                _, i = _index(body, i)
                cur['pub'].append((n, s, off))
        elif t in (0xA0, 0xA1):  # LEDATA
            s, i = _index(body, 0)
            off = struct.unpack_from('<I' if t == 0xA1 else '<H', body, i)[0]
            i += 4 if t == 0xA1 else 2
            chunk = body[i:]
            cur['data'][s][off:off + len(chunk)] = chunk
            cur['last'] = (s, off)
        elif t in (0x9C, 0x9D):  # FIXUPP for the last LEDATA
            i = 0
            while i < len(body):
                b = body[i]
                if b & 0x80 == 0:  # thread definition
                    i += 1
                    if ((b >> 2) & 7) < 4:
                        _, i = _index(body, i)
                    continue
                loc = (b << 8) | body[i + 1]
                i += 2
                fd = body[i]
                i += 1
                if not fd & 0x80 and ((fd >> 4) & 7) < 4:
                    _, i = _index(body, i)
                if fd & 0x08:
                    tgt = ('thread', fd & 3)
                else:
                    tdx, i = _index(body, i)
                    tgt = (fd & 3, tdx)
                disp = 0
                if not fd & 0x04:
                    disp = struct.unpack_from('<I' if t == 0x9D else '<H', body, i)[0]
                    i += 4 if t == 0x9D else 2
                s, base = cur['last']
                cur['fix'].append(dict(seg=s, off=base + (loc & 0x3FF), tgt=tgt, disp=disp))
        pos += 3 + ln
        if t in (0x8A, 0x8B) and pagesize:  # MODEND: modules start on page boundaries
            pos = (pos + pagesize - 1) // pagesize * pagesize
    return modules


def target_name(module, fix):
    """A readable name of what a fixup points to: a segment offset or an external symbol."""
    kind, idx = fix['tgt']
    if kind == 0:
        return module['segs'][idx]['name'] + ('+%#x' % fix['disp'])
    if kind == 2:
        return module['ext'][idx] + ('+%#x' % fix['disp'] if fix['disp'] else '')
    return str(fix['tgt'])


if __name__ == '__main__':
    import sys
    for m in parse(sys.argv[1]):
        segs = [(s['name'], s['size']) for s in m['segs'][1:]]
        print(m['name'], segs, len(m['pub']), 'publics', len(m['fix']), 'fixups')
