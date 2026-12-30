ALTER TABLE "Campaign" ADD COLUMN "targetId" UUID;
ALTER TABLE "InboxNotification" ADD COLUMN "targetId" UUID;

-- O primeiro ciclo só anuncia créditos apurados a partir da implantação.
INSERT INTO "JobState" ("key", "value", "updatedAt")
VALUES ('bolao:resultados', to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
