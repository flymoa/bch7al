"""Inspect bundled JS and native ELF alignment. Run after bundletool validate."""
import json
from pathlib import Path
import struct
import sys
from zipfile import ZipFile

expected = json.loads(Path('eas.json').read_text())['build']['production']['env']
with ZipFile(sys.argv[1]) as bundle:
    js = bundle.read('base/assets/index.android.bundle')
    if not js or expected['EXPO_PUBLIC_BCH7AL_PRIVACY_URL'].encode() not in js:
        sys.exit('Missing JS or production policy URL')
    if b'Bch7alReceiptReader' not in js:
        sys.exit('Missing local scanner')
    if b'-----BEGIN PRIVATE KEY-----' in js or b'GEMINI_API_KEY' in js:
        sys.exit('Unexpected secret material or server configuration in JS')
    abis = set()
    checked = 0
    for path in bundle.namelist():
        if not path.startswith('base/lib/') or not path.endswith('.so'):
            continue
        abi = path.split('/')[2]
        abis.add(abi)
        if abi not in ('arm64-v8a', 'x86_64'):
            continue
        data = bundle.read(path)
        if data[:6] != b'\x7fELF\x02\x01':
            sys.exit(f'Unexpected native library format in {path}')
        offset, = struct.unpack_from('<Q', data, 32)
        size, count = struct.unpack_from('<HH', data, 54)
        loads = 0
        for i in range(count):
            pos = offset + i * size
            kind, = struct.unpack_from('<I', data, pos)
            if kind == 1:
                loads += 1
                alignment, = struct.unpack_from('<Q', data, pos + 48)
                if alignment < 16384:
                    sys.exit(f'{path} needs 16 KB alignment')
        if not loads:
            sys.exit(f'No loadable segments in {path}')
        checked += 1
    if 'arm64-v8a' not in abis or ('x86' in abis and 'x86_64' not in abis):
        sys.exit('Missing required 64-bit support')
print('Verified JS, supported architectures and native segment alignment:', sorted(abis), checked)
