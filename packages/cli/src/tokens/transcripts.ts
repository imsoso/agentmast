import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname, isAbsolute } from 'node:path';
import { TOKEN_FIELDS, type AgentEvent, type TokenUsage } from '@agentdeck/shared';
import { createUsageReader, type TranscriptKind } from './usage.js';
import { readZCodeUsage } from './zcode-usage.js';

const READ_SIZE = 256 * 1024;
const CHECKPOINT_SIZE = 128;
const MAX_LINE_SIZE = 16 * 1024 * 1024;
const POLL_INTERVAL_MS = 1000;
const ZCODE_POLL_INTERVAL_MS = 5000;
const END_GRACE_MS = 10_000;
export const TRANSCRIPT_IDLE_MS = 30 * 60_000;

class TranscriptCursor {
  private offset = 0;
  private fileId?: string;
  private mtime?: number;
  private checkpoint: Buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private lineSize = 0;
  private reader;

  constructor(private kind: TranscriptKind, private path: string) {
    this.reader = createUsageReader(kind);
  }

  async read(): Promise<Partial<TokenUsage> | undefined> {
    const file = await open(this.path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile()) return;
      const fileId = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
      let rewritten = fileId !== this.fileId || stat.size < this.offset;
      if (!rewritten && this.checkpoint.length && (stat.size !== this.offset || stat.mtimeMs !== this.mtime)) {
        if (stat.size === this.offset) rewritten = true;
        else {
          const previous = Buffer.allocUnsafe(this.checkpoint.length);
          const { bytesRead } = await file.read(previous, 0, previous.length, this.offset - previous.length);
          rewritten = bytesRead !== previous.length || !previous.equals(this.checkpoint);
        }
      }
      this.mtime = stat.mtimeMs;
      if (rewritten) {
        this.offset = 0;
        this.fileId = fileId;
        this.checkpoint = Buffer.alloc(0);
        this.lineSize = 0;
        this.fragments = [];
        this.reader = createUsageReader(this.kind);
      }
      if (this.offset === stat.size) return this.reader.totals();
      const bytes = Buffer.allocUnsafe(READ_SIZE);
      while (this.offset < stat.size) {
        const length = Math.min(bytes.length, stat.size - this.offset);
        const { bytesRead } = await file.read(bytes, 0, length, this.offset);
        if (!bytesRead) break;
        this.offset += bytesRead;
        const chunk = bytes.subarray(0, bytesRead);
        this.consume(chunk);
        this.checkpoint = Buffer.from(chunk.subarray(-CHECKPOINT_SIZE));
      }
      return this.reader.totals();
    } finally {
      await file.close();
    }
  }

  private consume(bytes: Buffer) {
    let start = 0;
    for (let end = bytes.indexOf(10); end !== -1; end = bytes.indexOf(10, start)) {
      const line = bytes.subarray(start, end);
      if (this.lineSize + line.length <= MAX_LINE_SIZE) {
        const complete = this.fragments.length ? Buffer.concat([...this.fragments, line]) : line;
        this.reader.consume(complete.toString('utf8'));
      }
      this.fragments = [];
      this.lineSize = 0;
      start = end + 1;
    }
    if (start === bytes.length || this.lineSize > MAX_LINE_SIZE) return;
    const tail = bytes.subarray(start);
    this.lineSize += tail.length;
    if (this.lineSize <= MAX_LINE_SIZE) this.fragments.push(Buffer.from(tail));
    else this.fragments = [];
  }
}

interface Source {
  path?: string;
  kind: TranscriptKind | 'zcode';
  read: () => Promise<Partial<TokenUsage> | undefined>;
  published?: Partial<TokenUsage>;
  lastActivityAt: number;
  lastSampleAt?: number;
  endedAt?: number;
  reading?: boolean;
}

/** Track usage sources for authenticated live hooks. Only numeric usage leaves the collector. */
export class TranscriptUsage {
  private sources = new Map<string, Source>();
  private timer?: NodeJS.Timeout;

  constructor(private publish: (event: AgentEvent) => void) {}

  track(event: AgentEvent, path: unknown) {
    const { kind, type, sessionId } = event;
    if (kind !== 'claude-code' && kind !== 'codex' && kind !== 'zcode') return;
    const now = Date.now();
    let source = this.sources.get(sessionId);
    if (source?.kind !== kind) source = undefined;
    if (kind === 'zcode' && !source) {
      source = { kind, read: () => readZCodeUsage(sessionId), lastActivityAt: now };
      this.sources.set(sessionId, source);
    } else if (kind !== 'zcode' && typeof path === 'string' && isAbsolute(path) && extname(path).toLowerCase() === '.jsonl' && source?.path !== path) {
      const cursor = new TranscriptCursor(kind, path);
      source = { path, kind, read: () => cursor.read(), published: source?.published, lastActivityAt: now };
      this.sources.set(sessionId, source);
    }
    if (!source) return;
    source.lastActivityAt = now;
    if (type === 'session_end') source.endedAt = now;
    else if (type === 'session_start' || type === 'prompt') delete source.endedAt;

    this.timer ??= setInterval(() => this.poll(), POLL_INTERVAL_MS).unref();
    if (type === 'session_start' || type === 'stop' || type === 'session_end' || !source.published) void this.sample(sessionId, source);
  }

  close() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.sources.clear();
  }

  private poll() {
    const now = Date.now();
    for (const [id, source] of this.sources) {
      const expiresAt = source.endedAt === undefined ? source.lastActivityAt + TRANSCRIPT_IDLE_MS : source.endedAt + END_GRACE_MS;
      if (expiresAt <= now) this.sources.delete(id);
      else void this.sample(id, source);
    }
    if (this.sources.size === 0) this.close();
  }

  private async sample(sessionId: string, source: Source) {
    if (source.reading) return;
    const now = Date.now();
    if (source.kind === 'zcode' && source.lastSampleAt !== undefined && now - source.lastSampleAt < ZCODE_POLL_INTERVAL_MS) return;
    source.lastSampleAt = now;
    source.reading = true;
    try {
      const usage = await source.read();
      if (!usage || this.sources.get(sessionId) !== source) return;
      if (source.published && !TOKEN_FIELDS.some(field => usage[field] !== source.published?.[field])) return;
      source.published = usage;
      source.lastActivityAt = Date.now();
      this.publish({ sessionId, kind: source.kind, type: 'usage', usageMode: 'total', usage, ts: Date.now() });
    } catch {
      // The provider may create, rotate, or retire a transcript between hooks.
    } finally {
      source.reading = false;
    }
  }
}
