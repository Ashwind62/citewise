import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chunkBlocks } from "../../src/ingestion/chunker";
import { parsePdf } from "../../src/ingestion/parsers/pdf";

const SAMPLE = path.resolve(import.meta.dirname, "../../../../samples/Northwind Labs Employee Handbook.pdf");

/** The demo PDF must parse cleanly: if this breaks, the demo breaks. */
describe("sample handbook PDF", () => {
  it("parses headings, every table row and page numbers, and drops running headers", async () => {
    const parsed = await parsePdf(readFileSync(SAMPLE), { maxPages: 50, maxVisionPages: 0 });
    const tables = parsed.blocks.filter((b) => b.type === "table");
    const headings = parsed.blocks.filter((b) => b.type === "heading").map((b) => (b.type === "heading" ? b.text : ""));

    if (process.env.SHOW_PARSE) {
      for (const b of parsed.blocks) {
        const text = b.type === "table" ? b.rows.map((r) => r.join(" | ")).join("\n      ") : b.text;
        console.log(`p${b.page} ${b.type.padEnd(9)} ${text}`);
      }
    }

    expect(parsed.pageCount).toBe(4);
    expect(headings).toContain("2. Leave");
    expect(headings).toContain("8. Office directory");

    const all = JSON.stringify(parsed.blocks);
    expect(all).not.toContain("Confidential - internal use only");
    expect(all).not.toContain("Northwind Labs - Employee Handbook 2026");

    const salary = tables.find((t) => t.type === "table" && t.rows[0]?.[0] === "Level");
    expect(salary?.type === "table" && salary.rows[0]).toEqual(["Level", "Title", "Band minimum", "Band maximum", "Bonus target"]);
    expect(salary?.type === "table" && salary.rows).toContainEqual(["L4", "Staff / Manager", "$118,000", "$152,000", "12%"]);

    const travel = tables.find((t) => t.type === "table" && t.rows[0]?.[0] === "City tier");
    expect(travel?.type === "table" && travel.rows).toContainEqual(["Tier 1", "New York, London, Zurich, Tokyo", "$350", "$110"]);

    // Every office row survives, wherever the page break falls.
    const officeRows = tables.flatMap((t) => (t.type === "table" && t.rows[0]?.[0] === "City" ? t.rows.slice(1) : []));
    expect(officeRows.map((r) => r[0])).toContain("Seoul");
    expect(officeRows).toContainEqual(["Pune", "APAC", "09:00 - 19:00", "310", "Anjali Kulkarni"]);
    expect(officeRows).toHaveLength(16);

    const chunks = chunkBlocks(parsed.blocks);
    const leaveTable = chunks.find((c) => c.kind === "table" && c.content.includes("Primary parental"));
    expect(leaveTable?.headingPath.at(-1)).toBe("2. Leave");
    expect(leaveTable?.pageStart).toBeGreaterThan(0);
  });
});

describe("table captions", () => {
  it("a short caption after a long paragraph travels with its table", async () => {
    const parsed = await parsePdf(readFileSync(SAMPLE), { maxPages: 50, maxVisionPages: 0 });
    const travel = chunkBlocks(parsed.blocks).find((c) => c.kind === "table" && c.content.includes("Tier 1"));
    expect(travel?.content.startsWith("Table 4. Daily travel limits by city tier (USD)")).toBe(true);
  });
});
