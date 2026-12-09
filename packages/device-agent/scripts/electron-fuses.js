// Flips Electron fuses after packing (before code signing) and verifies them
// on a packaged app. electron-builder 25 has no `electronFuses` option.
const path = require('node:path');
const { FuseV1Options, FuseVersion, flipFuses, getCurrentFuseWire } = require('@electron/fuses');
const { FuseState } = require('@electron/fuses/dist/constants');

const WANTED_FUSES = {
  RunAsNode: false,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true,
  EnableCookieEncryption: true,
  LoadBrowserProcessSpecificV8Snapshot: false,
  GrantFileProtocolExtraPrivileges: false,
};

const toFuseConfig = () => {
  const config = { version: FuseVersion.V1, strictlyRequireAllFuses: true };
  for (const [name, enabled] of Object.entries(WANTED_FUSES)) {
    config[FuseV1Options[name]] = enabled;
  }
  return config;
};

const electronBinaryPath = (context) => {
  const { appOutDir, electronPlatformName, packager } = context;
  const productFilename = packager.appInfo.productFilename;
  if (electronPlatformName === 'darwin' || electronPlatformName === 'mas') {
    return path.join(appOutDir, `${productFilename}.app`);
  }
  if (electronPlatformName === 'win32') {
    return path.join(appOutDir, `${productFilename}.exe`);
  }
  return path.join(appOutDir, packager.executableName);
};

const afterPack = async (context) => {
  const { Arch } = require('electron-builder');
  const isDarwin =
    context.electronPlatformName === 'darwin' || context.electronPlatformName === 'mas';
  await flipFuses(electronBinaryPath(context), {
    ...toFuseConfig(),
    resetAdHocDarwinSignature: isDarwin && context.arch === Arch.arm64,
  });
};

const verifyFuses = async (binaryPath) => {
  const wire = await getCurrentFuseWire(binaryPath);
  const mismatches = [];
  for (const [name, enabled] of Object.entries(WANTED_FUSES)) {
    const actual = wire[FuseV1Options[name]];
    const expected = enabled ? FuseState.ENABLE : FuseState.DISABLE;
    const label =
      actual === FuseState.ENABLE
        ? 'Enabled'
        : actual === FuseState.DISABLE
          ? 'Disabled'
          : String(actual);
    console.log(`${name}: ${label}`);
    if (actual !== expected) mismatches.push(name);
  }
  return mismatches;
};

module.exports = afterPack;
module.exports.default = afterPack;
module.exports.WANTED_FUSES = WANTED_FUSES;
module.exports.verifyFuses = verifyFuses;

if (require.main === module) {
  const [mode, binaryPath] = process.argv.slice(2);
  if (mode !== 'verify' || !binaryPath) {
    console.error('usage: node scripts/electron-fuses.js verify <path to .app, .exe or binary>');
    process.exit(2);
  }
  verifyFuses(binaryPath).then(
    (mismatches) => {
      if (mismatches.length === 0) return;
      console.error(`Fuses not in the wanted state: ${mismatches.join(', ')}`);
      process.exit(1);
    },
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
}
