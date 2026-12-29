// Only the private diagnostic APK needs native Firebase libraries.
const privateScan = process.env.EXPO_PUBLIC_BCH7AL_SCANNER === 'private-gemini';
module.exports = {
  dependencies: privateScan ? {} : Object.fromEntries(
    ['app', 'auth', 'app-check'].map(name => [
      '@react-native-firebase/' + name, { platforms: { android: null } },
    ])
  ),
};
