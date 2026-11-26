-- Add auto-format switch for purchase addresses.
ALTER TABLE "system_settings"
  ADD COLUMN "purchase_address_auto_format" BOOLEAN NOT NULL DEFAULT false;
