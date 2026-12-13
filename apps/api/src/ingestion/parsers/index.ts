import type { SupportedMimeType } from "@citewise/shared";
import type { ParsedDocument } from "../blocks";
import { IngestionError } from "../errors";
import { parseDocx } from "./docx";
import { markdownToBlocks } from "./markdown";
import { parsePdf, type PdfParseOptions } from "./pdf";

export async function parseDocument(
  buf: Buffer,
  mimeType: SupportedMimeType,
  pdfOptions: PdfParseOptions,
): Promise<ParsedDocument> {
  switch (mimeType) {
    case "application/pdf":
      return parsePdf(buf, pdfOptions);
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      return parseDocx(buf);
    case "text/plain":
    case "text/markdown": {
      const text = buf.toString("utf8").replace(/^﻿/, "");
      const blocks = markdownToBlocks(text, null);
      if (blocks.length === 0) throw new IngestionError("NO_TEXT_FOUND", "This file is empty.");
      return { blocks, pageCount: null, transcribedPages: [], unreadablePages: [] };
    }
  }
}
