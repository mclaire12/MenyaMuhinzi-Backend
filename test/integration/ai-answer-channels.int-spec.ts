import { AI_PROVIDERS } from '../../src/modules/ai/orchestration/ai.interfaces';
import { RoleCode } from '../../src/modules/roles/rbac.constants';
import { TestDoubleAiProvider, TEST_AI_PROVIDER_ID } from '../fixtures/ai-test-doubles';
import {
  API,
  bearer,
  createCourseFixture,
  createTestContext,
  drainAiQueue,
  resetDatabase,
  seedAndLogin,
  seedUser,
  skipQueuedAiJobs,
  type LoginResult,
  type SeededUser,
  type TestContext,
} from './helpers';

/**
 * One chatbot for every channel: a smartphone farmer typing and a basic-phone farmer
 * speaking in an IVR call get their answer from the same assistant, prompts, knowledge and
 * answer format. On the phone, the same answer is shown as text and spoken.
 */
describe('Shared farmer chatbot across smartphone and IVR (integration)', () => {
  let ctx: TestContext;
  let admin: SeededUser & LoginResult;
  let smartphone: SeededUser & LoginResult;
  let basicPhone: SeededUser;
  let assistantId: string;
  let courseId: string;
  let lessonId: string;
  const provider = new TestDoubleAiProvider();

  const QUESTION = 'Ni izihe ndwara zikunze kwibasira amashu?';
  const ANSWER = [
    'Indwara zikunze kwibasira amashu ni ububore bw’umukara (black rot) n’uruhumbu.',
    '',
    '- **Ububore bw’umukara:** amababi aba umuhondo ku nkengero.',
    '- **Uruhumbu:** utudomo tw’umweru munsi y’amababi.',
    '',
    '> **Inama:** Koresha imbuto nzima kandi uhinduranye ibihingwa buri gihembwe.',
    '> **Icyitonderwa:** Ntukoreshe imiti utagishije inama umujyanama w’ubuhinzi.',
  ].join('\n');

  beforeAll(async () => {
    ctx = await createTestContext({ overrides: [{ token: AI_PROVIDERS, value: [provider] }] });
  });

  afterAll(async () => ctx.close());

  beforeEach(async () => {
    await resetDatabase(ctx.prisma);
    skipQueuedAiJobs(ctx);
    provider.reset();
    await ctx.prisma.telephonyChannelSetting.update({
      where: { channel: 'IVR' },
      data: { isEnabled: true },
    });
    admin = await seedAndLogin(ctx, [RoleCode.Admin]);
    smartphone = await seedAndLogin(ctx, [RoleCode.SmartphoneFarmer]);
    basicPhone = await seedUser(ctx.prisma, {
      roles: [RoleCode.BasicPhoneFarmer],
      phoneNumber: '+250788200031',
    });

    // The farmer assistant, configured with a (test) model.
    const as = bearer(admin.accessToken);
    const assistant = await ctx
      .http()
      .post(`${API}/admin/ai/assistants`)
      .set(...as)
      .send({
        code: 'FARMER_GENERAL',
        name: 'Umufasha w’ubuhinzi',
        assistantType: 'GENERAL_AGRICULTURE',
        purpose: 'Help farmers with crop questions',
        supportedLanguages: ['rw', 'en'],
        defaultLanguage: 'rw',
      })
      .expect(201);
    assistantId = assistant.body.id as string;
    await ctx
      .http()
      .post(`${API}/admin/ai/assistants/${assistantId}/activate`)
      .set(...as)
      .expect(200);
    const model = await ctx
      .http()
      .post(`${API}/admin/ai/models`)
      .set(...as)
      .send({
        provider: TEST_AI_PROVIDER_ID,
        modelName: 'test-model',
        modelVersion: '2026-01',
        displayName: 'Test model',
        capabilities: ['TEXT_GENERATION'],
        supportedLanguages: ['en', 'rw'],
      })
      .expect(201);
    await ctx
      .http()
      .post(`${API}/admin/ai/models/${model.body.id}/activate`)
      .set(...as)
      .expect(200);
    const configuration = await ctx
      .http()
      .post(`${API}/admin/ai/model-configurations`)
      .set(...as)
      .send({ assistantId, primaryModelId: model.body.id })
      .expect(201);
    await ctx
      .http()
      .post(`${API}/admin/ai/model-configurations/${configuration.body.id}/activate`)
      .set(...as)
      .expect(200);

    // A published lesson the basic-phone farmer is listening to.
    const cabbageId = (await ctx.prisma.crop.findUniqueOrThrow({ where: { code: 'CABBAGE' } })).id;
    const course = await createCourseFixture(ctx, admin.id, {
      title: 'Guhinga amashu',
      shortDescription: 'Amashu',
      detailedDescription: 'Ubuhinzi bw’amashu.',
      cropId: cabbageId,
      category: 'CROP_PRODUCTION',
      targetAudience: 'BASIC_PHONE_FARMERS',
      difficulty: 'BEGINNER',
      learningObjectives: ['Kurinda amashu'],
      estimatedDurationMinutes: 20,
      language: 'rw',
    });
    courseId = course.body.id as string;
    await ctx
      .http()
      .post(`${API}/courses/${courseId}/publish`)
      .set(...as)
      .send({ scope: 'PLATFORM' });
    const module = await ctx
      .http()
      .post(`${API}/courses/${courseId}/modules`)
      .set(...as)
      .send({ title: 'Indwara', learningObjectives: ['Kumenya indwara'], status: 'PUBLISHED' });
    const lesson = await ctx
      .http()
      .post(`${API}/modules/${module.body.id}/lessons`)
      .set(...as)
      .send({
        title: 'Kurwanya indwara z’amashu',
        description: 'Indwara z’amashu n’uko zirindwa.',
        lessonType: 'TEXT',
        mainContent: '## Indwara\n\nKoresha **imbuto nzima** kandi uhinduranye ibihingwa.',
        learningObjectives: ['Kumenya indwara'],
        status: 'PUBLISHED',
      });
    lessonId = lesson.body.id as string;
  });

  it('answers the same question through the smartphone chat and an IVR call with one pipeline', async () => {
    provider.respondWith({
      content: ANSWER,
      usage: { inputTokens: 50, outputTokens: 60, totalTokens: 110 },
    });
    provider.respondWith({
      content: ANSWER,
      usage: { inputTokens: 50, outputTokens: 60, totalTokens: 110 },
    });

    // --- smartphone farmer types the question (the app opens the first available assistant)
    const assistants = await ctx
      .http()
      .get(`${API}/ai/assistants`)
      .set(...bearer(smartphone.accessToken))
      .expect(200);
    expect(assistants.body.data[0].id).toBe(assistantId);
    const conversation = await ctx
      .http()
      .post(`${API}/ai/conversations`)
      .set(...bearer(smartphone.accessToken))
      .send({ assistantId, title: QUESTION })
      .expect(201);
    await ctx
      .http()
      .post(`${API}/ai/conversations/${conversation.body.id}/messages`)
      .set(...bearer(smartphone.accessToken))
      .send({ content: QUESTION })
      .expect(201);
    await drainAiQueue(ctx);
    const chat = await ctx
      .http()
      .get(`${API}/ai/conversations/${conversation.body.id}/messages`)
      .set(...bearer(smartphone.accessToken))
      .expect(200);
    const chatRows = (Array.isArray(chat.body) ? chat.body : chat.body.data) as {
      role: string;
      content: string;
    }[];
    expect(chatRows.find((row) => row.role === 'ASSISTANT')?.content).toBe(ANSWER);

    // --- basic-phone farmer: lesson call (USSD handoff) → 8 → "yego" → speaks the question
    const simulate = (body: Record<string, unknown>) =>
      ctx
        .http()
        .post(`${API}/admin/ivr/simulate`)
        .set(...bearer(admin.accessToken))
        .send({ phoneNumber: basicPhone.phoneNumber, ...body });
    const call = await simulate({ digits: '', startLesson: { courseId, lessonId } });
    const telephonySessionId = call.body.telephonySessionId as string;
    await simulate({ telephonySessionId, digits: '8', positionFraction: 0.4 });
    const asking = await simulate({ telephonySessionId, digits: '', spokenText: 'Yego' });
    expect(asking.body.call).toMatchObject({ phase: 'asking', expect: 'speech' });
    const answered = await simulate({ telephonySessionId, digits: '', spokenText: QUESTION });
    expect(answered.status).toBe(201);

    // Same answer as the app, shown as text in the testing interface…
    expect(answered.body.voiceReply).toBe(ANSWER);
    // …and spoken in the call: the same words without formatting, then the next prompt.
    expect(answered.body.call.phase).toBe('ask-more');
    const speech = answered.body.call.speech as string;
    expect(speech).toContain(
      'Indwara zikunze kwibasira amashu ni ububore bw’umukara (black rot) n’uruhumbu.',
    );
    expect(speech).toContain('Ububore bw’umukara: amababi aba umuhondo ku nkengero.');
    expect(speech).toContain('Inama: Koresha imbuto nzima');
    expect(speech).toContain('Icyitonderwa: Ntukoreshe imiti');
    expect(speech).not.toMatch(/[*#>]/);
    expect(speech).toContain('Ese hari ikindi kibazo ufite?');
    // Voice stays the default: the next prompt listens for speech.
    expect(answered.body.call.listen).toBeDefined();

    // Both channels went through the same assistant and the same prompt (answer format included).
    expect(provider.calls).toHaveLength(2);
    const [app, phone] = provider.calls;
    for (const input of [app!, phone!]) {
      expect(input.prompt.system).toContain('Answer format');
      expect(input.prompt.system).toContain('1. Direct answer');
      expect(input.prompt.messages.at(-1)).toEqual({ role: 'user', content: QUESTION });
    }
    expect(phone!.prompt.system).toContain('The lesson the farmer is studying');
    expect(phone!.prompt.system).toContain('Koresha imbuto nzima kandi uhinduranye ibihingwa.');
    // Identical prompt apart from the lesson section, which only the call has.
    const withoutLesson = (system: string) =>
      system
        .split('\n\n')
        .filter((section) => !section.startsWith('The lesson the farmer is studying'));
    expect(withoutLesson(app!.prompt.system)).toEqual(withoutLesson(phone!.prompt.system));

    // The phone question and answer are kept in the farmer's own conversation, like a chat.
    const phoneConversation = await ctx.prisma.aiConversation.findFirstOrThrow({
      where: { userId: basicPhone.id },
      include: { messages: { orderBy: { sequence: 'asc' } } },
    });
    expect(phoneConversation.assistantId).toBe(assistantId);
    expect(phoneConversation.messages.map((m) => [m.role, m.content])).toEqual([
      ['USER', QUESTION],
      ['ASSISTANT', ANSWER],
    ]);
  });

  it('keeps follow-up questions in the same conversation and falls back honestly on failure', async () => {
    provider.respondWith({
      content: ANSWER,
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    });
    provider.failWith('provider down', false);
    const simulate = (body: Record<string, unknown>) =>
      ctx
        .http()
        .post(`${API}/admin/ivr/simulate`)
        .set(...bearer(admin.accessToken))
        .send({ phoneNumber: basicPhone.phoneNumber, ...body });
    const call = await simulate({ digits: '', startLesson: { courseId, lessonId } });
    const telephonySessionId = call.body.telephonySessionId as string;
    await simulate({ telephonySessionId, digits: '8', positionFraction: 0.4 });
    await simulate({ telephonySessionId, digits: '', spokenText: 'Yego' });
    await simulate({ telephonySessionId, digits: '', spokenText: QUESTION });
    // "Yego" to another question, then a second question in the same call.
    await simulate({ telephonySessionId, digits: '', spokenText: 'Yego' });
    const second = await simulate({
      telephonySessionId,
      digits: '',
      spokenText: 'Nabyirinda nte?',
    });
    expect(second.body.voiceReply).toMatch(/Ntabwo nabashije kubona igisubizo cyizewe ubu/);
    expect(second.body.call.speech).toContain('agronome');
    expect(provider.calls[1]!.prompt.messages).toEqual([
      { role: 'user', content: QUESTION },
      { role: 'assistant', content: ANSWER },
      { role: 'user', content: 'Nabyirinda nte?' },
    ]);
    expect(await ctx.prisma.aiConversation.count({ where: { userId: basicPhone.id } })).toBe(1);
  });
});
