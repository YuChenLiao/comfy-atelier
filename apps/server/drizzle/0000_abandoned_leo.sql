CREATE TABLE "app_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"file_path" text NOT NULL,
	"file_name" text NOT NULL,
	"kind" text DEFAULT 'image' NOT NULL,
	"mime" text DEFAULT 'image/png' NOT NULL,
	"bytes" integer,
	"width" integer,
	"height" integer,
	"prompt_id" text,
	"conversation_id" uuid,
	"workflow_id" text DEFAULT '' NOT NULL,
	"checkpoint" text DEFAULT '' NOT NULL,
	"positive_prompt" text DEFAULT '' NOT NULL,
	"negative_prompt" text DEFAULT '' NOT NULL,
	"seed" text DEFAULT '' NOT NULL,
	"vars" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"favorite" boolean DEFAULT false NOT NULL,
	"trashed_at" timestamp with time zone,
	"parent_prompt_id" text,
	"parent_asset_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assets_file_path_unique" UNIQUE("file_path")
);
--> statement-breakpoint
CREATE TABLE "background_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"dedupe_key" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"run_after" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_by" text,
	"locked_at" timestamp with time zone,
	"lease_expires_at" timestamp with time zone,
	"last_error" text,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text DEFAULT '新画室对话' NOT NULL,
	"provider" text DEFAULT 'deepseek' NOT NULL,
	"model" text DEFAULT 'deepseek-chat' NOT NULL,
	"thinking_level" text DEFAULT 'auto' NOT NULL,
	"mode_id" text DEFAULT 'free' NOT NULL,
	"mode_snapshot" jsonb,
	"enabled_tool_groups" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"compact_before_seq" bigint DEFAULT 0 NOT NULL,
	"context_epoch" integer DEFAULT 0 NOT NULL,
	"compact_summary" jsonb,
	"pinned" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "generation_runs" (
	"prompt_id" text PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_id" uuid,
	"tool_call_id" text,
	"workflow_id" text DEFAULT '' NOT NULL,
	"workflow_hash" text,
	"state" text DEFAULT 'queued' NOT NULL,
	"vars" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"artifacts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"starred" boolean DEFAULT false NOT NULL,
	"error" jsonb,
	"parent_prompt_id" text,
	"parent_asset_id" uuid,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "material_collections" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"palette" text,
	"refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"prompt" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "material_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"role" text DEFAULT 'character' NOT NULL,
	"name" text NOT NULL,
	"en" text,
	"subtitle" text,
	"description" text,
	"taxonomy" jsonb DEFAULT '["默认分类"]'::jsonb NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"prompt" text,
	"negative_prompt" text,
	"adult" boolean DEFAULT false NOT NULL,
	"media" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"extra" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"target_type" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"title" text NOT NULL,
	"rationale" text DEFAULT '' NOT NULL,
	"payload" jsonb NOT NULL,
	"applied_result" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"conversation_id" uuid NOT NULL,
	"role" text NOT NULL,
	"parts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"token_usage" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pipeline_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"title" text DEFAULT '多阶段创作流水线' NOT NULL,
	"status" text DEFAULT 'drafting' NOT NULL,
	"pick_mode" text DEFAULT 'manual' NOT NULL,
	"draft_workflow_id" text NOT NULL,
	"draft_count" integer DEFAULT 4 NOT NULL,
	"draft_vars" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"draft_prompt_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"picked_prompt_id" text,
	"picked_artifact_index" integer,
	"picked_asset_id" uuid,
	"picked_path" text,
	"refine_config" jsonb DEFAULT '{"mode":"deterministic"}'::jsonb NOT NULL,
	"refine_prompt_id" text,
	"refine_artifacts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "prompt_skills" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"activation" text DEFAULT 'on_demand' NOT NULL,
	"ref_docs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rag_chunks" (
	"id" text PRIMARY KEY NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"pack" text,
	"title" text NOT NULL,
	"content" text NOT NULL,
	"search_text" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"embedding_model" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_prompt_id_generation_runs_prompt_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."generation_runs"("prompt_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_runs" ADD CONSTRAINT "generation_runs_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_proposals" ADD CONSTRAINT "memory_proposals_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD CONSTRAINT "pipeline_runs_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_assets_active_created" ON "assets" USING btree ("trashed_at","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_assets_favorite" ON "assets" USING btree ("favorite","created_at" DESC NULLS LAST) WHERE "assets"."trashed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_assets_workflow" ON "assets" USING btree ("workflow_id") WHERE "assets"."trashed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_assets_prompt_id" ON "assets" USING btree ("prompt_id");--> statement-breakpoint
CREATE INDEX "idx_assets_parent_prompt" ON "assets" USING btree ("parent_prompt_id") WHERE "assets"."parent_prompt_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_assets_parent_asset" ON "assets" USING btree ("parent_asset_id") WHERE "assets"."parent_asset_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_bg_jobs_queued_dedupe" ON "background_jobs" USING btree ("dedupe_key") WHERE "background_jobs"."dedupe_key" IS NOT NULL AND "background_jobs"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "idx_bg_jobs_claim_queued" ON "background_jobs" USING btree ("priority" DESC NULLS LAST,"created_at","run_after") WHERE "background_jobs"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "idx_bg_jobs_lease" ON "background_jobs" USING btree ("status","lease_expires_at") WHERE "background_jobs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "idx_runs_conversation_submitted" ON "generation_runs" USING btree ("conversation_id","submitted_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_runs_parent_prompt" ON "generation_runs" USING btree ("parent_prompt_id") WHERE "generation_runs"."parent_prompt_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_runs_parent_asset" ON "generation_runs" USING btree ("parent_asset_id") WHERE "generation_runs"."parent_asset_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_material_collections_created" ON "material_collections" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_material_entries_role_created" ON "material_entries" USING btree ("role","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_memory_proposals_conversation_created" ON "memory_proposals" USING btree ("conversation_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_messages_conversation_created" ON "messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_messages_conversation_seq" ON "messages" USING btree ("conversation_id","seq");--> statement-breakpoint
CREATE INDEX "idx_pipeline_runs_conversation_created" ON "pipeline_runs" USING btree ("conversation_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_prompt_skills_kind_created" ON "prompt_skills" USING btree ("kind","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "idx_rag_chunks_source_uniq" ON "rag_chunks" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX "idx_rag_chunks_source_type" ON "rag_chunks" USING btree ("source_type");--> statement-breakpoint
CREATE INDEX "idx_rag_chunks_pack" ON "rag_chunks" USING btree ("pack");