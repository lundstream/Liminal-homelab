CREATE TABLE "inventory_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"parent_id" uuid,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"vanished_at" timestamp with time zone,
	"is_new" boolean DEFAULT true NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" uuid
);
--> statement-breakpoint
ALTER TABLE "targets" ADD COLUMN "guest_item_id" uuid;--> statement-breakpoint
ALTER TABLE "targets" ADD COLUMN "guest_link_manual" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "targets" ADD COLUMN "last_discovery_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "targets" ADD COLUMN "last_discovery_error" text;--> statement-breakpoint
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_target_id_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_parent_id_inventory_items_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."inventory_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_acknowledged_by_users_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_items_uq" ON "inventory_items" USING btree ("target_id","kind","external_id");--> statement-breakpoint
CREATE INDEX "inventory_items_parent_idx" ON "inventory_items" USING btree ("parent_id");--> statement-breakpoint
ALTER TABLE "targets" ADD CONSTRAINT "targets_guest_item_id_inventory_items_id_fk" FOREIGN KEY ("guest_item_id") REFERENCES "public"."inventory_items"("id") ON DELETE set null ON UPDATE no action;