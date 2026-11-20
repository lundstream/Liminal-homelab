ALTER TABLE "pending_updates" ADD COLUMN "held_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pending_updates" ADD COLUMN "held_by_job_id" uuid;