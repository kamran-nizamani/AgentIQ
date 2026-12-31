import { crc32, inflateRawSync } from "node:zlib";

/** Extract one named UTF-8 member from a ZIP archive without trusting archive paths. */
export function readZipTextMember(archive: Uint8Array, memberName: string, maxUncompressedBytes = 2_000_000): string | null {
  const bytes = Buffer.from(archive);
  const min = Math.max(0, bytes.length - 65_557);
  let end = -1;
  for (let offset = bytes.length - 22; offset >= min; offset--) {
    if (bytes.readUInt32LE(offset) === 0x06054b50) { end = offset; break; }
  }
  if (end < 0) throw new Error("Invalid ZIP archive: end-of-central-directory record is missing.");
  const entries = bytes.readUInt16LE(end + 10);
  const centralSize = bytes.readUInt32LE(end + 12);
  const centralOffset = bytes.readUInt32LE(end + 16);
  if (centralOffset + centralSize > end || entries > 500) throw new Error("Invalid ZIP archive: central directory bounds are invalid.");
  const centralEnd = centralOffset + centralSize;
  let cursor = centralOffset;
  let result: string | null = null;
  for (let i = 0; i < entries; i++) {
    if (cursor + 46 > centralEnd || bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error("Invalid ZIP archive: malformed central directory entry.");
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const checksum = bytes.readUInt32LE(cursor + 16);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const uncompressedSize = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > centralEnd) throw new Error("Invalid ZIP archive: central directory entry is truncated.");
    const filename = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = filename.toString("utf8");
    cursor = next;
    if (name !== memberName) continue;
    if (result !== null) throw new Error("Invalid ZIP archive: duplicate evidence member.");
    if (uncompressedSize > maxUncompressedBytes || compressedSize > bytes.length) throw new Error("Evidence artifact member exceeds the allowed size.");
    if (localOffset + 30 > centralOffset || bytes.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("Invalid ZIP archive: local file header is malformed.");
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    if (dataOffset + compressedSize > centralOffset) throw new Error("Invalid ZIP archive: member data is truncated.");
    if (!bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength).equals(filename)) throw new Error("Invalid ZIP archive: local file name differs from the central directory.");
    if (bytes.readUInt16LE(localOffset + 8) !== method) throw new Error("Invalid ZIP archive: local compression method differs from the central directory.");
    // Bit 3 permits zero CRC/size fields in the local header because the
    // central directory supplies them after streaming with a data descriptor.
    const hasDescriptor = (flags & 8) !== 0;
    if (((bytes.readUInt16LE(localOffset + 6) & 8) !== 0) !== hasDescriptor) {
      throw new Error("Invalid ZIP archive: local data descriptor flag differs from the central directory.");
    }
    if (!hasDescriptor && (bytes.readUInt32LE(localOffset + 14) !== checksum ||
        bytes.readUInt32LE(localOffset + 18) !== compressedSize ||
        bytes.readUInt32LE(localOffset + 22) !== uncompressedSize)) {
      throw new Error("Invalid ZIP archive: local CRC or size differs from the central directory.");
    }
    const compressed = bytes.subarray(dataOffset, dataOffset + compressedSize);
    let plain: Buffer;
    if (method === 0) plain = Buffer.from(compressed);
    else if (method === 8) plain = inflateRawSync(compressed, { maxOutputLength: maxUncompressedBytes });
    else throw new Error("Evidence artifact uses an unsupported ZIP compression method.");
    if (plain.length > maxUncompressedBytes || plain.length !== uncompressedSize) throw new Error("Evidence artifact member size is invalid.");
    if (crc32(plain) !== checksum) throw new Error("Evidence artifact member CRC does not match its bytes.");
    try {
      result = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(plain);
    } catch {
      throw new Error("Evidence artifact member is not valid UTF-8.");
    }
  }
  // Do not return an early match before checking the entire declared directory.
  if (cursor !== centralEnd) throw new Error("Invalid ZIP archive: central directory size is inconsistent.");
  return result;
}


/** Read bounded text members from a GitHub Actions log ZIP without extracting paths to disk. */
export function readZipTextMembers(
  archive: Uint8Array,
  maxArchiveBytes = 10_000_000,
  maxTotalTextBytes = 2_000_000,
): Array<{ name: string; text: string }> {
  const bytes = Buffer.from(archive);
  if (bytes.length > maxArchiveBytes) throw new Error("ZIP archive exceeds the allowed size.");
  const min = Math.max(0, bytes.length - 65_557);
  let end = -1;
  for (let offset = bytes.length - 22; offset >= min; offset--) {
    if (bytes.readUInt32LE(offset) === 0x06054b50) { end = offset; break; }
  }
  if (end < 0) throw new Error("Invalid ZIP archive: end-of-central-directory record is missing.");
  const entries = bytes.readUInt16LE(end + 10);
  const centralSize = bytes.readUInt32LE(end + 12);
  const centralOffset = bytes.readUInt32LE(end + 16);
  if (centralOffset + centralSize > end || entries > 500) throw new Error("Invalid ZIP archive: central directory bounds are invalid.");
  const centralEnd = centralOffset + centralSize;
  const result: Array<{ name: string; text: string }> = [];
  const seen = new Set<string>();
  let totalTextBytes = 0;
  let cursor = centralOffset;
  for (let i = 0; i < entries; i++) {
    if (cursor + 46 > centralEnd || bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error("Invalid ZIP archive: malformed central directory entry.");
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const checksum = bytes.readUInt32LE(cursor + 16);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const uncompressedSize = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > centralEnd) throw new Error("Invalid ZIP archive: central directory entry is truncated.");
    const filename = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = filename.toString("utf8");
    cursor = next;
    if (!/\.txt$/i.test(name) || name.startsWith("/") || name.split(/[\\/]/).some((part) => part === "..")) continue;
    if (seen.has(name)) throw new Error("Invalid ZIP archive: duplicate log member.");
    seen.add(name);
    // Returning a prefix of the archive would let the collector mistake an
    // incomplete log for a fully observed job. Fail the selected job instead.
    if (totalTextBytes + uncompressedSize > maxTotalTextBytes || compressedSize > bytes.length) throw new Error("Log archive exceeds the allowed text size.");
    if (localOffset + 30 > centralOffset || bytes.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("Invalid ZIP archive: local file header is malformed.");
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    if (dataOffset + compressedSize > centralOffset) throw new Error("Invalid ZIP archive: member data is truncated.");
    if (!bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength).equals(filename)) throw new Error("Invalid ZIP archive: local file name differs from the central directory.");
    if (bytes.readUInt16LE(localOffset + 8) !== method) throw new Error("Invalid ZIP archive: local compression method differs from the central directory.");
    const hasDescriptor = (flags & 8) !== 0;
    if (((bytes.readUInt16LE(localOffset + 6) & 8) !== 0) !== hasDescriptor) {
      throw new Error("Invalid ZIP archive: local data descriptor flag differs from the central directory.");
    }
    if (!hasDescriptor && (bytes.readUInt32LE(localOffset + 14) !== checksum ||
        bytes.readUInt32LE(localOffset + 18) !== compressedSize ||
        bytes.readUInt32LE(localOffset + 22) !== uncompressedSize)) {
      throw new Error("Invalid ZIP archive: local CRC or size differs from the central directory.");
    }
    const compressed = bytes.subarray(dataOffset, dataOffset + compressedSize);
    let plain: Buffer;
    if (method === 0) plain = Buffer.from(compressed);
    else if (method === 8) plain = inflateRawSync(compressed, { maxOutputLength: maxTotalTextBytes });
    else throw new Error("Log archive uses an unsupported ZIP compression method.");
    if (plain.length !== uncompressedSize) throw new Error("Invalid ZIP archive: member size is invalid.");
    if (crc32(plain) !== checksum) throw new Error("Log archive member CRC does not match its bytes.");
    try {
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      result.push({ name: decoder.decode(filename), text: decoder.decode(plain) });
    } catch {
      throw new Error("Log archive member is not valid UTF-8.");
    }
    totalTextBytes += plain.length;
  }
  if (cursor !== centralEnd) throw new Error("Invalid ZIP archive: central directory size is inconsistent.");
  return result;
}
