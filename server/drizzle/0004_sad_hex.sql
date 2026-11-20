CREATE TABLE "pending_updates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_id" uuid NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"name" text NOT NULL,
	"new_version" text DEFAULT '' NOT NULL,
	"current_version" text,
	"security" boolean DEFAULT false NOT NULL,
	"severity" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "target_states" (
	"target_id" uuid PRIMARY KEY NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL,
	"ok" boolean NOT NULL,
	"error" text,
	"state" jsonb,
	"collected_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "pending_updates" ADD CONSTRAINT "pending_updates_target_id_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "target_states" ADD CONSTRAINT "target_states_target_id_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pending_updates_uq" ON "pending_updates" USING btree ("target_id","subject","name","new_version");--> statement-breakpoint
CREATE INDEX "pending_updates_open_idx" ON "pending_updates" USING btree ("target_id") WHERE "pending_updates"."resolved_at" is null;