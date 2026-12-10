CREATE TABLE "WhatsappRuntime" (
  "id" TEXT PRIMARY KEY, "wanted" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL DEFAULT 'disconnected', "qr" TEXT, "qrAt" TIMESTAMPTZ,
  "account" TEXT, "error" TEXT, "heartbeat" TIMESTAMPTZ,
  "workerId" TEXT, "leaseUntil" TIMESTAMPTZ,
  "generation" INTEGER NOT NULL DEFAULT 0
);
INSERT INTO "WhatsappRuntime" ("id") VALUES ('primary');
CREATE TABLE "WhatsappSessionArchive" ("id" TEXT PRIMARY KEY, "encrypted" BYTEA NOT NULL, "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE "WhatsappOutbox" (
  "id" TEXT PRIMARY KEY, "recipient" TEXT NOT NULL, "message" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'pending', "providerId" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(), "claimedAt" TIMESTAMPTZ, "finishedAt" TIMESTAMPTZ
);
CREATE INDEX "WhatsappOutbox_pending" ON "WhatsappOutbox" ("state", "createdAt");
