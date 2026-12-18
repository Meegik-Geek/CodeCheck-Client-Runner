import type { VirtualFileEntry, VirtualFsLimits } from "./types";

interface StoredVirtualFile {
  content: Uint8Array;
  readonly: boolean;
}

function normalizeVirtualPath(rawPath: string): string {
  const parts = rawPath.replace(/\\/g, "/").split("/");
  const normalized: string[] = [];

  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (normalized.length > 0) normalized.pop();
      continue;
    }
    normalized.push(part);
  }

  return `/${normalized.join("/")}`;
}

/**
 * Ephemeral, quota-enforced in-memory virtual filesystem created per run.
 * Never persisted or shared across separate executions.
 */
export class InMemoryVirtualFs {
  private readonly files = new Map<string, StoredVirtualFile>();
  private readonly encoder = new TextEncoder();
  private totalBytes = 0;

  constructor(
    private readonly limits: VirtualFsLimits,
    initialFiles: readonly VirtualFileEntry[] = [],
  ) {
    for (const entry of initialFiles) {
      const bytes =
        typeof entry.content === "string"
          ? this.encoder.encode(entry.content)
          : new Uint8Array(entry.content);
      this.writeFile(entry.path, bytes, Boolean(entry.readonly), true);
    }
  }

  get usedBytes(): number {
    return this.totalBytes;
  }

  get fileCount(): number {
    return this.files.size;
  }

  readFile(path: string): Uint8Array | null {
    const entry = this.files.get(normalizeVirtualPath(path));
    return entry ? new Uint8Array(entry.content) : null;
  }

  writeFile(
    rawPath: string,
    content: Uint8Array | string,
    readonly = false,
    allowOverwriteReadonly = false,
  ): void {
    const path = normalizeVirtualPath(rawPath);
    const bytes =
      typeof content === "string"
        ? this.encoder.encode(content)
        : new Uint8Array(content);

    const existing = this.files.get(path);
    if (existing) {
      if (existing.readonly && !allowOverwriteReadonly) {
        throw new Error(`Virtual file is read-only: ${path}`);
      }
      const nextTotal = this.totalBytes - existing.content.byteLength + bytes.byteLength;
      if (nextTotal > this.limits.maxTotalBytes) {
        throw new Error(
          `Virtual filesystem quota exceeded (${nextTotal} > ${this.limits.maxTotalBytes} bytes)`,
        );
      }
      this.totalBytes = nextTotal;
      this.files.set(path, { content: bytes, readonly });
      return;
    }

    if (this.files.size >= this.limits.maxFiles) {
      throw new Error(`Virtual filesystem file limit exceeded (max ${this.limits.maxFiles})`);
    }
    const nextTotal = this.totalBytes + bytes.byteLength;
    if (nextTotal > this.limits.maxTotalBytes) {
      throw new Error(
        `Virtual filesystem quota exceeded (${nextTotal} > ${this.limits.maxTotalBytes} bytes)`,
      );
    }

    this.totalBytes = nextTotal;
    this.files.set(path, { content: bytes, readonly });
  }

  deleteFile(rawPath: string): boolean {
    const path = normalizeVirtualPath(rawPath);
    const existing = this.files.get(path);
    if (!existing) return false;
    if (existing.readonly) {
      throw new Error(`Virtual file is read-only: ${path}`);
    }
    this.totalBytes -= existing.content.byteLength;
    this.files.delete(path);
    return true;
  }

  clear(): void {
    this.files.clear();
    this.totalBytes = 0;
  }
}
