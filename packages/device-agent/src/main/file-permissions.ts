import { chmodSync, existsSync } from 'node:fs';
import path from 'node:path';
import { log } from './logger';

/** Makes the file readable only by its owner (0600) and its directory 0700. No-op on Windows. */
export function restrictToOwner(filePath: string): void {
  if (process.platform === 'win32') return;
  try {
    chmodSync(path.dirname(filePath), 0o700);
    if (existsSync(filePath)) chmodSync(filePath, 0o600);
  } catch (error) {
    log(`Could not restrict permissions of ${filePath}: ${error}`, 'WARN');
  }
}
