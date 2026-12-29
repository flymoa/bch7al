const fs = require('node:fs');
const path = require('node:path');

module.exports = ({ config }) => {
  const file = process.env.GOOGLE_SERVICES_JSON || path.join(__dirname, 'google-services.json');
  const privateScan = process.env.EXPO_PUBLIC_BCH7AL_SCANNER === 'private-gemini';
  const hasFirebase = privateScan && fs.existsSync(file);
  if (process.env.EAS_BUILD_PROFILE === 'production') {
    if (config.android.package !== 'com.bch7al.app' ||
        process.env.EXPO_PUBLIC_BCH7AL_SCANNER !== 'local' ||
        process.env.EXPO_PUBLIC_BCH7AL_SCAN_URL ||
        process.env.EXPO_PUBLIC_BCH7AL_RUNTIME_DIAGNOSTICS !== 'false' ||
        process.env.EXPO_PUBLIC_BCH7AL_PRIVACY_URL !== 'https://flymoa.github.io/bch7al/') {
      throw new Error('Production requires on-device scanning, disabled diagnostics and the published policy URL.');
    }
  }
  if (privateScan) {
    if (!hasFirebase) throw new Error('Private scanning requires the GOOGLE_SERVICES_JSON file.');
    const firebase = JSON.parse(fs.readFileSync(file, 'utf8'));
    const pkg = config.android.package;
    const client = firebase.client?.find(c => c.client_info?.android_client_info?.package_name === pkg);
    const project = firebase.project_info;
    if (pkg !== 'com.bch7al.app' || project?.project_id !== 'bch7al-security' ||
        !/^\d+$/.test(project.project_number) ||
        !client?.client_info?.mobilesdk_app_id?.startsWith('1:' + project.project_number + ':android:') ||
        !client.api_key?.some(key => key.current_key?.trim())) {
      throw new Error('Private Firebase project or Android client mismatch.');
    }
  }
  const android = { ...config.android };
  if (hasFirebase) android.googleServicesFile = file;
  else delete android.googleServicesFile;
  const plugins = (config.plugins ?? []).filter(plugin => {
    const name = Array.isArray(plugin) ? plugin[0] : plugin;
    return hasFirebase || !name.startsWith('@react-native-firebase/');
  });
  if (process.env.BCH7AL_UNSIGNED_PLAY_BUNDLE === '1') {
    if (process.env.EAS_BUILD_PROFILE !== 'production') {
      throw new Error('Unsigned Play bundles require the production build configuration.');
    }
    plugins.push('./plugins/withUnsignedPlayBundle');
  }
  return { ...config, android, plugins };
};
