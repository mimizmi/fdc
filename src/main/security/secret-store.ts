import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

interface StoredSecretEnvelope {
  scheme: 'dpapi' | 'aes-local';
  payload: string;
}

export class SecretStore {
  private filePath: string;
  private secrets: Record<string, StoredSecretEnvelope> = {};
  private safeStorage: SafeStorageAdapter | null;
  private fallbackKey: Buffer;

  constructor(dataDir: string, safeStorage: SafeStorageAdapter | null = null) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'credentials.vault.json');
    this.safeStorage = safeStorage;
    const machineSeed = `${os.hostname()}::${os.userInfo().username}::com.mimizmi.fdc.vault.v1`;
    this.fallbackKey = crypto.scryptSync(machineSeed, 'fdc-local-salt-2026', 32);
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        this.secrets = JSON.parse(raw) || {};
      }
    } catch {
      this.secrets = {};
    }
  }

  private persist(): void {
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.secrets, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
  }

  setSecret(key: string, plainText: string): void {
    const trimmed = plainText.trim();
    if (!trimmed) {
      this.deleteSecret(key);
      return;
    }
    if (this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
      const buf = this.safeStorage.encryptString(trimmed);
      this.secrets[key] = {
        scheme: 'dpapi',
        payload: buf.toString('base64'),
      };
    } else {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', this.fallbackKey, iv);
      const enc = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      this.secrets[key] = {
        scheme: 'aes-local',
        payload: Buffer.concat([iv, tag, enc]).toString('base64'),
      };
    }
    this.persist();
  }

  getSecret(key: string): string | null {
    const entry = this.secrets[key];
    if (!entry) return null;
    try {
      const rawBuf = Buffer.from(entry.payload, 'base64');
      if (entry.scheme === 'dpapi') {
        if (!this.safeStorage || !this.safeStorage.isEncryptionAvailable()) {
          return null;
        }
        return this.safeStorage.decryptString(rawBuf);
      } else {
        const iv = rawBuf.subarray(0, 12);
        const tag = rawBuf.subarray(12, 28);
        const data = rawBuf.subarray(28);
        const decipher = crypto.createDecipheriv('aes-256-gcm', this.fallbackKey, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
      }
    } catch {
      return null;
    }
  }

  deleteSecret(key: string): void {
    if (key in this.secrets) {
      delete this.secrets[key];
      this.persist();
    }
  }

  static maskSecret(secret: string | null | undefined): string {
    if (!secret) return '未配置';
    const clean = secret.trim();
    if (clean.length <= 8) return `${clean.slice(0, 2)}****${clean.slice(-2)}`;
    return `${clean.slice(0, 5)}••••••••${clean.slice(-4)}`;
  }
}

export class JsonStateStore<T extends object> {
  private filePath: string;
  private state: T;

  constructor(dataDir: string, fileName: string, defaultState: T) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, fileName);
    this.state = { ...defaultState };
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
        this.state = { ...defaultState, ...parsed };
      }
    } catch {
      this.state = { ...defaultState };
    }
  }

  get(): T {
    return this.state;
  }

  update(patch: Partial<T>): T {
    this.state = { ...this.state, ...patch };
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
    return this.state;
  }
}
