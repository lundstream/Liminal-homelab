CREATE TABLE "findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_id" uuid NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"source" text NOT NULL,
	"vuln_id" text NOT NULL,
	"pkg" text DEFAULT '' NOT NULL,
	"installed_version" text,
	"fixed_version" text,
	"severity" text NOT NULL,
	"fix_available" boolean NOT NULL,
	"title" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"ack_by" uuid,
	"ack_at" timestamp with time zone,
	"ack_reason" text,
	"review_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "image_scans" (
	"digest_ref" text PRIMARY KEY NOT NULL,
	"scanned_at" timestamp with time zone NOT NULL,
	"scanner" text NOT NULL,
	"scanner_version" text NOT NULL,
	"ok" boolean NOT NULL,
	"error" text,
	"vulnerabilities" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "findings" ADD CONSTRAINT "findings_target_id_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "findings" ADD CONSTRAINT "findings_ack_by_users_id_fk" FOREIGN KEY ("ack_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "findings_uq" ON "findings" USING btree ("target_id","subject","source","vuln_id","pkg");--> statement-breakpoint
CREATE INDEX "findings_open_idx" ON "findings" USING btree ("target_id") WHERE "findings"."resolved_at" is null;