-- Não dispara avisos retroativos para eventos antigos. Publicações após esta migration serão capturadas mesmo que o primeiro job demore a executar.
INSERT INTO "JobState" ("key", "value", "updatedAt")
VALUES ('atividades:watermark', to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
