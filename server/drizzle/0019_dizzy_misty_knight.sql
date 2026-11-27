CREATE TABLE "installed_changes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"target_id" uuid NOT NULL,
	"name" text NOT NULL,
	"arch" text DEFAULT '' NOT NULL,
	"change" text NOT NULL,
	"from_version" text,
	"to_version" text,
	"seen_at" timestamp with time zone NOT NULL,
	"since_at" timestamp with time zone NOT NULL,
	"by_app" boolean NOT NULL,
	"job_id" uuid,
	"why" text
);
--> statement-breakpoint
CREATE TABLE "installed_packages" (
	"target_id" uuid NOT NULL,
	"name" text NOT NULL,
	"arch" text DEFAULT '' NOT NULL,
	"version" text DEFAULT '' NOT NULL,
	"source" text,
	"publisher" text,
	"installed_on" text,
	"first_seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "installed_scans" (
	"target_id" uuid PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"collected_at" timestamp with time zone NOT NULL,
	"previous_at" timestamp with time zone,
	"baseline_at" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	"truncated" boolean DEFAULT false NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL,
	"error" text,
	"settled_job_ids" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "installed_changes" ADD CONSTRAINT "installed_changes_target_id_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installed_changes" ADD CONSTRAINT "installed_changes_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installed_packages" ADD CONSTRAINT "installed_packages_target_id_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installed_scans" ADD CONSTRAINT "installed_scans_target_id_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "installed_changes_target_idx" ON "installed_changes" USING btree ("target_id","seen_at");--> statement-breakpoint
CREATE INDEX "installed_changes_seen_idx" ON "installed_changes" USING btree ("seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "installed_packages_uq" ON "installed_packages" USING btree ("target_id","name","arch","version");--> statement-breakpoint
CREATE INDEX "installed_packages_name_idx" ON "installed_packages" USING btree (lower("name"));