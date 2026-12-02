'use strict';
const fs = require('node:fs');
const path = require('node:path');
// Never include signing credentials in the codebase. Signing is opt-in and
// enforced by scripts/release-macos.sh when creating a public release.
const signing = process.platform === 'darwin' && process.env.GO1_SIGNED_RELEASE === '1';
const packagerConfig = {
  name: 'GO1',
  appBundleId: 'dev.go1.transcription',
  asar: true,
  // Runtime-only allowlist: native tools are copied once via extraResource.
  ignore: [/^\/(?!src(?:\/|$)|package\.json$|LICENSE(?:\.[^/]*)?$)/],
  extendInfo: {
    NSMicrophoneUsageDescription: 'GO1 records microphone audio only when you start a session.',
    NSAudioCaptureUsageDescription: 'GO1 captures Mac system playback audio only after you explicitly select it and grant permission.',
    NSScreenCaptureDescription: 'GO1 requests screen capture permission for explicitly selected screenshots and system audio. It does not continuously record video.'
  }
};
// An opt-in Mac release must bundle all transcription executables.
if (process.platform === 'darwin' && process.env.GO1_BUNDLE_NATIVE === '1') {
  const dir = path.join(__dirname, 'build/native');
  for (const name of ['ffmpeg', 'ffprobe', 'whisper-cli', 'whisper-server']) {
    if (!fs.existsSync(path.join(dir, 'bin', name))) {
      throw new Error('Missing native executable ' + name + '. Run scripts/build-macos-native.sh.');
    }
  }
  const models = path.join(__dirname, 'build/models');
  const { modelState } = require('./src/transcription/models');
  if (!modelState(models, undefined, null)['base-q5_1'].installed) throw new Error('Bundled speech model missing. Run node scripts/bundle-speech-model.js.');
  packagerConfig.extraResource = [dir, models];
}
if (signing) {
  if (!process.env.APPLE_ID || !process.env.APPLE_APP_SPECIFIC_PASSWORD || !process.env.APPLE_TEAM_ID) {
    throw new Error('Signing requested, but Apple notarization credentials are missing.');
  }
  packagerConfig.osxSign = {
    identity: process.env.APPLE_SIGNING_IDENTITY,
    keychain: process.env.GO1_SIGNING_KEYCHAIN,
    continueOnError: false,
    optionsForFile: file => ({
      entitlements: file.includes('/Resources/native/bin/') ? [] : 'build/macos-entitlements.plist',
      hardenedRuntime: true
    })
  };
  packagerConfig.osxNotarize = {
    appleId: process.env.APPLE_ID,
    appleIdPassword: process.env.APPLE_APP_SPECIFIC_PASSWORD,
    teamId: process.env.APPLE_TEAM_ID
  };
}
if (process.platform === 'darwin' && !signing) {
  // Re-seal renamed Electron and every nested Mach-O after packaging.
  // Ad-hoc integrity is NOT Developer ID trust or Apple notarization.
  packagerConfig.osxSign = {
    identity: '-', identityValidation: false, preAutoEntitlements: false,
    continueOnError: false,
    optionsForFile: () => ({ hardenedRuntime: false, timestamp: 'none',
      entitlements: 'build/macos-entitlements.plist' })
  };
}
module.exports = {
  packagerConfig,
  hooks: { generateAssets: async () => { require('./scripts/prepare-document-assets'); } },
  makers: [
    { name: '@electron-forge/maker-dmg', platforms: ['darwin'], config: { format: 'UDBZ', additionalDMGOptions:{window:{size:{width:640,height:600}}}, contents: options => [
      {x:192,y:344,type:'file',path:options.appPath}, {x:448,y:344,type:'link',path:'/Applications'},
      {x:192,y:480,type:'file',path:path.join(__dirname,'scripts/macos/install-go1.sh')},
      {x:448,y:480,type:'file',path:path.join(__dirname,'scripts/macos/INSTALL.txt')}
    ] } },
    { name: '@electron-forge/maker-wix', platforms: ['win32'], config: {
      manufacturer: 'GO1 Project',
      description: 'Local, privacy-first multilingual transcription',
      defaultInstallMode: 'perUser',
      shortcutName: 'GO1',
      // Fixed ID must not change across releases, or MSI upgrades may break.
      upgradeCode: '6DD60BAC-2AC4-41AC-BB14-8FC5F194B918'
    } }
  ]
};
