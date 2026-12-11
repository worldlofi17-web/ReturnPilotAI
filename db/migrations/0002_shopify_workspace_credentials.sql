ALTER TABLE "oauth_states" ADD COLUMN "oauth_app" jsonb;--> statement-breakpoint
ALTER TABLE "shopify_connections" ADD COLUMN "oauth_app" jsonb;--> statement-breakpoint
ALTER TABLE "shopify_connections" ADD COLUMN "token_refresh" jsonb;