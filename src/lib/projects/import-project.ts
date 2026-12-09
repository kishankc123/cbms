import type { FieldDef } from "@/lib/import-columns";

// The optional Project column of the sales, expense and purchase imports. Pure: the lookup is read by the caller (projects-lookup.ts).
// The column is in the template and the column guide only while project accounting is on; a file that still has it while it is off is
// refused row by row, so nothing is imported without the project the file asked for.

export const PROJECT_FIELD: FieldDef<"project"> = { key: "project", label: "Project", required: false, help: "The project it belongs to. Blank: no project." };

export const PROJECT_RULE = { accepts: "The name or code of one of your open projects. Blank: no project. Shown only while project accounting is on.", example: "Kapan Road Renovation" };

/** The fields to show (template, column guide, row editor): without Project while project accounting is off. */
export function fieldsFor<K extends string>(fields: FieldDef<K>[], projectsOn: boolean): FieldDef<K>[] {
  return projectsOn ? fields : fields.filter((f) => f.key !== "project");
}

export type ProjectLookup = { enabled: boolean; byText: Map<string, { id: string; name: string; status: string }> };

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function buildProjectLookup(enabled: boolean, list: { id: string; name: string; code: string | null; status: string }[]): ProjectLookup {
  const byText = new Map<string, { id: string; name: string; status: string }>();
  // A name wins over another project's code that reads the same.
  for (const p of list) if (p.code && !byText.has(norm(p.code))) byText.set(norm(p.code), p);
  for (const p of list) byText.set(norm(p.name), p);
  return { enabled, byText };
}

/** The project a row's Project cell names, or why it can't be used. Blank is no project. */
export function resolveImportProject(lookup: ProjectLookup, text: string): { id: string | null; problem: string | null } {
  const t = text.trim();
  if (!t) return { id: null, problem: null };
  if (!lookup.enabled) return { id: null, problem: "Project accounting is turned off, so this row can't have a project. Clear the Project cell, or turn project accounting on in Settings > General." };
  const p = lookup.byText.get(norm(t));
  if (!p) return { id: null, problem: `"${t}" isn't one of your projects.` };
  if (p.status === "closed") return { id: null, problem: `${p.name} is closed. Choose another project, or reopen it first.` };
  return { id: p.id, problem: null };
}
