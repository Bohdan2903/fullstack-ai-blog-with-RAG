-- "delete" joins the kinds of mail link an account can have (accountMail.service.ts).
-- Widening the check only adds a value the previous image never writes, so rolling the application
-- back to it is safe (docs/RUNBOOK_DEPLOY.md).
ALTER TABLE "email_tokens" DROP CONSTRAINT "email_tokens_purpose_check";--> statement-breakpoint
ALTER TABLE "email_tokens" ADD CONSTRAINT "email_tokens_purpose_check" CHECK ("email_tokens"."purpose" in ('verify', 'reset', 'delete'));
