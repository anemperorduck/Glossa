import fs from 'node:fs';
import path from 'node:path';

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * Manages API keys strictly inside the Main process.
 * - Uses Electron safeStorage to encrypt keys at rest on disk.
 * - When OS encryption is unavailable, keeps keys in memory ONLY (never writes plaintext to disk).
 */
export class SecretService {
  private readonly filePath: string;
  private readonly safeStorage?: SafeStorageLike;
  private readonly memoryFallback = new Map<string, string>();
  private encryptedStore: Record<string, string> = {};

  constructor(userDataDir: string, safeStorage?: SafeStorageLike) {
    this.filePath = path.join(userDataDir, 'secrets.enc.json');
    this.safeStorage = safeStorage;
    this.loadFromDisk();
  }

  isEncryptionAvailable(): boolean {
    try {
      return Boolean(this.safeStorage?.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        this.encryptedStore = parsed as Record<string, string>;
      }
    } catch {
      this.encryptedStore = {};
    }
  }

  private persistToDisk(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.encryptedStore, null, 2), 'utf-8');
  }

  setSecret(keyId: string, plainValue: string): { persisted: boolean } {
    const trimmed = plainValue.trim();
    if (!trimmed) {
      this.deleteSecret(keyId);
      return { persisted: true };
    }

    if (this.isEncryptionAvailable() && this.safeStorage) {
      const encryptedBuf = this.safeStorage.encryptString(trimmed);
      this.encryptedStore[keyId] = encryptedBuf.toString('base64');
      this.memoryFallback.delete(keyId);
      this.persistToDisk();
      return { persisted: true };
    }

    // Never persist plaintext to disk when OS encryption is unavailable
    this.memoryFallback.set(keyId, trimmed);
    return { persisted: false };
  }

  getSecret(keyId: string): string | undefined {
    if (this.memoryFallback.has(keyId)) {
      return this.memoryFallback.get(keyId);
    }

    const b64 = this.encryptedStore[keyId];
    if (!b64) return undefined;

    if (this.isEncryptionAvailable() && this.safeStorage) {
      try {
        return this.safeStorage.decryptString(Buffer.from(b64, 'base64'));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  hasSecret(keyId: string): boolean {
    if (this.memoryFallback.has(keyId)) return true;
    return Boolean(this.encryptedStore[keyId]);
  }

  deleteSecret(keyId: string): void {
    this.memoryFallback.delete(keyId);
    if (keyId in this.encryptedStore) {
      delete this.encryptedStore[keyId];
      this.persistToDisk();
    }
  }
}
