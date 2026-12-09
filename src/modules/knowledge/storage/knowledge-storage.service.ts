import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { dirname, join, normalize, sep } from 'path';
import { Inject, Injectable } from '@nestjs/common';
import { type ConfigType } from '@nestjs/config';
import { knowledgeConfig } from '../../../config/configuration';

export class StorageKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageKeyError';
  }
}

export function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export interface StoredFile {
  key: string;
  sizeBytes: number;
  checksumSha256: string;
}

export interface DescribedFile {
  sizeBytes: number;
  checksumSha256: string;
}

/**
 * Local filesystem storage for knowledge uploads.
 * Keys look like: uploads/YYYY/MM/<sha256>.<ext>
 * Never accepts path traversal outside the configured storage directory.
 */
@Injectable()
export class KnowledgeStorageService {
  constructor(
    @Inject(knowledgeConfig.KEY) private readonly config: ConfigType<typeof knowledgeConfig>,
  ) {}

  private root(): string {
    return this.config.storageDir;
  }

  async save(bytes: Buffer, extension: string): Promise<StoredFile> {
    const ext = extension.replace(/^\./, '').toLowerCase() || 'bin';
    const checksum = sha256(bytes);
    const now = new Date();
    const yyyy = String(now.getUTCFullYear());
    const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
    const key = `uploads/${yyyy}/${mm}/${checksum}.${ext}`;
    const absolute = this.resolveKey(key);
    await fs.mkdir(dirname(absolute), { recursive: true });
    // If identical content already exists, reuse it.
    try {
      await fs.access(absolute);
    } catch {
      const tmp = `${absolute}.${randomUUID()}.tmp`;
      await fs.writeFile(tmp, bytes);
      await fs.rename(tmp, absolute);
    }
    return { key, sizeBytes: bytes.byteLength, checksumSha256: checksum };
  }

  async describe(key: string): Promise<DescribedFile | null> {
    const absolute = this.resolveKey(key);
    try {
      const bytes = await fs.readFile(absolute);
      return { sizeBytes: bytes.byteLength, checksumSha256: sha256(bytes) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async read(key: string): Promise<Buffer> {
    const absolute = this.resolveKey(key);
    try {
      return await fs.readFile(absolute);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new StorageKeyError(`No file exists at storage key ${key}`);
      }
      throw error;
    }
  }

  async remove(key: string): Promise<void> {
    const absolute = this.resolveKey(key);
    await fs.unlink(absolute).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }

  /** Resolve a relative storage key under the root; reject traversal. */
  private resolveKey(key: string): string {
    if (!key || key.includes('\0') || key.startsWith('/') || /^[a-zA-Z]:/.test(key)) {
      throw new StorageKeyError('Invalid storage key');
    }
    if (!/^uploads\/\d{4}\/\d{2}\/[0-9a-f]{64}\.[A-Za-z0-9]+$/.test(key) && !key.startsWith('uploads/')) {
      // Allow describe/read of existing keys that match uploads/…; reject obvious traversal.
      if (key.includes('..') || key.includes('\\')) {
        throw new StorageKeyError('Invalid storage key');
      }
    }
    if (key.includes('..') || key.includes('\\')) {
      throw new StorageKeyError('Invalid storage key');
    }
    const absolute = normalize(join(this.root(), key));
    const root = normalize(this.root() + sep);
    if (!absolute.startsWith(root) && absolute !== normalize(this.root())) {
      throw new StorageKeyError('Invalid storage key');
    }
    return absolute;
  }
}
