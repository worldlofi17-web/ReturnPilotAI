-- Local MySQL 8 schema for ReturnPilot. PostgreSQL migrations live in db/migrations.

CREATE TABLE IF NOT EXISTS `profiles` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `email` varchar(384) NOT NULL,
  `password_hash` text NOT NULL,
  `full_name` text NOT NULL,
  `email_verified_at` datetime(3),
  `last_login_at` datetime(3),
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  `updated_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  CONSTRAINT `profiles_email_unique` UNIQUE(`email`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `stores` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `owner_id` char(36) NOT NULL,
  `name` text NOT NULL,
  `currency` varchar(255) DEFAULT 'USD' NOT NULL,
  `timezone` varchar(255) DEFAULT 'UTC' NOT NULL,
  `is_demo` boolean DEFAULT false NOT NULL,
  `settings` json DEFAULT ('{}') NOT NULL,
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  `updated_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  KEY `stores_owner_idx` (`owner_id`),
  CONSTRAINT `stores_owner_id_profiles_id_fk` FOREIGN KEY (`owner_id`) REFERENCES `profiles`(`id`) ON DELETE cascade ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `activity_logs` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `actor_type` text NOT NULL,
  `actor_id` text,
  `action` text NOT NULL,
  `entity_type` varchar(384) NOT NULL,
  `entity_id` varchar(384),
  `metadata` json DEFAULT ('{}') NOT NULL,
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  KEY `activity_logs_store_idx` (`store_id`,`created_at`),
  KEY `activity_logs_entity_idx` (`entity_type`,`entity_id`),
  CONSTRAINT `activity_logs_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `auth_tokens` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `user_id` char(36) NOT NULL,
  `type` varchar(384) NOT NULL,
  `token_hash` varchar(384) NOT NULL,
  `expires_at` datetime(3) NOT NULL,
  `used_at` datetime(3),
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  CONSTRAINT `auth_tokens_token_hash_unique` UNIQUE(`token_hash`),
  KEY `auth_tokens_user_idx` (`user_id`,`type`),
  CONSTRAINT `auth_tokens_user_id_profiles_id_fk` FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON DELETE cascade ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `customers` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `shopify_customer_id` varchar(384),
  `email` text,
  `phone` varchar(384),
  `first_name` text,
  `last_name` text,
  `orders_count` integer DEFAULT 0 NOT NULL,
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  `updated_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  UNIQUE KEY `customers_store_shopify_uidx` (`store_id`,`shopify_customer_id`),
  KEY `customers_store_phone_idx` (`store_id`,`phone`),
  CONSTRAINT `customers_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `conversations` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `customer_phone` varchar(384) NOT NULL,
  `customer_id` char(36),
  `customer_name` text,
  `state` varchar(255) DEFAULT 'greeting' NOT NULL,
  `language` varchar(255) DEFAULT 'en' NOT NULL,
  `context` json DEFAULT ('{}') NOT NULL,
  `status` varchar(255) DEFAULT 'open' NOT NULL,
  `needs_attention` boolean DEFAULT false NOT NULL,
  `last_inbound_at` datetime(3),
  `last_message_at` datetime(3),
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  `updated_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  UNIQUE KEY `conversations_store_phone_uidx` (`store_id`,`customer_phone`),
  CONSTRAINT `conversations_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action,
  CONSTRAINT `conversations_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE set null ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `orders` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `shopify_order_id` varchar(384) NOT NULL,
  `name` varchar(384) NOT NULL,
  `order_number` varchar(384) NOT NULL,
  `customer_id` char(36),
  `customer_name` text,
  `email` text,
  `phone` varchar(384),
  `financial_status` text,
  `fulfillment_status` text,
  `cancelled_at` datetime(3),
  `fulfilled_at` datetime(3),
  `delivered_at` datetime(3),
  `order_created_at` datetime(3) NOT NULL,
  `total_amount` numeric(12, 2),
  `currency` text,
  `line_items` json DEFAULT ('[]') NOT NULL,
  `shopify_updated_at` datetime(3),
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  `updated_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  UNIQUE KEY `orders_store_shopify_uidx` (`store_id`,`shopify_order_id`),
  UNIQUE KEY `orders_store_name_uidx` (`store_id`,`name`),
  KEY `orders_store_number_idx` (`store_id`,`order_number`),
  KEY `orders_store_phone_idx` (`store_id`,`phone`),
  CONSTRAINT `orders_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action,
  CONSTRAINT `orders_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE set null ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `return_policies` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `name` text NOT NULL,
  `is_active` boolean DEFAULT true NOT NULL,
  `return_window_days` integer DEFAULT 7 NOT NULL,
  `eligible_product_types` text DEFAULT ('{}') NOT NULL,
  `non_returnable_product_types` text DEFAULT ('{}') NOT NULL,
  `non_returnable_tags` text DEFAULT ('{}') NOT NULL,
  `final_sale_tags` text DEFAULT ('{}') NOT NULL,
  `requires_unused` boolean DEFAULT true NOT NULL,
  `requires_original_packaging` boolean DEFAULT true NOT NULL,
  `requires_photo_evidence` boolean DEFAULT false NOT NULL,
  `photo_required_reasons` text DEFAULT ('{}') NOT NULL,
  `notes` text,
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  `updated_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  KEY `return_policies_store_idx` (`store_id`,`is_active`),
  CONSTRAINT `return_policies_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `return_requests` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `display_number` bigint AUTO_INCREMENT NOT NULL,
  `order_id` char(36),
  `order_name` text NOT NULL,
  `customer_id` char(36),
  `customer_name` text,
  `customer_phone` text,
  `conversation_id` char(36),
  `policy_id` char(36),
  `status` varchar(384) DEFAULT 'new' NOT NULL,
  `eligibility` varchar(255) DEFAULT 'manual_review' NOT NULL,
  `reason_category` text,
  `reason_text` text,
  `ai_summary` text,
  `ai_classification` json,
  `policy_evaluation` json,
  `decision_note` text,
  `rejection_reason` text,
  `decided_at` datetime(3),
  `decided_by` char(36),
  `requested_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  `completed_at` datetime(3),
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  `updated_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  CONSTRAINT `return_requests_display_number_unique` UNIQUE(`display_number`),
  KEY `return_requests_store_status_idx` (`store_id`,`status`),
  KEY `return_requests_store_requested_idx` (`store_id`,`requested_at`),
  KEY `return_requests_order_idx` (`order_id`),
  `idempotency_key` varchar(384),
  CONSTRAINT `return_requests_idempotency_key_unique` UNIQUE(`idempotency_key`),
  CONSTRAINT `return_requests_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action,
  CONSTRAINT `return_requests_order_id_orders_id_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE set null ON UPDATE no action,
  CONSTRAINT `return_requests_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE set null ON UPDATE no action,
  CONSTRAINT `return_requests_conversation_id_conversations_id_fk` FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON DELETE set null ON UPDATE no action,
  CONSTRAINT `return_requests_policy_id_return_policies_id_fk` FOREIGN KEY (`policy_id`) REFERENCES `return_policies`(`id`) ON DELETE set null ON UPDATE no action,
  CONSTRAINT `return_requests_decided_by_profiles_id_fk` FOREIGN KEY (`decided_by`) REFERENCES `profiles`(`id`) ON DELETE set null ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `return_evidence` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `conversation_id` char(36),
  `return_request_id` char(36),
  `kind` varchar(255) DEFAULT 'photo' NOT NULL,
  `storage_path` text NOT NULL,
  `content` longblob,
  `mime_type` text NOT NULL,
  `size_bytes` integer NOT NULL,
  `sha256` text NOT NULL,
  `source` varchar(255) DEFAULT 'whatsapp' NOT NULL,
  `whatsapp_media_id` text,
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  KEY `return_evidence_request_idx` (`return_request_id`),
  KEY `return_evidence_store_idx` (`store_id`),
  CONSTRAINT `return_evidence_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action,
  CONSTRAINT `return_evidence_conversation_id_conversations_id_fk` FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON DELETE cascade ON UPDATE no action,
  CONSTRAINT `return_evidence_return_request_id_return_requests_id_fk` FOREIGN KEY (`return_request_id`) REFERENCES `return_requests`(`id`) ON DELETE set null ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `messages` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `conversation_id` char(36) NOT NULL,
  `direction` text NOT NULL,
  `sender_type` text NOT NULL,
  `type` varchar(255) DEFAULT 'text' NOT NULL,
  `body` text,
  `wa_message_id` varchar(384),
  `idempotency_key` varchar(384),
  `evidence_id` char(36),
  `delivery_status` varchar(255) DEFAULT 'received' NOT NULL,
  `error_message` text,
  `raw` json,
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  `updated_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  CONSTRAINT `messages_wa_message_id_unique` UNIQUE(`wa_message_id`),
  CONSTRAINT `messages_idempotency_key_unique` UNIQUE(`idempotency_key`),
  KEY `messages_conversation_idx` (`conversation_id`,`created_at`),
  CONSTRAINT `messages_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action,
  CONSTRAINT `messages_conversation_id_conversations_id_fk` FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON DELETE cascade ON UPDATE no action,
  CONSTRAINT `messages_evidence_id_return_evidence_id_fk` FOREIGN KEY (`evidence_id`) REFERENCES `return_evidence`(`id`) ON DELETE set null ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `notifications` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `recipient_id` char(36),
  `type` text NOT NULL,
  `channel` varchar(255) DEFAULT 'in_app' NOT NULL,
  `title` text NOT NULL,
  `body` text NOT NULL,
  `link` text,
  `read_at` datetime(3),
  `idempotency_key` varchar(384) NOT NULL,
  `metadata` json DEFAULT ('{}') NOT NULL,
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  CONSTRAINT `notifications_idempotency_key_unique` UNIQUE(`idempotency_key`),
  KEY `notifications_store_idx` (`store_id`,`created_at`),
  CONSTRAINT `notifications_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action,
  CONSTRAINT `notifications_recipient_id_profiles_id_fk` FOREIGN KEY (`recipient_id`) REFERENCES `profiles`(`id`) ON DELETE cascade ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `oauth_states` (
  `state` varchar(384) PRIMARY KEY NOT NULL,
  `store_id` char(36) NOT NULL,
  `user_id` char(36) NOT NULL,
  `shop_domain` text NOT NULL,
  `expires_at` datetime(3) NOT NULL,
  `consumed_at` datetime(3),
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  CONSTRAINT `oauth_states_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action,
  CONSTRAINT `oauth_states_user_id_profiles_id_fk` FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON DELETE cascade ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `products` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `shopify_product_id` varchar(384) NOT NULL,
  `title` text NOT NULL,
  `handle` text,
  `product_type` varchar(255) DEFAULT '' NOT NULL,
  `vendor` text,
  `tags` text DEFAULT ('{}') NOT NULL,
  `status` varchar(255) DEFAULT 'ACTIVE' NOT NULL,
  `image_url` text,
  `variants` json DEFAULT ('[]') NOT NULL,
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  `updated_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  UNIQUE KEY `products_store_shopify_uidx` (`store_id`,`shopify_product_id`),
  CONSTRAINT `products_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `return_analytics` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `day` date NOT NULL,
  `total_requests` integer DEFAULT 0 NOT NULL,
  `eligible_count` integer DEFAULT 0 NOT NULL,
  `ineligible_count` integer DEFAULT 0 NOT NULL,
  `manual_review_count` integer DEFAULT 0 NOT NULL,
  `approved_count` integer DEFAULT 0 NOT NULL,
  `rejected_count` integer DEFAULT 0 NOT NULL,
  `pending_count` integer DEFAULT 0 NOT NULL,
  `reason_counts` json DEFAULT ('{}') NOT NULL,
  `updated_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  UNIQUE KEY `return_analytics_store_day_uidx` (`store_id`,`day`),
  CONSTRAINT `return_analytics_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `return_items` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `return_request_id` char(36) NOT NULL,
  `line_item_id` text,
  `product_id` char(36),
  `product_title` text NOT NULL,
  `variant_title` text,
  `sku` text,
  `quantity` integer DEFAULT 1 NOT NULL,
  `reason_category` text,
  `reason_text` text,
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  KEY `return_items_request_idx` (`return_request_id`),
  KEY `return_items_product_idx` (`product_id`),
  CONSTRAINT `return_items_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action,
  CONSTRAINT `return_items_return_request_id_return_requests_id_fk` FOREIGN KEY (`return_request_id`) REFERENCES `return_requests`(`id`) ON DELETE cascade ON UPDATE no action,
  CONSTRAINT `return_items_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE set null ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `sessions` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `user_id` char(36) NOT NULL,
  `token_hash` varchar(384) NOT NULL,
  `expires_at` datetime(3) NOT NULL,
  `user_agent` text,
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  CONSTRAINT `sessions_token_hash_unique` UNIQUE(`token_hash`),
  KEY `sessions_user_idx` (`user_id`),
  CONSTRAINT `sessions_user_id_profiles_id_fk` FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON DELETE cascade ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `shopify_connections` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `shop_domain` varchar(384) NOT NULL,
  `access_token_encrypted` text,
  `scopes` varchar(255) DEFAULT '' NOT NULL,
  `status` varchar(255) DEFAULT 'connected' NOT NULL,
  `shop_name` text,
  `shop_email` text,
  `currency_code` text,
  `connected_at` datetime(3),
  `last_synced_at` datetime(3),
  `last_error` text,
  `webhooks_registered_at` datetime(3),
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  `updated_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  CONSTRAINT `shopify_connections_store_id_unique` UNIQUE(`store_id`),
  CONSTRAINT `shopify_connections_shop_domain_unique` UNIQUE(`shop_domain`),
  CONSTRAINT `shopify_connections_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `webhook_events` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `source` varchar(384) NOT NULL,
  `external_id` varchar(384) NOT NULL,
  `topic` text,
  `store_id` char(36),
  `status` varchar(255) DEFAULT 'processing' NOT NULL,
  `error` text,
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  `processed_at` datetime(3),
  UNIQUE KEY `webhook_events_source_external_uidx` (`source`,`external_id`),
  CONSTRAINT `webhook_events_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE set null ON UPDATE no action
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `whatsapp_connections` (
  `id` char(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `store_id` char(36) NOT NULL,
  `phone_number_id` varchar(384) NOT NULL,
  `business_account_id` text NOT NULL,
  `display_phone_number` text,
  `access_token_encrypted` text NOT NULL,
  `status` varchar(255) DEFAULT 'connected' NOT NULL,
  `last_error` text,
  `last_verified_at` datetime(3),
  `created_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  `updated_at` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) NOT NULL,
  CONSTRAINT `whatsapp_connections_store_id_unique` UNIQUE(`store_id`),
  CONSTRAINT `whatsapp_connections_phone_number_id_unique` UNIQUE(`phone_number_id`),
  CONSTRAINT `whatsapp_connections_store_id_stores_id_fk` FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON DELETE cascade ON UPDATE no action
) ENGINE=InnoDB;
