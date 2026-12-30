CREATE TABLE "MarketingPreferenceLog" (
  "id" SERIAL PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "app" BOOLEAN NOT NULL,
  "push" BOOLEAN NOT NULL,
  "email" BOOLEAN NOT NULL,
  "version" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "MarketingPreferenceLog_userId_createdAt_idx" ON "MarketingPreferenceLog" ("userId","createdAt");

-- Uma única trilha para preferências, Web Push e registro do OneSignal.
CREATE FUNCTION record_marketing_choice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.app, OLD.push, OLD.email) IS NOT DISTINCT FROM (NEW.app, NEW.push, NEW.email)
    THEN RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NOT (NEW.app OR NEW.push OR NEW.email) THEN RETURN NEW; END IF;
  INSERT INTO "MarketingPreferenceLog" ("userId", "app", "push", "email", "version")
    VALUES (NEW."userId", NEW.app, NEW.push, NEW.email, 'ofertas-v1');
  RETURN NEW;
END;
$$;
CREATE TRIGGER "marketing_choice" AFTER INSERT OR UPDATE ON "Preference"
  FOR EACH ROW WHEN (NEW.category = 'marketing') EXECUTE FUNCTION record_marketing_choice();
