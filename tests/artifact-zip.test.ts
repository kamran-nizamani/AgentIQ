import { crc32, deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readZipTextMember, readZipTextMembers } from "../src/artifact-zip.js";

function zipSingle(name: string, value: string, method = 0, descriptor = false): Uint8Array {
  const filename = Buffer.from(name, "utf8");
  const data = Buffer.from(value, "utf8");
  const compressed = method === 8 ? deflateRawSync(data) : data;
  const checksum = crc32(data);
  const tail = descriptor ? Buffer.alloc(16) : Buffer.alloc(0);
  if (descriptor) {
    tail.writeUInt32LE(0x08074b50, 0);
    tail.writeUInt32LE(checksum, 4);
    tail.writeUInt32LE(compressed.length, 8);
    tail.writeUInt32LE(data.length, 12);
  }
  const local = Buffer.alloc(30 + filename.length + compressed.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(descriptor ? 8 : 0, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(descriptor ? 0 : checksum, 14);
  local.writeUInt32LE(descriptor ? 0 : compressed.length, 18);
  local.writeUInt32LE(descriptor ? 0 : data.length, 22);
  local.writeUInt16LE(filename.length, 26);
  filename.copy(local, 30);
  compressed.copy(local, 30 + filename.length);

  const central = Buffer.alloc(46 + filename.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(descriptor ? 8 : 0, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(filename.length, 28);
  filename.copy(central, 46);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length + tail.length, 16);
  return Buffer.concat([local, tail, central, end]);
}

describe("readZipTextMember", () => {
  it("reads the requested UTF-8 file from an artifact archive", () => {
    const archive = zipSingle("agentiq-evidence.json", '{"schemaVersion":"1.0"}');
    expect(readZipTextMember(archive, "agentiq-evidence.json")).toBe('{"schemaVersion":"1.0"}');
  });

  it("does not return unrelated archive members", () => {
    expect(readZipTextMember(zipSingle("other.txt", "no"), "agentiq-evidence.json")).toBeNull();
  });

  it("rejects malformed ZIP input", () => {
    expect(() => readZipTextMember(Buffer.from("not a zip"), "agentiq-evidence.json")).toThrow(/Invalid ZIP archive/);
  });

  it("rejects a local file name that disagrees with the central directory", () => {
    const bytes = Buffer.from(zipSingle("report.json", "{}"));
    bytes[30] = "x".charCodeAt(0);
    expect(() => readZipTextMember(bytes, "report.json")).toThrow(/local.*name/i);
  });

  it("rejects a matching member before a truncated central directory suffix", () => {
    const bytes = Buffer.from(zipSingle("report.json", "{}"));
    const end = bytes.length - 22;
    bytes.writeUInt16LE(2, end + 8);
    bytes.writeUInt16LE(2, end + 10);
    expect(() => readZipTextMember(bytes, "report.json")).toThrow(/central directory/i);
  });

  it("rejects invalid UTF-8 rather than silently replacing bytes", () => {
    const bytes = Buffer.from(zipSingle("report.json", '{"label":"x"}'));
    const offset = 30 + Buffer.byteLength("report.json");
    bytes[offset + Buffer.byteLength('{"label":"')] = 0xff;
    const central = bytes.readUInt32LE(bytes.length - 6);
    const checksum = crc32(bytes.subarray(offset, central));
    bytes.writeUInt32LE(checksum, 14);
    bytes.writeUInt32LE(checksum, central + 16);
    expect(() => readZipTextMember(bytes, "report.json")).toThrow(/UTF-8/i);
    expect(readZipTextMember(zipSingle("report.json", '{"label":"سنڌي 🚀 �"}'), "report.json"))
      .toBe('{"label":"سنڌي 🚀 �"}');
  });

  it("rejects a stored member whose valid-looking JSON was corrupted", () => {
    const bytes = Buffer.from(zipSingle("report.json", '{"value":1}'));
    bytes[30 + Buffer.byteLength("report.json") + Buffer.byteLength('{"value":')] = 0x32;
    expect(() => readZipTextMember(bytes, "report.json")).toThrow(/CRC/i);
  });

  it("rejects a deflated member whose central CRC does not match its bytes", () => {
    const bytes = Buffer.from(zipSingle("report.json", '{"value":1}', 8, true));
    const central = bytes.readUInt32LE(bytes.length - 6);
    bytes.writeUInt32LE((bytes.readUInt32LE(central + 16) ^ 1) >>> 0, central + 16);
    expect(() => readZipTextMember(bytes, "report.json")).toThrow(/CRC/i);
  });

  it.each([14, 18, 22])("rejects inconsistent local CRC or size at offset %i", (offset) => {
    const bytes = Buffer.from(zipSingle("report.json", '{"value":1}'));
    bytes.writeUInt32LE((bytes.readUInt32LE(offset) ^ 1) >>> 0, offset);
    expect(() => readZipTextMember(bytes, "report.json")).toThrow(/local.*(CRC|size)/i);
  });

  it("rejects conflicting local and central descriptor flags", () => {
    const bytes = Buffer.from(zipSingle("report.json", '{"value":1}'));
    bytes.writeUInt16LE(8, 6);
    expect(() => readZipTextMember(bytes, "report.json")).toThrow(/local.*descriptor/i);
  });

  it("preserves valid deflated records with a data descriptor", () => {
    const text = '{"label":"سنڌي 🚀"}';
    expect(readZipTextMember(zipSingle("report.json", text, 8, true), "report.json")).toBe(text);
    expect(readZipTextMember(zipSingle("report.json", text, 8), "report.json")).toBe(text);
  });

  it("rejects oversized evidence members", () => {
    expect(() => readZipTextMember(zipSingle("agentiq-evidence.json", "12345"), "agentiq-evidence.json", 4)).toThrow(/exceeds the allowed size/);
  });
});


describe("readZipTextMembers", () => {
  it("reads text logs from a bounded GitHub Actions log archive", () => {
    const archive = zipSingle("0_Test_job.txt", "Tests 12 passed (12)");
    expect(readZipTextMembers(archive)).toEqual([{ name: "0_Test_job.txt", text: "Tests 12 passed (12)" }]);
  });

  it("rejects corrupted stored log bytes", () => {
    const bytes = Buffer.from(zipSingle("test.txt", "Tests: 1 failed, 2 passed, 3 total"));
    Buffer.from("Tests: 0 failed, 3 passed, 3 total").copy(bytes, 30 + Buffer.byteLength("test.txt"));
    expect(() => readZipTextMembers(bytes)).toThrow(/CRC/i);
  });

  it("rejects mismatched local header and central directory information", () => {
    for (const offset of [8, 14, 18, 22, 30]) {
      const bytes = Buffer.from(zipSingle("test.txt", "log"));
      bytes[offset] ^= 1;
      expect(() => readZipTextMembers(bytes)).toThrow();
    }
  });

  it("rejects malformed UTF-8 even if its checksum matches", () => {
    const bytes = Buffer.from(zipSingle("test.txt", "x"));
    const offset = 30 + Buffer.byteLength("test.txt");
    bytes[offset] = 0xff;
    const central = bytes.readUInt32LE(bytes.length - 6);
    const checksum = crc32(bytes.subarray(offset, central));
    bytes.writeUInt32LE(checksum, 14);
    bytes.writeUInt32LE(checksum, central + 16);
    expect(() => readZipTextMembers(bytes)).toThrow(/UTF-8/i);
  });

  it("preserves deflated descriptor log text", () => {
    expect(readZipTextMembers(zipSingle("test.txt", "سنڌي 🚀 �", 8, true)))
      .toEqual([{ name: "test.txt", text: "سنڌي 🚀 �" }]);
  });

  it("enforces the archive size limit before parsing", () => {
    expect(() => readZipTextMembers(zipSingle("0_Test_job.txt", "log"), 4)).toThrow(/archive exceeds the allowed size/);
  });

  it("returns no extracted log files when the archive contains only non-text members", () => {
    expect(readZipTextMembers(zipSingle("metadata.json", "{}"))).toEqual([]);
  });
});
