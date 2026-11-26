CREATE TABLE "vuln_ratings" (
	"vuln_id" text PRIMARY KEY NOT NULL,
	"severity" text NOT NULL,
	"score" real,
	"source" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"module_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
