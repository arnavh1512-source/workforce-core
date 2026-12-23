// The sign-in token, encrypted by the system's own secure store (on Windows: DPAPI, for this user only).
// Nothing writes it yet: signing in needs the server's login, which is not built.
import { readFile, writeFile, rm } from 'node:fs/promises';

export function createTokenStore(safeStorage, file) {
  return {
    async save(token) { if (!safeStorage.isEncryptionAvailable()) throw new Error('no secure store: the sign-in was not saved'); await writeFile(file, safeStorage.encryptString(token), { mode: 0o600 }); },
    async load() { try { return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(await readFile(file)) : ''; } catch { return ''; } },
    clear: () => rm(file, { force: true }),
  };
}
