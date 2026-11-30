-- CreateEnum
CREATE TYPE "TeachingMaterialStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateTable
CREATE TABLE "teaching_materials" (
    "id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "topic" VARCHAR(500) NOT NULL,
    "audience" VARCHAR(40) NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "language" "Language" NOT NULL DEFAULT 'rw',
    "cropId" UUID,
    "sections" JSONB NOT NULL,
    "status" "TeachingMaterialStatus" NOT NULL DEFAULT 'DRAFT',
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "teaching_materials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "teaching_material_groups" (
    "materialId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedById" UUID NOT NULL,

    CONSTRAINT "teaching_material_groups_pkey" PRIMARY KEY ("materialId","groupId")
);

-- CreateIndex
CREATE INDEX "teaching_materials_createdById_status_idx" ON "teaching_materials"("createdById", "status");

-- CreateIndex
CREATE INDEX "teaching_materials_cropId_idx" ON "teaching_materials"("cropId");

-- CreateIndex
CREATE INDEX "teaching_material_groups_groupId_idx" ON "teaching_material_groups"("groupId");

-- AddForeignKey
ALTER TABLE "teaching_materials" ADD CONSTRAINT "teaching_materials_cropId_fkey" FOREIGN KEY ("cropId") REFERENCES "crops"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_materials" ADD CONSTRAINT "teaching_materials_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_material_groups" ADD CONSTRAINT "teaching_material_groups_materialId_fkey" FOREIGN KEY ("materialId") REFERENCES "teaching_materials"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_material_groups" ADD CONSTRAINT "teaching_material_groups_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "facilitator_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_material_groups" ADD CONSTRAINT "teaching_material_groups_publishedById_fkey" FOREIGN KEY ("publishedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
