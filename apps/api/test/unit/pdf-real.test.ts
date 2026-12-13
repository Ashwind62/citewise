import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { chunkBlocks } from "../../src/ingestion/chunker";
import { parsePdf } from "../../src/ingestion/parsers/pdf";

/** Builds a real 2-page PDF: heading, prose, a right-aligned numeric table, running footer. */
async function buildFixture(opts: { encrypted?: boolean } = {}): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  for (let n = 1; n <= 3; n++) {
    const page = pdf.addPage([600, 800]);
    const top = (y: number) => 800 - y; // write in top-down coordinates
    page.drawText("ACME Corp Annual Report", { x: 50, y: top(30), size: 8, font });
    page.drawText(`Page ${n}`, { x: 280, y: top(780), size: 8, font });
    if (n !== 2) {
      page.drawText(`Filler page ${n} text with enough words to be a paragraph.`, { x: 50, y: top(300), size: 10, font });
      continue;
    }
    page.drawText("Regional Revenue", { x: 50, y: top(80), size: 20, font: bold });
    page.drawText("Revenue grew in all regions during the year.", { x: 50, y: top(120), size: 10, font });
    const rows = [
      ["Region", "Q1", "Q2", "Q3"],
      ["North America", "1,204", "1,310", "1,422"],
      ["Europe", "987", "1,002", "1,150"],
      ["APAC", "312", "340", "401"],
    ];
    rows.forEach((row, r) => {
      const y = top(160 + r * 16);
      page.drawText(row[0]!, { x: 50, y, size: 10, font: r === 0 ? bold : font });
      row.slice(1).forEach((cell, c) => {
        const right = 300 + c * 90;
        const w = font.widthOfTextAtSize(cell, 10);
        page.drawText(cell, { x: right - w, y, size: 10, font: r === 0 ? bold : font }); // right-aligned
      });
    });
  }
  return Buffer.from(await pdf.save());
}

describe("parsePdf (real pdf.js extraction)", () => {
  it("reconstructs the table, keeps headings, drops running header/footer", async () => {
    const parsed = await parsePdf(await buildFixture(), { maxPages: 50, maxVisionPages: 0 });
    expect(parsed.pageCount).toBe(3);

    const table = parsed.blocks.find((b) => b.type === "table");
    expect(table).toBeDefined();
    expect(table!.page).toBe(2);
    if (table?.type === "table") {
      expect(table.rows).toEqual([
        ["Region", "Q1", "Q2", "Q3"],
        ["North America", "1,204", "1,310", "1,422"],
        ["Europe", "987", "1,002", "1,150"],
        ["APAC", "312", "340", "401"],
      ]);
    }
    expect(parsed.blocks.find((b) => b.type === "heading")).toMatchObject({ text: "Regional Revenue", page: 2 });

    const allText = JSON.stringify(parsed.blocks);
    expect(allText).not.toContain("ACME Corp Annual Report");
    expect(allText).not.toMatch(/"Page \d"/);

    // And the table survives chunking as one markdown table, under its heading.
    const tableChunk = chunkBlocks(parsed.blocks).find((c) => c.kind === "table")!;
    expect(tableChunk.headingPath).toEqual(["Regional Revenue"]);
    expect(tableChunk.content).toContain("| APAC | 312 | 340 | 401 |");
  });

  it("rejects documents over the page limit", async () => {
    await expect(parsePdf(await buildFixture(), { maxPages: 2, maxVisionPages: 0 })).rejects.toMatchObject({
      code: "TOO_MANY_PAGES",
    });
  });

  it("reports corrupt files clearly", async () => {
    await expect(parsePdf(Buffer.from("%PDF-1.7 this is not really a pdf"), { maxPages: 10, maxVisionPages: 0 })).rejects.toMatchObject({
      code: "PDF_CORRUPT",
    });
  });

  it("sends text-less pages to the vision fallback and labels them", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]); // blank: stands in for a scanned page
    const transcribed: number[] = [];
    const parsed = await parsePdf(Buffer.from(await pdf.save()), {
      maxPages: 10,
      maxVisionPages: 5,
      transcribePage: async (_bytes, page) => {
        transcribed.push(page);
        return "| Item | Cost |\n|---|---|\n| Widget | $4 |";
      },
    });
    expect(transcribed).toEqual([1]);
    expect(parsed.transcribedPages).toEqual([1]);
    expect(parsed.blocks[0]).toMatchObject({ type: "table", source: "vision", page: 1 });
  });
});
