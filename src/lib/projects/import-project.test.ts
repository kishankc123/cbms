import { describe, expect, it } from "vitest";
import { buildProjectLookup, fieldsFor, resolveImportProject } from "./import-project";
import { IMPORT_FIELDS } from "@/lib/sales/import/fields";
import { EXPENSE_FIELDS } from "@/lib/expenses/import/fields";
import { PURCHASE_FIELDS } from "@/lib/purchases/import/fields";
import { expenseColumnGuide, purchaseColumnGuide, salesColumnGuide } from "@/lib/sales/import/column-guide";
import { templateMapping } from "@/lib/import-columns";

const LIST = [
  { id: "p1", name: "Kapan Road Renovation", code: "KRR-01", status: "active" },
  { id: "p2", name: "Old Office Fitout", code: null, status: "closed" },
];

describe("the Project column of the imports", () => {
  it("is in all three imports, read from a column headed Project, and left out of the template and guide while projects are off", () => {
    for (const fields of [IMPORT_FIELDS, EXPENSE_FIELDS, PURCHASE_FIELDS]) {
      expect(fields.find((f) => f.key === "project")).toMatchObject({ label: "Project", required: false });
      expect(fieldsFor(fields, false).some((f) => f.key === "project")).toBe(false);
      expect(fieldsFor(fields, true).some((f) => f.key === "project")).toBe(true);
    }
    expect(templateMapping(IMPORT_FIELDS, ["Date", "Amount", "project"])).toMatchObject({ project: "project" });
    for (const guide of [salesColumnGuide, purchaseColumnGuide, expenseColumnGuide]) {
      expect(guide().map((g) => g.column)).not.toContain("Project");
      expect(guide(true).map((g) => g.column)).toContain("Project");
    }
  });

  it("matches a project by name or code, ignoring case and spaces; blank is no project", () => {
    const on = buildProjectLookup(true, LIST);
    expect(resolveImportProject(on, "")).toEqual({ id: null, problem: null });
    expect(resolveImportProject(on, "  kapan road  renovation ")).toEqual({ id: "p1", problem: null });
    expect(resolveImportProject(on, "krr-01")).toEqual({ id: "p1", problem: null });
  });

  it("explains a project that isn't there, one that is closed, and any project while project accounting is off", () => {
    const on = buildProjectLookup(true, LIST);
    expect(resolveImportProject(on, "Moon Base").problem).toMatch(/"Moon Base" isn't one of your projects/);
    expect(resolveImportProject(on, "Old Office Fitout").problem).toMatch(/Old Office Fitout is closed/);
    const off = buildProjectLookup(false, LIST);
    expect(resolveImportProject(off, "Kapan Road Renovation")).toMatchObject({ id: null, problem: expect.stringMatching(/turned off/) });
    expect(resolveImportProject(off, "")).toEqual({ id: null, problem: null });
  });
});
