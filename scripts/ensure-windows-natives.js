/**
 * Ensure Windows Natives
 *
 * The installers target Windows, but npm only installs the libsql native binary
 * for the machine doing the build. When building on Linux/macOS, download the
 * win32-x64 binary (same version and integrity hash as package-lock.json) into
 * the standalone build so the packaged server can open its databases.
 *
 * Runs from package-standalone.js, before the Electron and server installers
 * are built from that output.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.join(__dirname, '..');
const PACKAGE = '@libsql/win32-x64-msvc';

function ensureWindowsNatives(standaloneDir) {
  const destDir = path.join(standaloneDir, 'node_modules', ...PACKAGE.split('/'));
  if (fs.existsSync(path.join(destDir, 'index.node'))) {
    console.log(`Windows native binary already present: ${PACKAGE}`);
    return;
  }

  const lock = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package-lock.json'), 'utf8'));
  const locked = lock.packages[`node_modules/${PACKAGE}`];
  if (!locked) {
    throw new Error(`${PACKAGE} not found in package-lock.json`);
  }

  console.log(`Adding Windows native binary: ${PACKAGE}@${locked.version}`);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendance-natives-'));
  try {
    const output = execFileSync(
      'npm',
      ['pack', `${PACKAGE}@${locked.version}`, '--json', '--pack-destination', tempDir],
      { cwd: tempDir, encoding: 'utf8', shell: process.platform === 'win32' }
    );
    const tarball = fs.readdirSync(tempDir).find(f => f.endsWith('.tgz'));
    if (!tarball) {
      throw new Error(`npm pack did not download ${PACKAGE}: ${output}`);
    }

    const [algorithm, expected] = locked.integrity.split(/-(.*)/s);
    const actual = require('crypto')
      .createHash(algorithm)
      .update(fs.readFileSync(path.join(tempDir, tarball)))
      .digest('base64');
    if (actual !== expected) {
      throw new Error(`Integrity check failed for ${PACKAGE}@${locked.version}`);
    }

    execFileSync('tar', ['-xzf', tarball], { cwd: tempDir });
    fs.cpSync(path.join(tempDir, 'package'), destDir, { recursive: true });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  if (!fs.existsSync(path.join(destDir, 'index.node'))) {
    throw new Error(`${PACKAGE} was downloaded but contains no index.node`);
  }
}

module.exports = { ensureWindowsNatives };
