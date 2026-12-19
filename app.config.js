// Keep the owner's validated app.json. A clean CI checkout has no local
// google-services.json; legacy builds remain local-only and Phase 0.2
// diagnostics report unavailable. A configured Android build uses app.json as-is.
const fs = require('node:fs');
const path = require('node:path');

module.exports = ({ config }) => {
  if (fs.existsSync(path.join(__dirname, 'google-services.json'))) return config;
  const android = { ...config.android };
  delete android.googleServicesFile;
  return {
    ...config,
    android,
    plugins: (config.plugins ?? []).filter(plugin => {
      const name = Array.isArray(plugin) ? plugin[0] : plugin;
      return !name.startsWith('@react-native-firebase/');
    }),
  };
};
