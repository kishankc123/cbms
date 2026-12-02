import Link from "next/link";
import { isOrgAdmin } from "@/lib/roles";
import type { OrgRole } from "@/lib/roles";

/** What a person sees at a project page while the organization has project accounting turned off. */
export function ProjectsOff({ role }: { role: OrgRole }) {
  return (
    <div className="rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] p-8 text-center">
      <p className="text-sm font-medium text-[var(--text-primary)]">Project accounting is turned off.</p>
      <p className="mt-1 text-sm text-[var(--text-secondary)]">
        {isOrgAdmin(role) ? (
          <>
            You can turn it on in{" "}
            <Link href="/settings/general" className="font-medium text-accent-text hover:underline">
              Settings &gt; General
            </Link>
            .
          </>
        ) : (
          "Ask an Owner or Administrator if you need it."
        )}
      </p>
    </div>
  );
}
