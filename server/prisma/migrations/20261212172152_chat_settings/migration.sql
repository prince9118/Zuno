-- AlterTable
ALTER TABLE "ConversationMember" ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "mutedUntil" TIMESTAMP(3),
ADD COLUMN     "pinnedAt" TIMESTAMP(3);
