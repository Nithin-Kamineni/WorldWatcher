// electron-builder: a portable FOLDER (dist/win-unpacked/WorldWatcher.exe). No installer, no
// signing, no auto-update (the user's call for Phase 1b). `npm run desktop:pack`.
//
// The packed app is still a wrapper around THIS repo: it serves <repo>/Client/dist and runs
// <repo>/Server/.venv, so the repo path is baked into its package.json as `wwRepoRoot`
// (lib/paths.js; WW_REPO_ROOT overrides it). Move the repo -> repack, or set WW_REPO_ROOT.
const path = require('node:path');

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'local.worldwatcher.desktop',
  productName: 'WorldWatcher',
  executableName: 'WorldWatcher',
  directories: { output: 'dist' },
  files: ['**/*', '!dist{,/**}', '!electron-builder.config.cjs', '!**/*.md', '!**/*.test.js'],
  extraMetadata: { wwRepoRoot: path.resolve(__dirname, '..') },
  asar: true,
  npmRebuild: false,
  win: {
    target: [{ target: 'dir', arch: ['x64'] }],
    icon: path.resolve(__dirname, '..', 'Client', 'public', 'favicon-256.png'),
  },
};
