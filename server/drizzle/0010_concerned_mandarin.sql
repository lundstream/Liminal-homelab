CREATE TABLE "module_migrations" (
	"module_id" text NOT NULL,
	"migration_id" text NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "module_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"module_id" text NOT NULL,
	"collection" text NOT NULL,
	"key" text,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"data" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "mail_now" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "module_migrations_pk" ON "module_migrations" USING btree ("module_id","migration_id");--> statement-breakpoint
CREATE UNIQUE INDEX "module_records_key_uq" ON "module_records" USING btree ("module_id","collection","key") WHERE "module_records"."key" is not null;--> statement-breakpoint
CREATE INDEX "module_records_ts_idx" ON "module_records" USING btree ("module_id","collection","ts");