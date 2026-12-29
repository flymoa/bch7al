"""Verify the generated manifest, or the merged manifest dumped by bundletool."""
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

manifest = Path(sys.argv[1])
root = ET.parse(manifest).getroot()
android = '{http://schemas.android.com/apk/res/android}'
tools = '{http://schemas.android.com/tools}'
permissions = {p.get(android + 'name', '').removeprefix('android.permission.')
               for p in root if p.tag.startswith('uses-permission') and p.get(tools + 'node') != 'remove'}
forbidden = {'RECORD_AUDIO', 'SYSTEM_ALERT_WINDOW', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE',
             'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO', 'READ_MEDIA_AUDIO', 'MANAGE_EXTERNAL_STORAGE'}
if permissions & forbidden or not {'CAMERA', 'INTERNET'} <= permissions:
    sys.exit(f'Unexpected permissions: {sorted(permissions)}')
app = root.find('application')
if app.get(android + 'allowBackup') != 'false' or not app.get(android + 'dataExtractionRules'):
    sys.exit('Missing backup protections')
if '--merged' in sys.argv:
    if root.get('package') != 'com.bch7al.app' or app.get(android + 'debuggable') == 'true':
        sys.exit('Wrong package or debuggable build')
    print('Target SDK', root.find('uses-sdk').get(android + 'targetSdkVersion'))
else:
    rules = ET.parse(manifest.parent / 'res/xml/bch7al_extraction_rules.xml')
    for mode in ['cloud-backup', 'device-transfer']:
        domains = {e.get('domain') for e in rules.findall(mode + '/exclude') if e.get('path') == '.'}
        if not {'root', 'file', 'database', 'sharedpref', 'external'} <= domains:
            sys.exit(f'Incomplete {mode} exclusions')
print('Manifest checks passed', sorted(permissions))
