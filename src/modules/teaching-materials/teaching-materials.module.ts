import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { TeachingMaterialsController } from './teaching-materials.controller';
import { TeachingMaterialsService } from './teaching-materials.service';

@Module({
  imports: [AiModule],
  controllers: [TeachingMaterialsController],
  providers: [TeachingMaterialsService],
  exports: [TeachingMaterialsService],
})
export class TeachingMaterialsModule {}
