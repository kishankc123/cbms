ALTER TABLE "items" ADD COLUMN "cogs_account_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "cost_account_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "cost_project_id" uuid;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_cogs_account_id_accounts_id_fk" FOREIGN KEY ("cogs_account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;