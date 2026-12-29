const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs');
const path = require('node:path');

// Some Android 12+ devices can still perform a device transfer with allowBackup=false.
// Expo SQLite and the recovery CSV live in the app's private file tree.
module.exports = function withPrivateData(config) {
  config = withAndroidManifest(config, mod => {
    const app = mod.modResults.manifest.application[0].$;
    app['android:fullBackupContent'] = 'false';
    app['android:dataExtractionRules'] = '@xml/bch7al_extraction_rules';
    return mod;
  });
  return withDangerousMod(config, ['android', mod => {
    const dir = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml');
    fs.mkdirSync(dir, { recursive: true });
    const exclusions = ['root', 'file', 'database', 'sharedpref', 'external']
      .map(domain => '    <exclude domain="' + domain + '" path="."/>').join('\n');
    fs.writeFileSync(path.join(dir, 'bch7al_extraction_rules.xml'),
      `<data-extraction-rules>
  <cloud-backup>
${exclusions}
  </cloud-backup>
  <device-transfer>
${exclusions}
  </device-transfer>
</data-extraction-rules>
`);
    return mod;
  }]);
};
