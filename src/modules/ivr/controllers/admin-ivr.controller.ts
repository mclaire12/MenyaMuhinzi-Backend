import { Body, Controller, ForbiddenException, Get, ServiceUnavailableException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import type { Paginated } from '../../../common/dto/pagination.dto';
import type { AuthenticatedUser } from '../../auth/auth.types';
import { Authorize, CurrentUser } from '../../auth/decorators/auth.decorators';
import { Permission, RoleCode } from '../../roles/rbac.constants';
import { TELEPHONY_CHANNEL } from '../../telephony/telephony.constants';
import { TelephonySettingsService } from '../../telephony/telephony-settings.service';
import { TelephonyLearningService } from '../../telephony/telephony-learning.service';
import { GeminiSpeechService } from '../../ai/providers/gemini-speech.service';
import { IvrAnalyticsResponseDto, ListIvrSessionsQueryDto, PatchIvrConfigurationDto } from '../dto/ivr.dto';
import { IvrAnalyticsService } from '../ivr-analytics.service';
import { IvrGatewayService } from '../ivr-gateway.service';
import { IvrSessionService } from '../ivr-session.service';

class SimulateIvrStartLessonDto {
  @ApiProperty()
  @IsUUID()
  courseId: string;

  @ApiProperty()
  @IsUUID()
  lessonId: string;
}

class SimulateIvrDto {
  @ApiProperty({ example: '0788123456' })
  @IsString()
  @MinLength(9)
  phoneNumber: string;

  @ApiPropertyOptional({
    example: '1',
    description: 'DTMF digits for this turn. Empty string starts the call.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[0-9*#]*$/)
  digits?: string;

  @ApiPropertyOptional({ description: 'Reuse a previous simulator session id to continue the call.' })
  @IsOptional()
  @IsString()
  sessionId?: string;

  @ApiPropertyOptional({
    description: 'Same as sessionId; preferred through the web BFF (avoids sessionId stripping).',
  })
  @IsOptional()
  @IsString()
  telephonySessionId?: string;

  @ApiPropertyOptional({
    description: 'Spoken question text (ASR or simulator). Used when the call awaits a question.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  spokenText?: string;

  @ApiPropertyOptional({
    enum: ['no-input', 'lesson-ended'],
    description: 'Phone event instead of a key: silence after a prompt, or lesson audio finished.',
  })
  @IsOptional()
  @IsIn(['no-input', 'lesson-ended'])
  event?: 'no-input' | 'lesson-ended';

  @ApiPropertyOptional({ minimum: 0, maximum: 1, description: 'Lesson position (0..1) at this turn.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  positionFraction?: number;

  @ApiPropertyOptional({ minimum: 0, description: 'Subtitle part index reached at this turn.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(500)
  heardPartIndex?: number;

  @ApiPropertyOptional({ description: "Farmer's recorded voice, base64 (WAV preferred)." })
  @IsOptional()
  @IsString()
  @MaxLength(8_000_000)
  spokenAudioBase64?: string;

  @ApiPropertyOptional({ example: 'audio/wav' })
  @IsOptional()
  @IsIn(['audio/wav', 'audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/flac', 'audio/aac'])
  spokenAudioMimeType?: string;

  @ApiPropertyOptional({
    description:
      'USSD handoff: the lesson chosen on *675#. Only used on the first turn of a new call (answering the call).',
    type: SimulateIvrStartLessonDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SimulateIvrStartLessonDto)
  startLesson?: SimulateIvrStartLessonDto;
}

class SynthesizeSpeechDto {
  @ApiProperty({ example: 'Ese urifuza kubaza ikibazo?' })
  @IsString()
  @MinLength(1)
  @MaxLength(2500)
  text: string;
}

class TranscribeSpeechDto {
  @ApiProperty({ description: 'Recorded audio (WAV preferred), base64-encoded.' })
  @IsString()
  @MinLength(16)
  audioBase64: string;

  @ApiPropertyOptional({ example: 'audio/wav' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  mimeType?: string;
}

/** Listen tab and phone simulator: same Gemini / Menya STT stack. */
const VOICE_LEARN_ROLES = [
  RoleCode.Admin,
  RoleCode.Facilitator,
  RoleCode.BasicPhoneFarmer,
  RoleCode.SmartphoneFarmer,
];

const admin = (permission: Permission) => ({ roles: [RoleCode.Admin], permissions: [permission] });

@ApiTags('IVR admin')
@Controller('admin/ivr')
export class AdminIvrController {
  constructor(
    private readonly sessions: IvrSessionService,
    private readonly settings: TelephonySettingsService,
    private readonly analytics: IvrAnalyticsService,
    private readonly gateway: IvrGatewayService,
    private readonly learning: TelephonyLearningService,
    private readonly speech: GeminiSpeechService,
  ) {}

  @Post('simulate')
  @Authorize({ roles: [RoleCode.Admin, RoleCode.BasicPhoneFarmer] })
  @ApiOkResponse({ description: 'Simulator IVR response with real learning side-effects' })
  @ApiOperation({
    summary: 'Simulate an IVR call turn',
    description:
      'In-app phone tester. Resolves the farmer by phone and updates real enrollments/progress. Lessons are spoken as text when no voice provider is configured. **Admin or basic-phone farmer.**',
  })
  simulate(@Body() dto: SimulateIvrDto) {
    return this.gateway.simulate(dto);
  }

  @Get('speech/status')
  @Authorize({ roles: VOICE_LEARN_ROLES })
  @ApiOperation({ summary: 'Kinyarwanda voice (Gemini) availability for the phone simulator' })
  speechStatus() {
    return this.speech.status();
  }

  @Post('speech/synthesize')
  @Authorize({ roles: VOICE_LEARN_ROLES })
  @ApiOperation({
    summary: 'Speak Kinyarwanda text with the female IVR voice',
    description: 'Returns base64 WAV. Used by the phone simulator and the smartphone Listen tab. 503 when no Gemini key is configured (clients then use the browser voice).',
  })
  async synthesize(@Body() dto: SynthesizeSpeechDto) {
    const audio = await this.speech.synthesize(dto.text);
    if (!audio) throw new ServiceUnavailableException('Kinyarwanda voice is not available');
    return { audioBase64: audio.base64, mimeType: audio.mimeType, voice: audio.voice };
  }

  @Post('speech/transcribe')
  @Authorize({ roles: VOICE_LEARN_ROLES })
  @ApiOperation({
    summary: 'Transcribe farmer speech to Kinyarwanda text',
    description:
      'Used when smartphone users ask a question by voice on the Listen (Umva) tab. 422 when nothing was understood.',
  })
  async transcribe(@Body() dto: TranscribeSpeechDto) {
    const text = await this.speech.transcribe(dto.audioBase64, dto.mimeType?.trim() || 'audio/wav');
    if (!text?.trim()) throw new ServiceUnavailableException('Nta na kimwe byumvikanye mu ijwi');
    return { text: text.trim() };
  }

  @Get('voice-quiz-attempts')
  @Authorize({ roles: [RoleCode.Admin, RoleCode.BasicPhoneFarmer] })
  @ApiOperation({
    summary: 'Spoken IVR assessments taken during or after lessons',
    description: 'Admins may pass any userId; a basic-phone farmer only sees their own attempts.',
  })
  voiceQuizAttempts(@Query('userId') userId: string | undefined, @CurrentUser() actor: AuthenticatedUser) {
    const isAdmin = actor.roles.includes(RoleCode.Admin);
    const target = userId?.trim() || actor.id;
    if (!isAdmin && target !== actor.id) throw new ForbiddenException('Not allowed');
    return this.learning.listVoiceQuizAttempts(target);
  }

  @Get('configuration')
  @Authorize(admin(Permission.IvrConfigurationRead))
  @ApiOperation({ summary: 'View IVR configuration', description: '**Admin only.**' })
  configuration() {
    return this.settings.get(TELEPHONY_CHANNEL.Ivr);
  }

  @Patch('configuration')
  @Authorize(admin(Permission.IvrConfigurationManage))
  @ApiOperation({ summary: 'Update IVR configuration', description: '**Admin only.**' })
  updateConfiguration(@Body() dto: PatchIvrConfigurationDto, @CurrentUser() actor: AuthenticatedUser) {
    return this.settings.update(TELEPHONY_CHANNEL.Ivr, dto, actor.id);
  }

  @Get('sessions')
  @Authorize(admin(Permission.IvrSessionsRead))
  @ApiOperation({ summary: 'List IVR sessions', description: '**Admin only.**' })
  listSessions(@Query() query: ListIvrSessionsQueryDto): Promise<Paginated<unknown>> {
    return this.sessions.list(query);
  }

  @Get('sessions/:id')
  @Authorize(admin(Permission.IvrSessionsRead))
  @ApiOperation({ summary: 'View an IVR session', description: '**Admin only.**' })
  getSession(@Param('id', ParseUUIDPipe) id: string) {
    return this.sessions.get(id);
  }

  @Post('sessions/:id/terminate')
  @Authorize(admin(Permission.IvrSessionsManage))
  @ApiOperation({ summary: 'Terminate an active IVR session', description: '**Admin only.**' })
  terminate(@Param('id', ParseUUIDPipe) id: string) {
    return this.sessions.terminate(id);
  }

  @Get('analytics')
  @Authorize(admin(Permission.IvrAnalyticsRead))
  @ApiOkResponse({ type: IvrAnalyticsResponseDto })
  @ApiOperation({ summary: 'IVR analytics summary', description: '**Admin only.**' })
  analyticsSummary(): Promise<IvrAnalyticsResponseDto> {
    return this.analytics.summary();
  }
}