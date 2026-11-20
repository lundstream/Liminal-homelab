CREATE TABLE "zones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"tier" text,
	"executor" text DEFAULT 'core' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Hand-edited: every installation starts with one zone, and existing targets and
-- credentials move into it. The temporary column defaults are dropped again so
-- code must always choose a zone explicitly.
INSERT INTO "zones" ("id", "name", "description", "executor", "is_default")
VALUES ('00000000-0000-4000-8000-000000000001', 'Default', 'Created automatically', 'core', true);--> statement-breakpoint
ALTER TABLE "credentials" ALTER COLUMN "secret" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "targets" ALTER COLUMN "credential_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "zone_id" uuid;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "executor" text;--> statement-breakpoint
ALTER TABLE "credentials" ADD COLUMN "zone_id" uuid NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001';--> statement-breakpoint
ALTER TABLE "credentials" ALTER COLUMN "zone_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "credentials" ADD COLUMN "secret_holder" text DEFAULT 'core' NOT NULL;--> statement-breakpoint
ALTER TABLE "targets" ADD COLUMN "zone_id" uuid NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001';--> statement-breakpoint
ALTER TABLE "targets" ALTER COLUMN "zone_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "zones" ADD CONSTRAINT "zones_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "zones_name_uq" ON "zones" USING btree (lower("name"));--> statement-breakpoint
ALTER TABLE "credentials" ADD CONSTRAINT "credentials_zone_id_zones_id_fk" FOREIGN KEY ("zone_id") REFERENCES "public"."zones"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "targets" ADD CONSTRAINT "targets_zone_id_zones_id_fk" FOREIGN KEY ("zone_id") REFERENCES "public"."zones"("id") ON DELETE restrict ON UPDATE no action;