import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { CourseGenerationController } from './course-generation.controller';
import { CourseGenerationFillerService } from './course-generation-filler.service';
import { CourseGenerationService } from './course-generation.service';

/** AI course generation requests filled by FreeChatClient (Groq/Gemini). */
@Module({
  imports: [AiModule],
  controllers: [CourseGenerationController],
  providers: [CourseGenerationService, CourseGenerationFillerService],
  exports: [CourseGenerationService],
})
export class CourseGenerationModule {}
