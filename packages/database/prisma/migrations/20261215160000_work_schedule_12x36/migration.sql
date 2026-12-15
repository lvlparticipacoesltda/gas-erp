-- CreateEnum
CREATE TYPE "WorkSchedulePattern" AS ENUM ('WEEKLY', 'TWELVE_THIRTY_SIX');

-- AlterTable
ALTER TABLE "WorkScheduleWeekly"
  ADD COLUMN "pattern" "WorkSchedulePattern" NOT NULL DEFAULT 'WEEKLY',
  ADD COLUMN "cycleAnchorDate" DATE,
  ADD COLUMN "cycleStartTime" TEXT,
  ADD COLUMN "cycleEndTime" TEXT,
  ADD COLUMN "cycleBreakStart" TEXT,
  ADD COLUMN "cycleBreakEnd" TEXT;
