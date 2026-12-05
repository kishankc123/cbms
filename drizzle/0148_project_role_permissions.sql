-- Project accounting adds a "projects" row to role permissions. The two standard roles that are not full-access get a sensible start, so nobody has to edit
-- them when an organization switches project accounting on: Accountant manages projects, Staff can assign entries to one. Custom roles are left as they are.
UPDATE "roles" SET "permissions" = "permissions" || jsonb_build_object('projects', jsonb_build_object('view', true, 'create', true, 'edit', true)) WHERE "system_key" = 'accountant' AND NOT jsonb_exists("permissions", 'projects');--> statement-breakpoint
UPDATE "roles" SET "permissions" = "permissions" || jsonb_build_object('projects', jsonb_build_object('view', true, 'create', false, 'edit', false)) WHERE "system_key" = 'staff' AND NOT jsonb_exists("permissions", 'projects');
