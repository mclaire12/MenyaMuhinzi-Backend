import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MinLength } from 'class-validator';
import type { Paginated } from '../../../common/dto/pagination.dto';
import type { AuthenticatedUser } from '../../auth/auth.types';
import { Authorize, CurrentUser } from '../../auth/decorators/auth.decorators';
import { Permission, RoleCode } from '../../roles/rbac.constants';
import { TELEPHONY_CHANNEL } from '../../telephony/telephony.constants';
import { TelephonySettingsService } from '../../telephony/telephony-settings.service';
import { IvrAnalyticsResponseDto, ListIvrSessionsQueryDto, PatchIvrConfigurationDto } from '../dto/ivr.dto';
import { IvrAnalyticsService } from '../ivr-analytics.service';
import { IvrGatewayService } from '../ivr-gateway.service';
import { IvrSessionService } from '../ivr-session.service';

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
}

const admin = (permission: Permission) => ({ roles: [RoleCode.Admin], permissions: [permission] });

@ApiTags('IVR admin')
@Controller('admin/ivr')
export class AdminIvrController {
  constructor(
    private readonly sessions: IvrSessionService,
    private readonly settings: TelephonySettingsService,
    private readonly analytics: IvrAnalyticsService,
    private readonly gateway: IvrGatewayService,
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