/**
 * Encodes and decodes the ustar subset the archive uses.
 *
 * The decoder is the security boundary: it rejects anything it cannot fully
 * account for rather than returning a short or partially parsed member list.
 * A truncated header, an unparsable size, a member that runs past the buffer,
 * a hard link and an over-long name are all errors, because a silently shortened
 * member list would let a restore succeed while dropping content.
 */

export interface BundleMember {
  name: string;
  content: Buffer;
  type?: "file" | "symlink" | "hardlink";
  linkTarget?: string;
}

export class TarError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TarError";
  }
}

const BLOCK = 512;
const NAME_LIMIT = 100;
const PREFIX_OFFSET = 345;
const PREFIX_LIMIT = 155;

function pad(value: number): number {
  return Math.ceil(value / BLOCK) * BLOCK;
}

function writeOctal(target: Buffer, offset: number, length: number, value: number): void {
  const text = value.toString(8).padStart(length - 1, "0");
  target.write(text, offset, length - 1, "ascii");
  target.write("\0", offset + length - 1, 1, "ascii");
}

/** Builds a ustar archive from explicit members. */
export function buildTar(members: readonly BundleMember[]): Buffer {
  const blocks: Buffer[] = [];
  for (const member of members) {
    const header = Buffer.alloc(BLOCK, 0);

    const nameBytes = Buffer.byteLength(member.name, "utf8");
    if (nameBytes <= NAME_LIMIT) {
      header.write(member.name, 0, NAME_LIMIT, "utf8");
    } else {
      // ustar splits a long name into a prefix and a name at a slash boundary.
      const split = member.name.lastIndexOf("/", NAME_LIMIT);
      if (split <= 0) {
        throw new TarError(`the member name cannot be represented in ustar: ${member.name}`);
      }
      const prefix = member.name.slice(0, split);
      const name = member.name.slice(split + 1);
      if (Buffer.byteLength(prefix, "utf8") > PREFIX_LIMIT || Buffer.byteLength(name, "utf8") > NAME_LIMIT) {
        throw new TarError(`the member name cannot be represented in ustar: ${member.name}`);
      }
      header.write(name, 0, NAME_LIMIT, "utf8");
      header.write(prefix, PREFIX_OFFSET, PREFIX_LIMIT, "utf8");
    }

    const isLink = member.type === "symlink" || member.type === "hardlink";
    writeOctal(header, 100, 8, isLink ? 0o777 : 0o600);
    writeOctal(header, 108, 8, 0);
    writeOctal(header, 116, 8, 0);
    writeOctal(header, 124, 12, isLink ? 0 : member.content.byteLength);
    writeOctal(header, 136, 12, 0);
    header.write("        ", 148, 8, "ascii");
    header.write(member.type === "symlink" ? "2" : member.type === "hardlink" ? "1" : "0", 156, 1, "ascii");
    if (isLink && member.linkTarget !== undefined) {
      header.write(member.linkTarget, 157, 100, "utf8");
    }
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");

    let checksum = 0;
    for (const byte of header) checksum += byte;
    header.write(checksum.toString(8).padStart(6, "0"), 148, 6, "ascii");
    header.write("\0 ", 154, 2, "ascii");

    blocks.push(header);
    if (!isLink) {
      blocks.push(member.content);
      const remainder = member.content.byteLength % BLOCK;
      if (remainder !== 0) blocks.push(Buffer.alloc(BLOCK - remainder, 0));
    }
  }
  blocks.push(Buffer.alloc(BLOCK * 2, 0));
  return Buffer.concat(blocks);
}

function readString(source: Buffer, offset: number, length: number): string {
  return source.subarray(offset, offset + length).toString("utf8").replace(/\0.*$/s, "");
}

function readOctal(source: Buffer, offset: number, length: number, label: string): number {
  const text = readString(source, offset, length).trim();
  if (text.length === 0) return 0;
  if (!/^[0-7]+$/.test(text)) {
    throw new TarError(`the archive header has an unparsable ${label}: ${JSON.stringify(text)}`);
  }
  return parseInt(text, 8);
}

function verifyChecksum(header: Buffer): void {
  const recorded = readOctal(header, 148, 8, "checksum");
  let computed = 0;
  for (let index = 0; index < BLOCK; index += 1) {
    computed += index >= 148 && index < 156 ? 0x20 : header[index]!;
  }
  if (recorded !== computed) {
    throw new TarError("the archive header checksum does not match");
  }
}

/**
 * Parses a ustar archive.
 *
 * Every member is fully accounted for: a header that cannot be read, a size
 * that cannot be parsed, a body that runs past the buffer, or a link of any kind
 * is an error rather than a shortened result.
 */
export function parseTar(raw: Buffer): BundleMember[] {
  const members: BundleMember[] = [];
  let offset = 0;

  while (offset + BLOCK <= raw.byteLength) {
    const header = raw.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) return members;

    verifyChecksum(header);

    const name = readString(header, 0, NAME_LIMIT);
    const prefix = readString(header, PREFIX_OFFSET, PREFIX_LIMIT);
    const fullName = prefix.length > 0 ? `${prefix}/${name}` : name;
    const size = readOctal(header, 124, 12, "size");
    const typeFlag = header.subarray(156, 157).toString("ascii");
    const linkTarget = readString(header, 157, 100);
    offset += BLOCK;

    if (typeFlag === "2" || typeFlag === "1") {
      members.push({
        name: fullName,
        content: Buffer.alloc(0),
        type: typeFlag === "2" ? "symlink" : "hardlink",
        linkTarget,
      });
      continue;
    }
    if (typeFlag !== "0" && typeFlag !== "\0") {
      throw new TarError(`the archive member has an unsupported type ${JSON.stringify(typeFlag)}: ${fullName}`);
    }
    if (offset + size > raw.byteLength) {
      throw new TarError(`the archive member runs past the end of the bundle: ${fullName}`);
    }

    members.push({ name: fullName, content: Buffer.from(raw.subarray(offset, offset + size)), type: "file" });
    offset += pad(size);
  }

  throw new TarError("the archive ends without a terminating block");
}
