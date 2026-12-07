-- Course archiving (issue #309). Additive only: existing courses stay active
-- (archivedAt null). Archiving sets archivedAt/archivedById; nothing is removed.

-- AlterTable
ALTER TABLE "Course" ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "archivedById" TEXT;

-- CreateIndex
CREATE INDEX "Course_createdById_archivedAt_idx" ON "Course"("createdById", "archivedAt");

-- CreateIndex
CREATE INDEX "Course_archivedById_idx" ON "Course"("archivedById");

-- AddForeignKey
ALTER TABLE "Course" ADD CONSTRAINT "Course_archivedById_fkey" FOREIGN KEY ("archivedById") REFERENCES "Student"("id") ON DELETE SET NULL ON UPDATE CASCADE;
