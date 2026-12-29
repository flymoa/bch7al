const { withAppBuildGradle } = require('expo/config-plugins');

// CI compiles this variant for signing by the upload key holder.
module.exports = config => withAppBuildGradle(config, mod => {
  const source = mod.modResults.contents;
  const releaseDebugSigning = /(\brelease\s*\{(?:[^{}]*\n)*?[ \t]*)signingConfig signingConfigs\.debug\b/;
  if (mod.modResults.language !== 'groovy' || !releaseDebugSigning.test(source)) {
    throw new Error('Expected the Expo Android template release signing block.');
  }
  mod.modResults.contents = source.replace(releaseDebugSigning, '$1signingConfig null');
  return mod;
});
