import mammoth from "mammoth";
import { parse, type HTMLElement, type Node } from "node-html-parser";
import { cleanText, normalizeRows, type Block, type ParsedDocument } from "../blocks";
import { IngestionError } from "../errors";

/**
 * DOCX -> semantic HTML (mammoth) -> blocks. We walk the HTML ourselves instead of converting to
 * markdown with a library, because common converters silently drop tables without a <th> header
 * row — which is how almost every Word table is authored.
 *
 * DOCX has no fixed pages, so blocks carry page = null; citations point to the section heading.
 */
export async function parseDocx(buf: Buffer): Promise<ParsedDocument> {
  let html: string;
  try {
    ({ value: html } = await mammoth.convertToHtml({ buffer: buf }, { ignoreEmptyParagraphs: true }));
  } catch {
    throw new IngestionError("UNSUPPORTED_TYPE", "This Word document could not be read. It may be damaged.");
  }

  const blocks: Block[] = [];
  const root = parse(html);

  const visit = (node: Node) => {
    if (node.nodeType !== 1) return; // element nodes only; loose text is inside <p>
    const el = node as HTMLElement;
    const tag = el.tagName?.toLowerCase();

    if (tag && /^h[1-6]$/.test(tag)) {
      const text = cleanText(el.text);
      if (text) blocks.push({ type: "heading", level: Number(tag[1]), text, page: null, source: "text" });
      return;
    }
    if (tag === "p") {
      const text = cleanText(el.text);
      if (text) blocks.push({ type: "paragraph", text, page: null, source: "text" });
      return;
    }
    if (tag === "li") {
      // Keep the item's own text; nested lists are visited as their own items.
      const own = cleanText(
        el.childNodes
          .filter((c) => !(c.nodeType === 1 && ["ul", "ol"].includes((c as HTMLElement).tagName?.toLowerCase())))
          .map((c) => c.text)
          .join(" "),
      );
      if (own) blocks.push({ type: "paragraph", text: `• ${own}`, page: null, source: "text" });
      el.querySelectorAll(":scope > ul > li, :scope > ol > li").forEach(visit);
      return;
    }
    if (tag === "table") {
      const rows = el
        .querySelectorAll("tr")
        // only rows of THIS table, not of tables nested inside its cells
        .filter((tr) => tr.closest("table") === el)
        .map((tr) => tr.querySelectorAll("td, th").filter((td) => td.closest("tr") === tr).map((td) => cleanText(td.text)))
        .filter((r) => r.some((c) => c.length > 0));
      if (rows.length === 1) {
        blocks.push({ type: "paragraph", text: rows[0]!.join(" | "), page: null, source: "text" });
      } else if (rows.length > 1) {
        blocks.push({ type: "table", rows: normalizeRows(rows), page: null, source: "text" });
      }
      return;
    }
    el.childNodes.forEach(visit);
  };
  root.childNodes.forEach(visit);

  if (blocks.length === 0) throw new IngestionError("NO_TEXT_FOUND", "This Word document contains no readable text.");
  return { blocks, pageCount: null, transcribedPages: [], unreadablePages: [] };
}
