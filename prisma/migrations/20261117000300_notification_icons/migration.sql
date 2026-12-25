-- Novos campos são preenchidos com o escudo padrão, preservando campanhas e avisos existentes.
ALTER TABLE "Campaign" ADD COLUMN "icon" TEXT NOT NULL DEFAULT 'brava';
ALTER TABLE "InboxNotification" ADD COLUMN "icon" TEXT NOT NULL DEFAULT 'brava';
