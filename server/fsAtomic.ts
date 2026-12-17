import fs from 'fs';
import path from 'path';

/**
 * Writes JSON atomically (write to temp file in same directory + rename).
 * Uses 0o600 permissions when restricted = true for auth/secrets files.
 */
export function writeJsonAtomic(filePath: string, data: unknown, restricted = false): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: restricted ? 0o700 : 0o755 });
  }
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const payload = JSON.stringify(data, null, 2);
  try {
    fs.writeFileSync(tmpPath, payload, {
      encoding: 'utf8',
      mode: restricted ? 0o600 : 0o644,
    });
    fs.renameSync(tmpPath, filePath);
    if (restricted) {
      try {
        fs.chmodSync(filePath, 0o600);
      } catch {
        // ignore chmod errors on filesystems without POSIX permissions
      }
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}
