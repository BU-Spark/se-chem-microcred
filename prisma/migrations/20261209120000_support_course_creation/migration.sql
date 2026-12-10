-- Support tickets can now request course creation access.
-- Additive only: one new enum value.

-- AlterEnum
ALTER TYPE "SupportCategory" ADD VALUE 'COURSE_CREATION';
