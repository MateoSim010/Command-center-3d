CREATE TABLE "research_monitors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"question" text NOT NULL,
	"kind" text NOT NULL,
	"every" text NOT NULL,
	"max_steps" integer NOT NULL,
	"budget_usd" double precision NOT NULL,
	"next_run_at" timestamp with time zone NOT NULL,
	"last_error" text,
	"stopped_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "research" ADD COLUMN "monitor_id" uuid;--> statement-breakpoint
ALTER TABLE "research" ADD COLUMN "saved_resource_id" uuid;--> statement-breakpoint
ALTER TABLE "research" ADD COLUMN "saved_note_path" text;--> statement-breakpoint
ALTER TABLE "research_monitors" ADD CONSTRAINT "research_monitors_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_monitors" ADD CONSTRAINT "research_monitors_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "research_monitors_due_idx" ON "research_monitors" USING btree ("next_run_at");--> statement-breakpoint
ALTER TABLE "research" ADD CONSTRAINT "research_monitor_id_research_monitors_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "public"."research_monitors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research" ADD CONSTRAINT "research_saved_resource_id_project_resources_id_fk" FOREIGN KEY ("saved_resource_id") REFERENCES "public"."project_resources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "research_monitor_idx" ON "research" USING btree ("monitor_id","created_at");