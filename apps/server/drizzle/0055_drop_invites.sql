DROP TABLE "invites" CASCADE;--> statement-breakpoint
-- Sign-up is now governed by `newAccounts`, which also covers single sign-on.
UPDATE "server_settings" SET "value" = "value" - 'registrationRequiresInvite' - 'ssoAutoCreateUsers' WHERE "key" = 'settings';
