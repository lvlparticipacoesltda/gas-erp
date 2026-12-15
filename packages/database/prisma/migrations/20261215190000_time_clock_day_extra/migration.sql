-- CreateTable
CREATE TABLE "TimeClockDayExtra" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "extraDiurnaMinutes" INTEGER NOT NULL DEFAULT 0,
    "extraNoturnaMinutes" INTEGER NOT NULL DEFAULT 0,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TimeClockDayExtra_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TimeClockDayExtra_organizationId_userId_date_key" ON "TimeClockDayExtra"("organizationId", "userId", "date");

-- CreateIndex
CREATE INDEX "TimeClockDayExtra_storeId_date_idx" ON "TimeClockDayExtra"("storeId", "date");

-- AddForeignKey
ALTER TABLE "TimeClockDayExtra" ADD CONSTRAINT "TimeClockDayExtra_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeClockDayExtra" ADD CONSTRAINT "TimeClockDayExtra_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeClockDayExtra" ADD CONSTRAINT "TimeClockDayExtra_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeClockDayExtra" ADD CONSTRAINT "TimeClockDayExtra_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
