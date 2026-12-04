-- CreateTable
CREATE TABLE "DesktopTimer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "endTime" DATETIME NOT NULL,
    "label" TEXT NOT NULL,
    "isAlarm" BOOLEAN NOT NULL
);

-- CreateTable
CREATE TABLE "CapsuleMoment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payload" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "VaultConfig" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "wrappedKey" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "VaultRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ciphertext" TEXT NOT NULL,
    "iv" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "MailReceipt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "fingerprint" TEXT NOT NULL,
    "sender" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "messageId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "DesktopTimer_endTime_idx" ON "DesktopTimer"("endTime");

-- CreateIndex
CREATE INDEX "CapsuleMoment_createdAt_idx" ON "CapsuleMoment"("createdAt");

