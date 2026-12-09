-- External (trust-portal) questionnaire answering is opt-in. The old default
-- turned it on for every organization without an admin choosing it, and an
-- explicit opt-in cannot be told apart from that default, so every portal
-- starts off until an admin turns it on again.
ALTER TABLE "Trust"
  ALTER COLUMN "securityQuestionnaireEnabled" SET DEFAULT false;

UPDATE "Trust" SET "securityQuestionnaireEnabled" = false;
