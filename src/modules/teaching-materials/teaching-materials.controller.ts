import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import type { AuthenticatedUser } from '../auth/auth.types';
import { Authorize, CurrentUser } from '../auth/decorators/auth.decorators';
import { Permission, RoleCode } from '../roles/rbac.constants';
import {
  CreateTeachingMaterialDto,
  GenerateTeachingMaterialDto,
  GeneratedTeachingDraftDto,
  PublishTeachingMaterialGroupsDto,
  TeachingMaterialResponseDto,
  UpdateTeachingMaterialDto,
} from './dto/teaching-material.dto';
import { TeachingMaterialsService } from './teaching-materials.service';

const facilitators = {
  roles: [RoleCode.Facilitator, RoleCode.Admin],
  permissions: [Permission.TeachingMaterialsManage],
};
const readers = {
  roles: [
    RoleCode.Facilitator,
    RoleCode.Admin,
    RoleCode.SmartphoneFarmer,
    RoleCode.BasicPhoneFarmer,
  ],
  permissions: [Permission.TeachingMaterialsRead],
};

@ApiTags('Teaching materials')
@ApiBadRequestResponse({ type: ErrorResponseDto, description: 'Validation failed' })
@Controller('teaching-materials')
export class TeachingMaterialsController {
  constructor(private readonly materials: TeachingMaterialsService) {}

  @Post('generate')
  @Authorize(facilitators)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Generate a teaching-material draft',
    description:
      'Composes a practical in-person session outline. Uses the free Groq/Gemini backend key when configured, otherwise a safe template. **Facilitator.**',
  })
  @ApiOkResponse({ type: GeneratedTeachingDraftDto })
  generate(@Body() dto: GenerateTeachingMaterialDto): Promise<GeneratedTeachingDraftDto> {
    return this.materials.generate(dto);
  }

  @Post()
  @Authorize(facilitators)
  @ApiOperation({ summary: 'Save a teaching material as draft', description: '**Facilitator.**' })
  @ApiCreatedResponse({ type: TeachingMaterialResponseDto })
  create(
    @Body() dto: CreateTeachingMaterialDto,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<TeachingMaterialResponseDto> {
    return this.materials.create(dto, actor);
  }

  @Get()
  @Authorize(facilitators)
  @ApiOperation({ summary: 'List my teaching materials', description: '**Facilitator.**' })
  @ApiOkResponse({ type: TeachingMaterialResponseDto, isArray: true })
  listMine(@CurrentUser() actor: AuthenticatedUser): Promise<TeachingMaterialResponseDto[]> {
    return this.materials.listMine(actor);
  }

  @Get('for-me')
  @Authorize({
    roles: [RoleCode.SmartphoneFarmer, RoleCode.BasicPhoneFarmer],
    permissions: [Permission.TeachingMaterialsRead],
  })
  @ApiOperation({
    summary: 'List teaching materials published to my groups',
    description: '**Farmer.**',
  })
  @ApiOkResponse({ type: TeachingMaterialResponseDto, isArray: true })
  listForMe(@CurrentUser() actor: AuthenticatedUser): Promise<TeachingMaterialResponseDto[]> {
    return this.materials.listForMe(actor);
  }

  @Get(':id')
  @Authorize(readers)
  @ApiOperation({
    summary: 'Get one teaching material',
    description: 'Owner, admin, or farmer when published to their group.',
  })
  @ApiOkResponse({ type: TeachingMaterialResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  @ApiForbiddenResponse({ type: ErrorResponseDto })
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<TeachingMaterialResponseDto> {
    return this.materials.findOne(id, actor);
  }

  @Patch(':id')
  @Authorize(facilitators)
  @ApiOperation({ summary: 'Update a teaching material', description: '**Facilitator (owner).**' })
  @ApiOkResponse({ type: TeachingMaterialResponseDto })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTeachingMaterialDto,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<TeachingMaterialResponseDto> {
    return this.materials.update(id, dto, actor);
  }

  @Post(':id/archive')
  @HttpCode(HttpStatus.OK)
  @Authorize(facilitators)
  @ApiOperation({ summary: 'Archive a teaching material', description: '**Facilitator (owner).**' })
  @ApiOkResponse({ type: TeachingMaterialResponseDto })
  archive(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<TeachingMaterialResponseDto> {
    return this.materials.archive(id, actor);
  }

  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  @Authorize(facilitators)
  @ApiOperation({ summary: 'Restore an archived teaching material', description: '**Facilitator (owner).**' })
  @ApiOkResponse({ type: TeachingMaterialResponseDto })
  restore(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<TeachingMaterialResponseDto> {
    return this.materials.restore(id, actor);
  }

  @Put(':id/groups')
  @Authorize(facilitators)
  @ApiOperation({
    summary: 'Publish a teaching material to facilitator groups',
    description: 'Replaces the group list and sets status to PUBLISHED. **Facilitator (owner).**',
  })
  @ApiOkResponse({ type: TeachingMaterialResponseDto })
  publish(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PublishTeachingMaterialGroupsDto,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<TeachingMaterialResponseDto> {
    return this.materials.publishToGroups(id, dto.groupIds, actor);
  }
}
