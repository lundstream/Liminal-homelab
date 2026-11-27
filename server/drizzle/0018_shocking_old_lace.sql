CREATE TABLE "update_fixes" (
	"pending_update_id" uuid PRIMARY KEY NOT NULL,
	"cves" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"kev" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source" text NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"module_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rings" ADD COLUMN "fast_kev" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "update_fixes" ADD CONSTRAINT "update_fixes_pending_update_id_pending_updates_id_fk" FOREIGN KEY ("pending_update_id") REFERENCES "public"."pending_updates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "update_fixes_kev_idx" ON "update_fixes" USING btree ("pending_update_id") WHERE jsonb_array_length("update_fixes"."kev") > 0;