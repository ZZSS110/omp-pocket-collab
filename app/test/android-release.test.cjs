// SPDX-License-Identifier: Apache-2.0
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');
const { withPlugins } = require('expo/config-plugins');

const app = path.resolve(__dirname, '..');
const { expo } = require('../app.json');

test('fresh Expo prebuild generates the Android 12 floor without changing the existing app identity', async () => {
  const props = expo.plugins.find(p => Array.isArray(p) && p[0] === 'expo-build-properties');
  const cfg = withPlugins({ ...expo, _internal: { projectRoot: app } }, [props]);
  const applied = await cfg.mods.android.gradleProperties({ ...cfg, modResults: [],
    modRequest: { projectRoot: app, platform: 'android', modName: 'gradleProperties',
      platformProjectRoot: path.join(app, 'android'), introspect: true } });
  assert.equal(applied.modResults.find(p => p.key === 'android.minSdkVersion')?.value, '31');
  assert.equal(cfg.android.package, 'dev.omppocket.collab');
  assert.ok(cfg.android.versionCode >= 34);
});

test('native Android resolver keeps the functional Pocket modules but does not register glass views', () => {
  const packagePath = require.resolve('expo-modules-autolinking/package.json');
  const { bin } = require(packagePath);
  const cli = path.resolve(path.dirname(packagePath), bin['expo-modules-autolinking']);
  const { modules } = JSON.parse(execFileSync(process.execPath, [cli, 'resolve', '--platform', 'android', '--json'],
    { cwd: app, encoding: 'utf8', timeout: 90_000 }));
  const names = modules.map(m => m.packageName);
  for (const kept of ['omp-appearance', 'omp-attention', 'omp-share', 'omp-updates']) assert.ok(names.includes(kept), kept);
  assert.ok(!names.includes('omp-glass'));
});
