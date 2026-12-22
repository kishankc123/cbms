"use client";

import { SearchSelect } from "@/components/ui/search-select";
import { useEffect, useRef, useState } from "react";
import { Field } from "@/components/ui/field";
import { getProjectChoices } from "@/app/(app)/projects/actions";

type Choice = { id: string; name: string; closed: boolean };

/** The choices as a search list shows them; a project in `taken` is shown but can't be chosen. */
export const projectOptions = (choices: Choice[], taken?: (id: string) => boolean) => choices.map((c) => ({ id: c.id, name: c.closed ? `${c.name} (closed)` : c.name, disabled: taken?.(c.id) }));

/** The projects an entry can be assigned to (none at all when project accounting is off, or the person may not see projects). Null while they load. */
export function useProjectChoices(current?: string | string[] | null): Choice[] | null {
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const first = useRef(current ?? null);

  useEffect(() => {
    let live = true;
    getProjectChoices(first.current).then(
      (rows) => live && setChoices(rows),
      () => live && setChoices([]),
    );
    return () => {
      live = false;
    };
  }, []);
  return choices;
}

/**
 * The optional "Project" field of a form. It draws nothing at all unless the organization has turned project accounting on, the person may see projects
 * and there is a project to choose, so forms of businesses that don't use projects are unchanged. `value` is a project id, or "" for none. A closed project
 * is offered only while it is the one already chosen (an entry keeps its project when edited).
 */
export function ProjectSelect({ value, onChange, disabled, hint, className }: { value: string; onChange: (id: string) => void; disabled?: boolean; hint?: string; className?: string }) {
  const choices = useProjectChoices(value || null);
  if (!choices || choices.length === 0) return null;
  return (
    <Field label="Project (optional)" hint={hint ?? "The project this belongs to. Its costs and revenue show on the project's page."} className={className}>
      <SearchSelect data-field="project" disabled={disabled} value={value} options={projectOptions(choices)} blank="No project" onChange={onChange} />
    </Field>
  );
}
