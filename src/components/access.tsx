"use client";

import { createContext, useContext, type ComponentProps } from "react";
import Link from "next/link";
import { canOpenHref } from "@/lib/navigation";
import { hasPermission, type ExtraPermission, type Permissions, type PermissionAction } from "@/lib/permissions";

// What the signed-in person may do, for the screens: to leave out a button or a link that would only be refused. It is a convenience, never the
// protection; every page and action checks for itself.

const AccessContext = createContext<{ role: string; permissions: Permissions }>({ role: "staff", permissions: {} });

export function AccessProvider({ role, permissions, children }: { role: string; permissions: Permissions; children: React.ReactNode }) {
  return <AccessContext.Provider value={{ role, permissions }}>{children}</AccessContext.Provider>;
}

export function useCan() {
  const who = useContext(AccessContext);
  return (module: string, action: PermissionAction | ExtraPermission) => hasPermission(who.role, who.permissions, module, action);
}

/** A link to another screen, or the same words without the link when this person can't open it. `hideIfBlocked` leaves it out altogether (for "Open ..." links). */
export function AccessLink({ href, hideIfBlocked, children, className, ...rest }: Omit<ComponentProps<typeof Link>, "href"> & { href: string; hideIfBlocked?: boolean }) {
  const who = useContext(AccessContext);
  if (canOpenHref(who, href)) return <Link href={href} className={className} {...rest}>{children}</Link>;
  if (hideIfBlocked) return null;
  return <span className={className?.split(" ").filter((c) => !c.startsWith("hover:")).join(" ")}>{children}</span>;
}
