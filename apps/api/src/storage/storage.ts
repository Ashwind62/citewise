import { createReadStream } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { env } from "../config/env";

/**
 * Where original uploaded files live. Local disk (a Docker volume) for v1; the interface is
 * small enough that an S3 implementation is a drop-in.
 *
 * Keys are built only from server-generated UUIDs: `{userId}/{documentId}/{versionId}`.
 * User-supplied filenames never touch the filesystem path.
 */
export interface StorageAdapter {
  put(key: string, data: Buffer): Promise<void>;
  read(key: string): Promise<Readable>;
  size(key: string): Promise<number | null>;
  /** Idempotent: deleting a missing key succeeds. */
  delete(key: string): Promise<void>;
  /** Idempotent: removes everything under a prefix (a document, or a whole user). */
  deletePrefix(prefix: string): Promise<void>;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const KEY_RE = new RegExp(`^${UUID}(/${UUID}){0,2}$`, "i");

export function versionKey(userId: string, documentId: string, versionId: string): string {
  return `${userId}/${documentId}/${versionId}`;
}
export function documentPrefix(userId: string, documentId: string): string {
  return `${userId}/${documentId}`;
}
export function userPrefix(userId: string): string {
  return userId;
}

class LocalDiskStorage implements StorageAdapter {
  private readonly root: string;
  constructor(root: string) {
    this.root = path.resolve(root);
  }

  /** Defense in depth: validates the key shape AND that the resolved path stays inside root. */
  private resolve(key: string): string {
    if (!KEY_RE.test(key)) throw new Error(`invalid storage key`);
    const full = path.resolve(this.root, key);
    if (!full.startsWith(this.root + path.sep)) throw new Error("storage key escapes root");
    return full;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const full = this.resolve(key);
    await mkdir(path.dirname(full), { recursive: true });
    // Write-then-rename so a crash never leaves a half-written file under the real key.
    const tmp = `${full}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmp, data, { mode: 0o600 });
    await rename(tmp, full);
  }

  async read(key: string): Promise<Readable> {
    return createReadStream(this.resolve(key));
  }

  async size(key: string): Promise<number | null> {
    try {
      return (await stat(this.resolve(key))).size;
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }

  async deletePrefix(prefix: string): Promise<void> {
    await rm(this.resolve(prefix), { recursive: true, force: true });
  }
}

export const storage: StorageAdapter = new LocalDiskStorage(env.STORAGE_DIR);
