-- CreateTable
CREATE TABLE "ivr_voice_quiz_attempts" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "courseId" UUID,
    "lessonId" UUID NOT NULL,
    "ivrSessionId" UUID,
    "trigger" VARCHAR(20) NOT NULL,
    "heardPercent" INTEGER NOT NULL DEFAULT 0,
    "totalQuestions" INTEGER NOT NULL,
    "correctAnswers" INTEGER NOT NULL,
    "percentage" INTEGER NOT NULL,
    "items" JSONB NOT NULL,
    "isTestData" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ivr_voice_quiz_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ivr_voice_quiz_attempts_userId_createdAt_idx" ON "ivr_voice_quiz_attempts"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ivr_voice_quiz_attempts_lessonId_idx" ON "ivr_voice_quiz_attempts"("lessonId");

-- AddForeignKey
ALTER TABLE "ivr_voice_quiz_attempts" ADD CONSTRAINT "ivr_voice_quiz_attempts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ivr_voice_quiz_attempts" ADD CONSTRAINT "ivr_voice_quiz_attempts_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
