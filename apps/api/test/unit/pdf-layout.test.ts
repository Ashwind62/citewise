import { describe, expect, it } from "vitest";
import { buildLines, detectTables, layoutPages, type PageText, type TextFragment } from "../../src/ingestion/parsers/pdf-layout";

/** Synthetic glyph runs: ~0.5em per character, like a typical proportional font. */
const frag = (text: string, x: number, y: number, fontSize = 10): TextFragment => ({
  text,
  x,
  y,
  width: text.length * fontSize * 0.5,
  fontSize,
});

const page = (fragments: TextFragment[], n = 1): PageText => ({ page: n, width: 600, height: 800, fragments });

describe("buildLines", () => {
  it("joins words on one baseline and splits cells at wide gaps", () => {
    const lines = buildLines([frag("Revenue", 50, 100), frag("by", 88, 100), frag("312", 300, 100)]);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.cells.map((c) => c.text)).toEqual(["Revenue by", "312"]);
  });

  it("treats slightly offset baselines (superscripts) as the same line", () => {
    const lines = buildLines([frag("Total", 50, 100), frag("1", 76, 97, 6)]);
    expect(lines).toHaveLength(1);
  });
});

describe("detectTables", () => {
  const tablePage = [
    frag("Region", 50, 100),
    frag("Q1", 250, 100),
    frag("Q2", 350, 100),
    frag("North", 50, 114),
    frag("120", 250, 114),
    frag("135", 350, 114),
    frag("South", 50, 128),
    frag("98", 255, 128), // right-aligned numbers: left edges do NOT line up
    frag("101", 350, 128),
    frag("APAC", 50, 142),
    frag("312", 250, 142),
    frag("340", 350, 142),
  ];

  it("reconstructs rows and columns, including right-aligned numbers", () => {
    const tables = detectTables(buildLines(tablePage));
    expect(tables).toHaveLength(1);
    expect(tables[0]!.rows).toEqual([
      ["Region", "Q1", "Q2"],
      ["North", "120", "135"],
      ["South", "98", "101"],
      ["APAC", "312", "340"],
    ]);
  });

  it("merges a wrapped cell into the row above instead of inventing a row", () => {
    const lines = buildLines([
      ...tablePage.slice(0, 6),
      frag("Note:", 250, 128),
      frag("excludes", 250, 142),
      frag("tax", 250, 156),
      frag("South", 50, 170),
      frag("98", 255, 170),
      frag("101", 350, 170),
    ]);
    // Sanity: the continuation lines are single-cell lines.
    const tables = detectTables(lines);
    expect(tables).toHaveLength(1);
    const rows = tables[0]!.rows;
    expect(rows[rows.length - 1]).toEqual(["South", "98", "101"]);
    expect(rows.some((r) => r[0] === "")).toBe(false);
  });

  it("does not mistake two-column prose for a table", () => {
    const left = "The parties agree that this agreement shall be governed";
    const right = "Either party may terminate this agreement by giving notice";
    const lines = buildLines(
      [0, 1, 2, 3].flatMap((i) => [frag(left, 40, 100 + i * 14, 8), frag(right, 330, 100 + i * 14, 8)]),
    );
    expect(detectTables(lines)).toHaveLength(0);
  });
});

describe("layoutPages", () => {
  it("emits headings, paragraphs and a table in reading order", () => {
    const [p] = layoutPages([
      page([
        frag("Quarterly Results", 50, 60, 18),
        frag("Revenue grew strongly in every region this year.", 50, 90),
        frag("Region", 50, 120),
        frag("Q1", 250, 120),
        frag("North", 50, 134),
        frag("120", 250, 134),
        frag("South", 50, 148),
        frag("98", 250, 148),
      ]),
    ]);
    expect(p!.blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "table"]);
  });

  it("drops running headers and page numbers that repeat across pages", () => {
    const pages = [1, 2, 3, 4].map((n) =>
      page([frag("ACME Corp — Confidential", 50, 20), frag(`Body text of page ${n} here.`, 50, 300), frag(String(n), 290, 780)], n),
    );
    const layouts = layoutPages(pages);
    for (const l of layouts) {
      const text = l.blocks.map((b) => (b.type === "table" ? "" : b.text)).join(" ");
      expect(text).not.toContain("Confidential");
      expect(text).toMatch(/^Body text of page \d here\.$/);
    }
  });

  it("re-joins words hyphenated across lines", () => {
    const [p] = layoutPages([page([frag("The agreement is termin-", 50, 100), frag("ated by notice.", 50, 112)])]);
    expect(p!.blocks[0]).toMatchObject({ type: "paragraph", text: "The agreement is terminated by notice." });
  });

  it("flags pages with no text layer (scans) via charCount", () => {
    const [p] = layoutPages([page([])]);
    expect(p!.charCount).toBe(0);
  });
});
