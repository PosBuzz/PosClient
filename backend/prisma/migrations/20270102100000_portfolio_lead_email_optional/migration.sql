-- The website asks for a phone number to call back; an email is now optional.
ALTER TABLE "portfolio_leads" ALTER COLUMN "email" DROP NOT NULL;
