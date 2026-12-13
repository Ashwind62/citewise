/**
 * Generates samples/Northwind Labs Employee Handbook.pdf: a realistic, multi-page, table-heavy
 * PDF for demos and manual testing. All content is fictional.
 *
 *   pnpm --filter @citewise/api exec tsx scripts/make-sample-pdf.ts
 *
 * It deliberately exercises what the parser must handle: headings by font size, wrapped prose,
 * left- and right-aligned table columns, a table that continues onto the next page with its header
 * repeated, and a running header/footer with page numbers (which the parser should strip).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

type Block =
  | { kind: "h1" | "h2"; text: string }
  | { kind: "p"; text: string }
  | { kind: "bullets"; items: string[] }
  | { kind: "table"; caption?: string; columns: { title: string; width: number; align?: "left" | "right" }[]; rows: string[][] };

const W = 612;
const H = 792;
const MARGIN = 64;
const CONTENT_W = W - MARGIN * 2;
const TITLE = "Northwind Labs - Employee Handbook 2026";

const content: Block[] = [
  { kind: "h1", text: "Northwind Labs Employee Handbook" },
  {
    kind: "p",
    text: "This handbook explains how we work at Northwind Labs: our working hours, leave, pay and benefits, travel and expenses, security rules and the standards we hold each other to. It applies to all employees in every office from 1 January 2026 and replaces the 2025 edition. Where a local employment contract or law gives you a better entitlement, the better entitlement applies.",
  },
  {
    kind: "p",
    text: "Questions about this handbook go to the People team at people@northwind.example. Your manager is your first point of contact for day-to-day questions about hours, leave approval and expenses.",
  },

  { kind: "h2", text: "1. Working hours and hybrid work" },
  {
    kind: "p",
    text: "Our standard working week is 40 hours. Core collaboration hours are 10:00 to 16:00 local time, Monday to Friday; outside core hours you may arrange your day flexibly with your team.",
  },
  {
    kind: "p",
    text: "Northwind Labs is a hybrid company. Employees attached to an office are expected in the office three days per week, two of which are the team's anchor days agreed with your manager. Fully remote contracts are available for roles approved by a department head and must be renewed every 12 months.",
  },
  {
    kind: "bullets",
    items: [
      "Working from another country is allowed for up to 20 working days per calendar year, with manager approval.",
      "Overtime for hourly employees is paid at 1.5 times the base rate after 40 hours in a week.",
      "On-call engineers receive a stipend of $300 per on-call week, plus overtime for incidents worked.",
    ],
  },

  { kind: "h2", text: "2. Leave" },
  {
    kind: "p",
    text: "Leave entitlements below are per calendar year and are pro-rated for part-time employees and for anyone who joins or leaves during the year. Leave must be requested in the HR portal and approved by your manager before it is taken, except sick and bereavement leave.",
  },
  {
    kind: "table",
    caption: "Table 1. Leave entitlements",
    columns: [
      { title: "Leave type", width: 150 },
      { title: "Entitlement", width: 120 },
      { title: "Paid", width: 50 },
      { title: "Notes", width: 164 },
    ],
    rows: [
      ["Annual leave", "25 days", "Yes", "Up to 5 days carry over"],
      ["Sick leave", "10 days", "Yes", "Certificate after 3 days"],
      ["Primary parental", "20 weeks", "Yes", "Within 12 months of birth"],
      ["Secondary parental", "6 weeks", "Yes", "Can be split in two blocks"],
      ["Bereavement", "5 days", "Yes", "Immediate family"],
      ["Volunteering", "2 days", "Yes", "Registered charities"],
      ["Sabbatical", "Up to 3 months", "No", "After 5 years of service"],
    ],
  },
  {
    kind: "p",
    text: "Unused annual leave above the 5-day carry-over limit is forfeited on 31 March of the following year. Leave is not paid out on resignation except where local law requires it.",
  },

  { kind: "h2", text: "3. Pay and benefits" },
  {
    kind: "p",
    text: "Salaries are reviewed once a year in April. Each role is mapped to a level, and each level has a salary band. Annual bonuses are paid in March based on company and individual performance; the target bonus is a percentage of base salary.",
  },
  {
    kind: "table",
    caption: "Table 2. Salary bands (USD, annual base)",
    columns: [
      { title: "Level", width: 60 },
      { title: "Title", width: 150 },
      { title: "Band minimum", width: 95, align: "right" },
      { title: "Band maximum", width: 95, align: "right" },
      { title: "Bonus target", width: 84, align: "right" },
    ],
    rows: [
      ["L1", "Associate", "$62,000", "$78,000", "5%"],
      ["L2", "Professional", "$76,000", "$96,000", "8%"],
      ["L3", "Senior Professional", "$94,000", "$122,000", "10%"],
      ["L4", "Staff / Manager", "$118,000", "$152,000", "12%"],
      ["L5", "Principal / Senior Manager", "$146,000", "$188,000", "15%"],
      ["L6", "Director", "$180,000", "$236,000", "20%"],
      ["L7", "Vice President", "$228,000", "$310,000", "30%"],
    ],
  },
  {
    kind: "bullets",
    items: [
      "Retirement: Northwind matches 100% of your 401(k) contributions up to 4% of base salary, vesting immediately.",
      "Health: medical, dental and vision cover for you and dependants; Northwind pays 90% of premiums.",
      "Learning: each employee has a learning budget of $1,500 per year for courses, books and conferences.",
      "Equipment: a home-office allowance of $750 once when you join, and $250 every two years after that.",
    ],
  },

  { kind: "h2", text: "4. Probation and notice periods" },
  {
    kind: "p",
    text: "New employees serve a probation period during which either side may end employment with one week's notice. After probation, the notice periods below apply to both resignation and termination without cause.",
  },
  {
    kind: "table",
    caption: "Table 3. Probation and notice by level",
    columns: [
      { title: "Levels", width: 90 },
      { title: "Probation", width: 110 },
      { title: "Notice after probation", width: 160 },
      { title: "Garden leave", width: 124 },
    ],
    rows: [
      ["L1 - L2", "3 months", "4 weeks", "Not used"],
      ["L3 - L4", "6 months", "8 weeks", "At company discretion"],
      ["L5 - L7", "6 months", "12 weeks", "Usually applied"],
    ],
  },

  { kind: "h2", text: "5. Travel and expenses" },
  {
    kind: "p",
    text: "Book travel through the corporate travel portal. Economy class is standard for flights under 6 hours; premium economy is allowed for flights of 6 hours or more, and business class requires Vice President approval. Expenses must be submitted with itemised receipts within 30 days of being incurred; claims submitted after 90 days are not reimbursed.",
  },
  {
    kind: "table",
    caption: "Table 4. Daily travel limits by city tier (USD)",
    columns: [
      { title: "City tier", width: 80 },
      { title: "Example cities", width: 196 },
      { title: "Hotel per night", width: 104, align: "right" },
      { title: "Meals per day", width: 104, align: "right" },
    ],
    rows: [
      ["Tier 1", "New York, London, Zurich, Tokyo", "$350", "$110"],
      ["Tier 2", "Berlin, Toronto, Singapore, Sydney", "$260", "$85"],
      ["Tier 3", "Austin, Lisbon, Pune, Krakow", "$180", "$65"],
    ],
  },
  {
    kind: "bullets",
    items: [
      "Alcohol is not reimbursed, except at client dinners approved in advance by a Director.",
      "Mileage for personal cars is reimbursed at $0.67 per mile.",
      "Any single expense above $1,000 needs pre-approval from your department head.",
    ],
  },

  { kind: "h2", text: "6. Information security" },
  {
    kind: "p",
    text: "Multi-factor authentication is mandatory on every company account. Passwords must be at least 14 characters and stored only in the company password manager. Never share credentials, including with IT staff.",
  },
  {
    kind: "p",
    text: "Report a suspected security incident, lost device or phishing email to security@northwind.example within 1 hour of noticing it. Laptops and other equipment must be returned within 5 business days of your last working day.",
  },

  { kind: "h2", text: "7. Code of conduct" },
  {
    kind: "p",
    text: "You may accept gifts or hospitality from suppliers or customers worth up to $100 per person per year. Anything above that must be declared in the gifts register and approved by Legal. Declare any outside business interest or close relationship that could create a conflict of interest within 14 days of it arising.",
  },
  {
    kind: "p",
    text: "Concerns about misconduct can be raised with your manager, the People team, or anonymously through the Speak Up line. Northwind Labs does not tolerate retaliation against anyone who raises a concern in good faith.",
  },

  { kind: "h2", text: "8. Office directory" },
  {
    kind: "p",
    text: "The table lists every Northwind Labs office with its opening hours and desk capacity. Offices are closed on local public holidays.",
  },
  {
    kind: "table",
    caption: "Table 5. Offices",
    columns: [
      { title: "City", width: 92 },
      { title: "Region", width: 70 },
      { title: "Opening hours", width: 110 },
      { title: "Desks", width: 56, align: "right" },
      { title: "Office lead", width: 156 },
    ],
    rows: [
      ["New York", "Americas", "07:30 - 20:00", "420", "Maria Delgado"],
      ["Austin", "Americas", "08:00 - 19:00", "260", "Ken Whitfield"],
      ["Toronto", "Americas", "08:00 - 19:00", "180", "Priya Raman"],
      ["Sao Paulo", "Americas", "08:00 - 18:00", "90", "Lucas Ferreira"],
      ["London", "EMEA", "07:30 - 20:00", "380", "Hannah Okafor"],
      ["Berlin", "EMEA", "08:00 - 19:00", "240", "Jonas Keller"],
      ["Zurich", "EMEA", "08:00 - 18:30", "120", "Elena Rossi"],
      ["Lisbon", "EMEA", "08:30 - 18:30", "150", "Tiago Martins"],
      ["Krakow", "EMEA", "08:00 - 18:00", "200", "Agnieszka Nowak"],
      ["Dubai", "EMEA", "08:00 - 18:00", "70", "Omar Haddad"],
      ["Pune", "APAC", "09:00 - 19:00", "310", "Anjali Kulkarni"],
      ["Bengaluru", "APAC", "09:00 - 19:30", "280", "Rohit Menon"],
      ["Singapore", "APAC", "08:30 - 19:00", "160", "Wei Ling Tan"],
      ["Tokyo", "APAC", "09:00 - 19:00", "140", "Kenji Sato"],
      ["Sydney", "APAC", "08:00 - 18:00", "110", "Chloe Bennett"],
      ["Seoul", "APAC", "09:00 - 19:00", "85", "Min-jun Park"],
    ],
  },
];

// ------------------------------------------------------------------ layout engine

class Writer {
  page!: PDFPage;
  y = 0;
  pageNo = 0;

  constructor(
    private readonly doc: PDFDocument,
    private readonly font: PDFFont,
    private readonly bold: PDFFont,
  ) {
    this.newPage();
  }

  newPage() {
    this.page = this.doc.addPage([W, H]);
    this.pageNo++;
    // Running header + footer: the parser should recognise and drop these.
    this.page.drawText(TITLE, { x: MARGIN, y: H - 36, size: 8, font: this.font, color: rgb(0.45, 0.45, 0.5) });
    this.page.drawText("Confidential - internal use only", { x: W - MARGIN - 128, y: H - 36, size: 8, font: this.font, color: rgb(0.45, 0.45, 0.5) });
    this.page.drawText(`Page ${this.pageNo}`, { x: W / 2 - 14, y: 30, size: 8, font: this.font, color: rgb(0.45, 0.45, 0.5) });
    this.y = H - 72;
  }

  ensure(height: number) {
    if (this.y - height < 64) this.newPage();
  }

  wrap(text: string, size: number, width: number, font = this.font): string[] {
    const lines: string[] = [];
    let line = "";
    for (const word of text.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width && line) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    if (line) lines.push(line);
    return lines;
  }

  text(t: string, x: number, size: number, font = this.font, color = rgb(0.1, 0.1, 0.15)) {
    this.page.drawText(t, { x, y: this.y, size, font, color });
  }

  block(b: Block) {
    switch (b.kind) {
      case "h1":
        this.ensure(60);
        this.text(b.text, MARGIN, 22, this.bold);
        this.y -= 34;
        break;
      case "h2":
        this.ensure(70);
        this.y -= 8;
        this.text(b.text, MARGIN, 15, this.bold);
        this.y -= 24;
        break;
      case "p":
        for (const line of this.wrap(b.text, 10.5, CONTENT_W)) {
          this.ensure(15);
          this.text(line, MARGIN, 10.5);
          this.y -= 15;
        }
        this.y -= 8;
        break;
      case "bullets":
        for (const item of b.items) {
          const lines = this.wrap(item, 10.5, CONTENT_W - 16);
          lines.forEach((line, i) => {
            this.ensure(15);
            if (i === 0) this.text("-", MARGIN + 2, 10.5);
            this.text(line, MARGIN + 16, 10.5);
            this.y -= 15;
          });
        }
        this.y -= 8;
        break;
      case "table":
        this.table(b);
        break;
    }
  }

  table(b: Extract<Block, { kind: "table" }>) {
    const rowH = 17;
    this.ensure(rowH * 3 + 20);
    if (b.caption) {
      this.text(b.caption, MARGIN, 9.5, this.bold, rgb(0.3, 0.3, 0.38));
      this.y -= 16;
    }
    const drawRow = (cells: string[], header: boolean) => {
      let x = MARGIN;
      b.columns.forEach((col, i) => {
        const cell = cells[i] ?? "";
        const f = header ? this.bold : this.font;
        // Right-aligned cells end 16pt before the column edge, so a left-aligned neighbour is
        // visibly a separate column (as in real typeset tables).
        const tx = col.align === "right" ? x + col.width - 16 - f.widthOfTextAtSize(cell, 9.5) : x + 4;
        this.text(cell, tx, 9.5, f);
        x += col.width;
      });
      this.page.drawLine({
        start: { x: MARGIN, y: this.y - 5 },
        end: { x: MARGIN + b.columns.reduce((s, c) => s + c.width, 0), y: this.y - 5 },
        thickness: header ? 0.8 : 0.3,
        color: rgb(0.75, 0.75, 0.8),
      });
      this.y -= rowH;
    };
    const header = b.columns.map((c) => c.title);
    drawRow(header, true);
    for (const row of b.rows) {
      if (this.y - rowH < 64) {
        this.newPage();
        drawRow(header, true); // repeat header on the continuation page
      }
      drawRow(row, false);
    }
    this.y -= 12;
  }
}

async function main() {
  const doc = await PDFDocument.create();
  doc.setTitle("Northwind Labs Employee Handbook 2026");
  doc.setAuthor("Northwind Labs People Team (fictional sample)");
  const writer = new Writer(doc, await doc.embedFont(StandardFonts.Helvetica), await doc.embedFont(StandardFonts.HelveticaBold));
  for (const b of content) writer.block(b);

  const out = path.resolve(import.meta.dirname, "../../../samples/Northwind Labs Employee Handbook.pdf");
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, await doc.save());
  console.log(`wrote ${out} (${writer.pageNo} pages)`);
}

void main();
