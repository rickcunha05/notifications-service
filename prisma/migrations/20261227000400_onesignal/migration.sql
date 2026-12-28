CREATE TABLE "OneSignalSubscription" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "OneSignalSubscription_appId_subscriptionId_key"
    ON "OneSignalSubscription"("appId", "subscriptionId");
CREATE INDEX "OneSignalSubscription_userId_appId_idx"
    ON "OneSignalSubscription"("userId", "appId");
