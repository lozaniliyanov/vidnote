// What this computer lets a test do. Windows has no chmod for reading, no FIFO, and gives symbolic links only to an
// administrator or in developer mode.
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
