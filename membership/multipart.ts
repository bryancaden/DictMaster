function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  if (needle.length === 0 || haystack.length < needle.length) return -1;
  outer: for (let i = from; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

export interface MultipartFile {
  filename: string;
  type: string;
  data: Uint8Array;
}

/** Minimal multipart parser for a single receipt file. Workers-safe, no Node streams. */
export function parseMultipartFile(body: Uint8Array, contentType: string): MultipartFile | null {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = (match?.[1] || match?.[2] || '').trim();
  if (!boundary) return null;
  const delim = new TextEncoder().encode(`--${boundary}`);
  const headerSplit = new TextEncoder().encode('\r\n\r\n');
  let cursor = indexOfBytes(body, delim, 0);
  if (cursor < 0) return null;
  const decoder = new TextDecoder();

  while (cursor >= 0) {
    let start = cursor + delim.length;
    if (body[start] === 45 && body[start + 1] === 45) break;
    if (body[start] === 13 && body[start + 1] === 10) start += 2;
    const next = indexOfBytes(body, delim, start);
    if (next < 0) break;
    let end = next;
    if (end >= 2 && body[end - 2] === 13 && body[end - 1] === 10) end -= 2;
    const part = body.subarray(start, end);
    const sep = indexOfBytes(part, headerSplit);
    if (sep >= 0) {
      const headerText = decoder.decode(part.subarray(0, sep));
      const data = new Uint8Array(part.subarray(sep + 4));
      const disposition = /content-disposition:[^\n]*/i.exec(headerText)?.[0] ?? '';
      const isFile = /name="?receipt"?/i.test(disposition) || /filename=/i.test(disposition);
      if (isFile && data.length > 0) {
        const filename =
          /filename="([^"]*)"/i.exec(disposition)?.[1] ||
          /filename=([^;\s]+)/i.exec(disposition)?.[1] ||
          'receipt';
        const type =
          /content-type:\s*([^\r\n;]+)/i.exec(headerText)?.[1]?.trim() ||
          'application/octet-stream';
        return { filename, type, data };
      }
    }
    cursor = next;
  }
  return null;
}

export function sniffReceipt(
  data: Uint8Array,
): { ext: string; contentType: string } | null {
  if (data.length >= 5 && data[0] === 0x25 && data[1] === 0x50 && data[2] === 0x44 && data[3] === 0x46) {
    return { ext: 'pdf', contentType: 'application/pdf' };
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { ext: 'jpg', contentType: 'image/jpeg' };
  }
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47
  ) {
    return { ext: 'png', contentType: 'image/png' };
  }
  if (
    data.length >= 12 &&
    data[0] === 0x52 &&
    data[1] === 0x49 &&
    data[2] === 0x46 &&
    data[3] === 0x46 &&
    data[8] === 0x57 &&
    data[9] === 0x45 &&
    data[10] === 0x42 &&
    data[11] === 0x50
  ) {
    return { ext: 'webp', contentType: 'image/webp' };
  }
  return null;
}
