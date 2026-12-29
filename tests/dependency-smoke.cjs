// Exercise both consumers of the security overrides with their own adapters.
const assert = require('node:assert/strict');
const { createFingerprintAsync } = require('@expo/fingerprint');
const Module = require('node:module');
const path = require('node:path');

async function run() {
  const fingerprint = await createFingerprintAsync(process.cwd(), { platforms: ['android'] });
  assert.ok(fingerprint.hash && fingerprint.sources.length);
  // Load the real native SVG stylesheet adapter without starting a native renderer.
  const svg = require.resolve('react-native-svg');
  const file = path.join(path.dirname(svg), 'css/css.js');
  const mock = new Module(svg);
  mock.exports = { camelCase: key => key };
  mock.loaded = true;
  require.cache[svg] = mock;
  const api = require(file);
  delete require.cache[svg];
  const root = { tag: 'svg', children: [], props: {} };
  const pathElement = { tag: 'path', props: {}, children: [], parent: root };
  root.children = [{ tag: 'style', props: {}, children: ['path { fill: red }'], parent: root }, pathElement];
  api.inlineStyles(root);
  assert.equal(pathElement.props.style.fill, 'red');
  console.log('Expo fingerprint and SVG stylesheet selection passed.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
