// What this computer lets a test do. On Windows, chmod does not stop a read, there is no FIFO, and only an
// administrator or a computer in developer mode can make a symbolic link.
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const NO_POSIX_MODES = process.platform === "win32" && "Windows: chmod does not stop a read or a write";
export const NO_FIFO = process.platform === "win32" && "Windows has no FIFO files";

function symlinksWork() {
  const dir = mkdtempSync(join(tmpdir(), "vidnote-symlink-"));
  try {
    writeFileSync(join(dir, "target"), "x");
    symlinkSync(join(dir, "target"), join(dir, "link"));
    return true;
  } catch (error) {
    if (process.platform === "win32" && error.code === "EPERM") return false;
    throw error;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const CAN_SYMLINK = symlinksWork();

// Makes a replace of `name` in `folder` fail: Windows refuses a rename over a read-only file, other systems refuse a
// new file in a read-only folder. Gives the function that undoes it.
export function blockReplace(folder, name) {
  chmodSync(join(folder, name), 0o444);
  chmodSync(folder, 0o555);
  return () => {
    chmodSync(folder, 0o755);
    chmodSync(join(folder, name), 0o644);
  };
}

// Runs `use` with one function of node:fs/promises replaced, also for a module that imports it by name. `make` gets the
// real function and returns the replacement.
export async function withFs(name, make, use) {
  const real = fsp[name];
  fsp[name] = make(real);
  syncBuiltinESMExports();
  try {
    return await use();
  } finally {
    fsp[name] = real;
    syncBuiltinESMExports();
  }
}
