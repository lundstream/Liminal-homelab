ALTER TABLE "target_states" ADD COLUMN "failing_since" timestamp with time zone;--> statement-breakpoint
UPDATE "target_states" SET "failing_since" = "attempted_at" WHERE "ok" = false;
