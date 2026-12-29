// Stage only public policy content. Do not publish the whole docs directory.
const fs = require('node:fs');
const path = require('node:path');
const policy = fs.readFileSync(path.join(__dirname, '../docs/play/privacy.html'), 'utf8');
if (!policy.includes('lang="fr"') || !policy.includes('Politique de confidentialité') ||
    /\[[^\]]+\]|example\.(org|com)|TODO/.test(policy)) {
  throw new Error('Resolve all privacy policy placeholders before publishing.');
}
const out = path.join(__dirname, '../dist/policy');
fs.mkdirSync(out, { recursive: true });
if (fs.readdirSync(out).some(entry => entry !== 'index.html')) throw new Error('Unexpected files in Pages output');
fs.writeFileSync(path.join(out, 'index.html'), policy);
