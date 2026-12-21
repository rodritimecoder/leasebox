export type ZipEntry = {
  path: string;
  data: Uint8Array;
};

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let j = 0; j < 8; j += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] ?? 0;
    c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const buildZip = (entries: ZipEntry[]): Uint8Array => {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.path);
    const data = entry.data;
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    localParts.push(local, data);
    centralParts.push(central);
    offset += local.length + data.length;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const out = new Uint8Array(offset + centralSize + end.length);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.length;
  }
  out.set(end, pos);
  return out;
};

const inflateRaw = async (compressed: Uint8Array): Promise<Uint8Array> => {
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  await writer.write(copy);
  await writer.close();
  const buffer = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(buffer);
};

export type ZipParseResult =
  | { ok: true; entries: ZipEntry[] }
  | { ok: false; error: string };

export const isSafeZipPath = (raw: string): boolean => {
  if (raw.length === 0 || raw.length > 512) return false;
  if (raw.startsWith("/") || raw.includes("\\")) return false;
  if (raw.includes("\0")) return false;
  const segments = raw.split("/");
  if (segments.some((seg) => seg.length === 0 || seg === "." || seg === "..")) {
    return false;
  }
  if (raw === "_chats" || raw.startsWith("_chats/")) return false;
  if (raw === "_linked" || raw.startsWith("_linked/")) return false;
  return true;
};

export const parseZip = async (
  buffer: Uint8Array,
  maxEntries: number,
  maxFileBytes: number,
): Promise<ZipParseResult> => {
  if (buffer.length < 22) {
    return { ok: false, error: "invalid zip: buffer too short" };
  }

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const minPos = Math.max(0, buffer.length - 65557);
  let eocdPos = -1;
  for (let i = buffer.length - 22; i >= minPos; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    return { ok: false, error: "invalid zip: missing end-of-central-directory" };
  }

  const entryCount = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  if (entryCount > maxEntries) {
    return { ok: false, error: `zip has too many entries (max ${maxEntries})` };
  }
  if (cdOffset + cdSize > buffer.length) {
    return { ok: false, error: "invalid zip: central directory out of bounds" };
  }

  const seen = new Set<string>();
  const entries: ZipEntry[] = [];
  let pos = cdOffset;

  for (let i = 0; i < entryCount; i += 1) {
    if (pos + 46 > buffer.length || view.getUint32(pos, true) !== 0x02014b50) {
      return { ok: false, error: "invalid zip: corrupt central directory entry" };
    }
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);

    const nameEnd = pos + 46 + nameLen;
    if (nameEnd > buffer.length) {
      return { ok: false, error: "invalid zip: entry name out of bounds" };
    }
    const rawName = decoder.decode(buffer.subarray(pos + 46, nameEnd));
    pos = nameEnd + extraLen + commentLen;

    if (rawName.endsWith("/")) continue;
    if (rawName.startsWith("__MACOSX/") || rawName.endsWith("/.DS_Store") || rawName === ".DS_Store") {
      continue;
    }
    if (!isSafeZipPath(rawName)) {
      return { ok: false, error: `unsafe path in zip: ${rawName}` };
    }
    if (seen.has(rawName)) {
      return { ok: false, error: `duplicate path in zip: ${rawName}` };
    }
    if (uncompressedSize > maxFileBytes) {
      return { ok: false, error: `file exceeds maxFileBytes (${maxFileBytes}): ${rawName}` };
    }
    seen.add(rawName);

    if (localOffset + 30 > buffer.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      return { ok: false, error: `invalid zip: corrupt local header for ${rawName}` };
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) {
      return { ok: false, error: `invalid zip: data out of bounds for ${rawName}` };
    }
    const rawSlice = buffer.subarray(dataStart, dataEnd);

    let data: Uint8Array;
    if (method === 0) {
      data = rawSlice;
    } else if (method === 8) {
      try {
        data = await inflateRaw(rawSlice);
      } catch {
        return { ok: false, error: `failed to decompress entry: ${rawName}` };
      }
    } else {
      return { ok: false, error: `unsupported compression method (${method}) for ${rawName}` };
    }

    if (data.length > maxFileBytes) {
      return { ok: false, error: `decompressed file exceeds maxFileBytes (${maxFileBytes}): ${rawName}` };
    }
    entries.push({ path: rawName, data });
  }

  return { ok: true, entries };
};
