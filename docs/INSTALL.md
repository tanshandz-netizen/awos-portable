# Install (AWOS Portable 2.3.0)

Requirements: Node.js 24 or newer and a POSIX shell (macOS is the tested platform; Windows is untested). No `npm install`, network access or global configuration change is needed.

## 1. Get and verify the package

If you received `AWOS-v2.3.0-portable.zip` with a `SHA256SUMS.txt`, check the archive before unpacking it, from the folder that holds both files:

`shasum -a 256 -c SHA256SUMS.txt`

Every line must say `OK`. Then unpack it (`unzip AWOS-v2.3.0-portable.zip`); the folder it creates is the **package folder**. Copy the complete package folder anywhere; do not copy parts of it.

## 2. Check the package

From the package folder run `node cli/awos.mjs doctor`. The `package_manifest` check must PASS (it verifies every file against the supplied `MANIFEST.sha256.json`); `project_initialized` reports FAIL there until you run `init`, which is expected. Then run `node --test test/portable/*.test.mjs` from the package folder; all tests must pass.

## 3. Initialize a project

`node <PACKAGE>/cli/awos.mjs init <PROJECT_ROOT> --host t3` or `--host manual` (the host is required; `manual` dispatches nothing). Then run `node <PACKAGE>/cli/awos.mjs doctor --project-root <PROJECT_ROOT>`. `<PROJECT_ROOT>` must be an absolute path to a real directory. Next: [QUICKSTART.md](QUICKSTART.md).

## Uninstall and upgrade

No uninstall or upgrade command exists. For a manual uninstall, what an `init` exit 3 means, and how to recover from a conflict or an interrupted install, read [UNINSTALL.md](UNINSTALL.md). To move an existing project to this version read [UPGRADE.md](UPGRADE.md) first. `init` refuses to install through a symbolic link under `.awos` (nothing is written); aliases above the project root are fine.

Read [KNOWN_LIMITS.md](KNOWN_LIMITS.md) before relying on the package for real work.
