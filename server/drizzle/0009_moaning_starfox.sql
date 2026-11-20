ALTER TABLE "events" ADD COLUMN "mail_status" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "mail_error" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "mail_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "last_mail_attempt_at" timestamp with time zone;