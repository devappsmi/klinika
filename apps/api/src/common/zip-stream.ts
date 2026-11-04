import { createHash } from 'node:crypto';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createDeflateRaw, crc32 } from 'node:zlib';

/**
 * A ZIP archive written as a stream (the full data export, FR-PLT-015): each file is deflated
 * as it is produced, its sizes and CRC follow it in a data descriptor, so nothing is held in
 * memory. ZIP64 records are added when the archive passes 4 GiB or 65,535 files; one file may
 * not exceed 4 GiB. Every file's SHA-256 is computed on the way, for the archive's manifest.
 */
export interface ZipFileInfo {
  path: string;
  bytes: number;
  sha256: string;
}

interface CentralEntry {
  name: Buffer;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
}

const U32 = 0xffffffff;
// A fixed DOS date and time (1980-01-01 00:00): the files' dates are in the manifest.
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const FLAGS = 0x0808; // bit 3: sizes in a data descriptor; bit 11: UTF-8 names

export class ZipStream {
  private offset = 0;
  private readonly entries: CentralEntry[] = [];

  /** `out` writes bytes to the destination and resolves when it may take more (backpressure). */
  constructor(private readonly out: (chunk: Buffer) => Promise<void>) {}

  private async emit(b: Buffer) {
    this.offset += b.length;
    await this.out(b);
  }

  /** One file, from text or bytes produced as it goes. */
  async file(path: string, source: AsyncIterable<string | Buffer> | Iterable<string | Buffer>): Promise<ZipFileInfo> {
    const name = Buffer.from(path, 'utf8');
    const offset = this.offset;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(FLAGS, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt16LE(name.length, 26);
    await this.emit(Buffer.concat([local, name]));

    let crc = 0;
    let size = 0;
    let compressed = 0;
    const sha = createHash('sha256');
    const tap = new Transform({
      transform(chunk: Buffer | string, _enc, cb) {
        const b = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
        crc = crc32(b, crc);
        size += b.length;
        sha.update(b);
        cb(null, b);
      },
    });
    const sink = new Writable({
      write: (chunk: Buffer, _enc, cb) => {
        compressed += chunk.length;
        this.emit(chunk).then(() => cb(), cb);
      },
    });
    await pipeline(Readable.from(source, { objectMode: false }), tap, createDeflateRaw({ level: 6 }), sink);
    if (size > U32 || compressed > U32) throw new Error(`${path}: a file in the archive may not exceed 4 GiB`);

    const desc = Buffer.alloc(16);
    desc.writeUInt32LE(0x08074b50, 0);
    desc.writeUInt32LE(crc >>> 0, 4);
    desc.writeUInt32LE(compressed, 8);
    desc.writeUInt32LE(size, 12);
    await this.emit(desc);
    this.entries.push({ name, crc: crc >>> 0, compressed, size, offset });
    return { path, bytes: size, sha256: sha.digest('hex') };
  }

  /** The central directory and the end records. */
  async finish(): Promise<void> {
    const cdStart = this.offset;
    for (const e of this.entries) {
      const far = e.offset > U32;
      const extra = far ? Buffer.alloc(12) : Buffer.alloc(0);
      if (far) {
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(8, 2);
        extra.writeBigUInt64LE(BigInt(e.offset), 4);
      }
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE(far ? 45 : 20, 4);
      c.writeUInt16LE(far ? 45 : 20, 6);
      c.writeUInt16LE(FLAGS, 8);
      c.writeUInt16LE(8, 10);
      c.writeUInt16LE(DOS_TIME, 12);
      c.writeUInt16LE(DOS_DATE, 14);
      c.writeUInt32LE(e.crc, 16);
      c.writeUInt32LE(e.compressed, 20);
      c.writeUInt32LE(e.size, 24);
      c.writeUInt16LE(e.name.length, 28);
      c.writeUInt16LE(extra.length, 30);
      c.writeUInt32LE(far ? U32 : e.offset, 42);
      await this.emit(Buffer.concat([c, e.name, extra]));
    }
    const cdSize = this.offset - cdStart;
    const n = this.entries.length;
    if (n > 0xffff || cdStart > U32 || cdSize > U32) {
      const z64At = this.offset;
      const rec = Buffer.alloc(56);
      rec.writeUInt32LE(0x06064b50, 0);
      rec.writeBigUInt64LE(44n, 4);
      rec.writeUInt16LE(45, 12);
      rec.writeUInt16LE(45, 14);
      rec.writeBigUInt64LE(BigInt(n), 24);
      rec.writeBigUInt64LE(BigInt(n), 32);
      rec.writeBigUInt64LE(BigInt(cdSize), 40);
      rec.writeBigUInt64LE(BigInt(cdStart), 48);
      const loc = Buffer.alloc(20);
      loc.writeUInt32LE(0x07064b50, 0);
      loc.writeBigUInt64LE(BigInt(z64At), 8);
      loc.writeUInt32LE(1, 16);
      await this.emit(Buffer.concat([rec, loc]));
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Math.min(n, 0xffff), 8);
    end.writeUInt16LE(Math.min(n, 0xffff), 10);
    end.writeUInt32LE(Math.min(cdSize, U32), 12);
    end.writeUInt32LE(Math.min(cdStart, U32), 16);
    await this.emit(end);
  }
}
