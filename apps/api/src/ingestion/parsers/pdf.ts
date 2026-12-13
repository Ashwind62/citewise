import { createRequire } from "node:module";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextItem } from "pdfjs-dist/types/src/display/api";
import type { Block, ParsedDocument } from "../blocks";
import { IngestionError } from "../errors";
import { markdownToBlocks } from "./markdown";
import { layoutPages, type PageText, type TextFragment } from "./pdf-layout";

const require = createRequire(import.meta.url);
const pdfjsRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
// pdf.js insists on a trailing FORWARD slash, even on Windows.
const STANDARD_FONTS = `${path.join(pdfjsRoot, "standard_fonts").replace(/\\/g, "/")}/`;

/** Below this many non-space characters a page is treated as scanned / image-only. */
const MIN_PAGE_CHARS = 30;
/** Above this share of replacement/private-use glyphs the text layer is unusable. */
const MAX_GARBLED_RATIO = 0.1;

export interface PdfParseOptions {
  maxPages: number;
  maxVisionPages: number;
  /** Transcribes one single-page PDF to markdown. Omit to disable the vision fallback. */
  transcribePage?: (singlePagePdf: Uint8Array, pageNumber: number) => Promise<string>;
  onProgress?: (done: number, total: number) => Promise<void> | void;
}

export async function parsePdf(buf: Buffer, opts: PdfParseOptions): Promise<ParsedDocument> {
  const loadingTask = getDocument({
    data: new Uint8Array(buf), // pdf.js takes ownership of the array; never hand it our Buffer
    // (pdf.js v6 no longer has an eval code path at all, so there is no isEvalSupported flag to turn off.)
    enableXfa: false, // don't execute XFA form logic from untrusted documents
    disableFontFace: true,
    useSystemFonts: false,
    standardFontDataUrl: STANDARD_FONTS,
    verbosity: 0,
  });

  let doc;
  try {
    doc = await loadingTask.promise;
  } catch (err) {
    const name = (err as { name?: string }).name;
    if (name === "PasswordException") throw new IngestionError("PDF_ENCRYPTED", "This PDF is password-protected. Remove the password and upload it again.");
    throw new IngestionError("PDF_CORRUPT", "This PDF could not be opened. It may be damaged.");
  }

  try {
    const total = doc.numPages;
    if (total > opts.maxPages) {
      throw new IngestionError("TOO_MANY_PAGES", `This PDF has ${total} pages; the limit is ${opts.maxPages}.`);
    }

    const pages: PageText[] = [];
    for (let n = 1; n <= total; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const fragments: TextFragment[] = [];
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const t = item as TextItem;
        if (!t.str) continue;
        const [, , c, d, e, f] = t.transform as number[];
        // convertToViewportPoint handles page rotation, crop-box offsets and the y-axis flip.
        const [x, y] = viewport.convertToViewportPoint(e!, f!) as [number, number];
        fragments.push({ text: t.str, x, y, width: Math.abs(t.width), fontSize: Math.hypot(c!, d!) || t.height });
      }
      pages.push({ page: n, width: viewport.width, height: viewport.height, fragments });
      page.cleanup();
      if (n % 10 === 0 || n === total) await opts.onProgress?.(n, total);
    }

    const layouts = layoutPages(pages);
    const needsVision = layouts
      .filter((l) => l.charCount < MIN_PAGE_CHARS || l.garbledRatio > MAX_GARBLED_RATIO)
      .map((l) => l.page);

    const transcribed = new Map<number, Block[]>();
    const unreadable: number[] = [];
    if (needsVision.length > 0) {
      const canTranscribe = opts.transcribePage ? needsVision.slice(0, opts.maxVisionPages) : [];
      unreadable.push(...needsVision.filter((p) => !canTranscribe.includes(p)));
      if (canTranscribe.length > 0) {
        const source = await PDFDocument.load(buf, { updateMetadata: false });
        for (const pageNumber of canTranscribe) {
          try {
            const single = await PDFDocument.create();
            const [copied] = await single.copyPages(source, [pageNumber - 1]);
            single.addPage(copied!);
            const markdown = await opts.transcribePage!(await single.save(), pageNumber);
            const blocks = markdownToBlocks(markdown, pageNumber, "vision");
            if (blocks.length > 0) transcribed.set(pageNumber, blocks);
            else unreadable.push(pageNumber); // genuinely blank page
          } catch {
            unreadable.push(pageNumber);
          }
        }
      }
    }

    const blocks: Block[] = layouts.flatMap((l) => transcribed.get(l.page) ?? (needsVision.includes(l.page) ? [] : l.blocks));
    if (blocks.length === 0) {
      throw new IngestionError(
        "NO_TEXT_FOUND",
        "No readable text was found in this PDF. If it is a scan, the pages could not be transcribed.",
      );
    }

    return {
      blocks,
      pageCount: total,
      transcribedPages: [...transcribed.keys()].sort((a, b) => a - b),
      unreadablePages: unreadable.sort((a, b) => a - b),
    };
  } finally {
    await loadingTask.destroy();
  }
}
