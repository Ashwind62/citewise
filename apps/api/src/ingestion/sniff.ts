import type { SupportedMimeType } from "@citewise/shared";

/**
 * Decide the file type from its BYTES, not its name or the browser-reported Content-Type —
 * both are attacker-controlled. Returns null for anything we don't support.
 */
export function sniffMimeType(buf: Buffer, filename: string): SupportedMimeType | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";

  // DOCX is a ZIP container that holds word/document.xml. Checking the ZIP magic AND the
  // presence of that entry name avoids accepting arbitrary ZIPs (xlsx, jar, …) as Word files.
  if (buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    return buf.includes("word/document.xml", 0, "latin1") ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : null;
  }

  // Plain text: must decode as UTF-8 and contain essentially no binary control bytes.
  if (looksLikeUtf8Text(buf)) {
    return /\.(md|markdown)$/i.test(filename) ? "text/markdown" : "text/plain";
  }
  return null;
}

function looksLikeUtf8Text(buf: Buffer): boolean {
  if (buf.length === 0) return false;
  const sample = buf.subarray(0, Math.min(buf.length, 64 * 1024));
  let control = 0;
  for (const b of sample) {
    if (b === 0) return false;
    if (b < 0x09 || (b > 0x0d && b < 0x20)) control++;
  }
  if (control / sample.length > 0.01) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(sample.subarray(0, safeUtf8Boundary(sample)));
    return true;
  } catch {
    return false;
  }
}

/** Don't fail validation just because the 64 KiB sample cut a multi-byte character in half. */
function safeUtf8Boundary(b: Buffer): number {
  let end = b.length;
  for (let i = 1; i <= 3 && end - i >= 0; i++) {
    const byte = b[end - i]!;
    if ((byte & 0xc0) === 0xc0) return end - i; // start of a multi-byte sequence: cut before it
    if ((byte & 0x80) === 0) break;
  }
  return end;
}
