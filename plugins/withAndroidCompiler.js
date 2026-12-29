const { withGradleProperties } = require('expo/config-plugins');

// Match the compiler artifacts checked in the standalone APK workflow.
module.exports = config => withGradleProperties(config, mod => {
  const key = 'android.kotlinVersion';
  mod.modResults = mod.modResults.filter(item => item.key !== key);
  mod.modResults.push({ type: 'property', key, value: '2.4.20' });
  return mod;
});
