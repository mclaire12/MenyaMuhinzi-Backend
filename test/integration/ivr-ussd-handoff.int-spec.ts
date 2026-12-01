import { LearningChannel } from '../../src/generated/prisma/client';
import { RoleCode } from '../../src/modules/roles/rbac.constants';
import {
  API,
  bearer,
  createCourseFixture,
  createTestContext,
  resetDatabase,
  seedAndLogin,
  seedUser,
  type LoginResult,
  type SeededUser,
  type TestContext,
} from './helpers';

/**
 * Akanda USSD (*675#) hands the chosen lesson to an IVR call. Answering that call must
 * enter the same lesson call as choosing the lesson in the Tangira IVR menu.
 */
describe('USSD → IVR lesson handoff in the phone simulator (integration)', () => {
  let ctx: TestContext;
  let admin: SeededUser & LoginResult;
  let farmer: SeededUser;
  let courseId: string;
  let lessonId: string;

  beforeAll(async () => {
    ctx = await createTestContext();
  });

  afterAll(async () => ctx.close());

  beforeEach(async () => {
    await resetDatabase(ctx.prisma);
    await ctx.prisma.telephonyChannelSetting.update({
      where: { channel: 'IVR' },
      data: { isEnabled: true },
    });
    admin = await seedAndLogin(ctx, [RoleCode.Admin]);
    farmer = await seedUser(ctx.prisma, {
      roles: [RoleCode.BasicPhoneFarmer],
      phoneNumber: '+250788200011',
    });
    const tomatoId = (await ctx.prisma.crop.findUniqueOrThrow({ where: { code: 'TOMATO' } })).id;
    const course = await createCourseFixture(ctx, admin.id, {
      title: 'Tomato basics IVR',
      shortDescription: 'IVR course',
      detailedDescription: 'Tomato learning for basic phones.',
      cropId: tomatoId,
      category: 'CROP_PRODUCTION',
      targetAudience: 'BASIC_PHONE_FARMERS',
      difficulty: 'BEGINNER',
      learningObjectives: ['Grow tomatoes'],
      estimatedDurationMinutes: 30,
      language: 'rw',
    });
    courseId = course.body.id as string;
    await ctx
      .http()
      .post(`${API}/courses/${courseId}/publish`)
      .set(...bearer(admin.accessToken))
      .send({ scope: 'PLATFORM' });
    const module = await ctx
      .http()
      .post(`${API}/courses/${courseId}/modules`)
      .set(...bearer(admin.accessToken))
      .send({
        title: 'Tomato module',
        learningObjectives: ['Learn watering'],
        status: 'PUBLISHED',
      });
    const lesson = await ctx
      .http()
      .post(`${API}/modules/${module.body.id}/lessons`)
      .set(...bearer(admin.accessToken))
      .send({
        title: 'Watering tomatoes',
        description: 'Water at the base in the morning.',
        lessonType: 'TEXT',
        mainContent: 'Water tomato plants at the base early in the morning. Keep the soil moist.',
        learningObjectives: ['Water consistently'],
        status: 'PUBLISHED',
      });
    lessonId = lesson.body.id as string;
  });

  const simulate = (body: Record<string, unknown>) =>
    ctx
      .http()
      .post(`${API}/admin/ivr/simulate`)
      .set(...bearer(admin.accessToken))
      .send({ phoneNumber: farmer.phoneNumber, ...body });

  /** Tangira IVR: language → learn → course → enroll → module → lesson. */
  async function tangiraToLesson() {
    let res = await simulate({ digits: '' });
    const telephonySessionId = res.body.telephonySessionId as string;
    for (const digits of ['1', '1', '1', '1', '1', '1']) {
      res = await simulate({ digits, telephonySessionId });
      expect(res.status).toBeLessThan(300);
    }
    return res;
  }

  it('accepts startLesson and enters the same lesson call as Tangira IVR', async () => {
    const tangira = await tangiraToLesson();
    expect(tangira.body.call).toMatchObject({ phase: 'playing' });
    expect(tangira.body.lessonPlayback.lessonId).toBe(lessonId);

    // Answering the USSD-requested call: a new call with the lesson chosen on *675#.
    const handoff = await simulate({ digits: '', startLesson: { courseId, lessonId } });
    expect(handoff.status).toBe(201);
    expect(handoff.body.call).toMatchObject({ phase: 'playing' });
    expect(handoff.body.lessonPlayback.lessonId).toBe(lessonId);
    // Same keypad actions (ask, assessment, repeat, end) as the Tangira lesson call.
    const keys = (call: { keys: { key: string }[] }) => call.keys.map((item) => item.key).sort();
    expect(keys(handoff.body.call)).toEqual(keys(tangira.body.call));
    // Same lesson session management: the open IVR learning session for this lesson is reused.
    const sessions = await ctx.prisma.learningSession.findMany({
      where: { userId: farmer.id, channel: LearningChannel.IVR },
      select: { id: true },
    });
    expect(sessions).toHaveLength(1);
    const call = await ctx.prisma.ivrSession.findFirstOrThrow({
      where: { providerSessionId: handoff.body.telephonySessionId },
      select: { learningSessionId: true },
    });
    expect(call.learningSessionId).toBe(sessions[0]!.id);

    // Keys work inside the handed-off call: 8 = ask a question.
    const ask = await simulate({
      digits: '8',
      telephonySessionId: handoff.body.telephonySessionId,
      positionFraction: 0.5,
    });
    expect(ask.status).toBe(201);
    expect(ask.body.call.phase).not.toBe('playing');
  });

  it('saves how far the farmer listened and resumes there on the next handoff', async () => {
    await tangiraToLesson(); // enrolls the farmer
    const first = await simulate({ digits: '', startLesson: { courseId, lessonId } });
    await simulate({
      digits: '#',
      telephonySessionId: first.body.telephonySessionId,
      positionFraction: 0.5,
    });
    const progress = await ctx.prisma.lessonProgress.findUniqueOrThrow({
      where: { userId_lessonId: { userId: farmer.id, lessonId } },
    });
    expect(progress.progressPercentage).toBe(50);

    const again = await simulate({ digits: '', startLesson: { courseId, lessonId } });
    expect(again.body.call.phase).toBe('playing');
    expect(again.body.call.resumeAt).toBeCloseTo(0.5);
  });

  describe('voice first, with keys as an alternative (same through USSD and Tangira IVR)', () => {
    type Call = { phase: string; expect: string; listen?: { endSilenceMs: number } };
    const entryPoints: [
      string,
      () => Promise<{ body: { telephonySessionId: string; call: Call } }>,
    ][] = [
      [
        'Akanda USSD handoff',
        async () => {
          await tangiraToLesson(); // enrolls the farmer, as USSD does before requesting the call
          return simulate({ digits: '', startLesson: { courseId, lessonId } });
        },
      ],
      ['Tangira IVR', () => tangiraToLesson()],
    ];

    it.each(entryPoints)(
      '%s: prompts listen for speech and spoken answers drive the call',
      async (_name, enter) => {
        const start = await enter();
        const telephonySessionId = start.body.telephonySessionId;
        const turn = (body: Record<string, unknown>) => simulate({ telephonySessionId, ...body });
        expect(start.body.call.phase).toBe('playing');
        expect(start.body.call.listen).toBeUndefined(); // keys during playback, no open microphone

        // Key 0 (repeat) → spoken confirmation question → answer "yego" by voice.
        const confirm = await turn({ digits: '0', positionFraction: 0.4 });
        expect(confirm.body.call).toMatchObject({ phase: 'confirm', expect: 'yes-no' });
        expect(confirm.body.call.listen.endSilenceMs).toBeGreaterThan(0);
        expect(confirm.body.call.speech).toContain('Ese urifuza ko dusubiramo isomo?');
        const repeat = await turn({ digits: '', spokenText: 'Yego' });
        expect(repeat.body.call).toMatchObject({ phase: 'playing', resumeAt: 0 });

        // Key 8 (ask) → "oya" by voice goes back to the lesson where it was.
        const ask = await turn({ digits: '8', positionFraction: 0.3 });
        expect(ask.body.call.phase).toBe('confirm');
        const no = await turn({ digits: '', spokenText: 'Oya' });
        expect(no.body.call).toMatchObject({ phase: 'playing', resumeAt: 0.3 });

        // Silence while listening reports no-input and the call continues by itself.
        const confirmQuiz = await turn({ digits: '9', positionFraction: 0.3 });
        expect(confirmQuiz.body.call.phase).toBe('confirm');
        const silent = await turn({ digits: '', event: 'no-input' });
        expect(silent.body.call.phase).toBe('playing');

        // End of lesson: the after-lesson menu listens, and "soza" said aloud ends the call.
        const after = await turn({ digits: '', event: 'lesson-ended', positionFraction: 1 });
        expect(after.body.call).toMatchObject({ phase: 'after-lesson', expect: 'digit' });
        expect(after.body.call.listen).toBeDefined();
        const bye = await turn({ digits: '', spokenText: 'Soza' });
        expect(bye.body.call.phase).toBe('ended');
        expect(bye.body.call.speech).toContain('Murakoze kwiga na MenyaMuhinzi');

        const progress = await ctx.prisma.lessonProgress.findUniqueOrThrow({
          where: { userId_lessonId: { userId: farmer.id, lessonId } },
        });
        expect(progress.status).toBe('COMPLETED');
      },
    );

    it('keys still work at every voice prompt', async () => {
      const start = await simulate({ digits: '', startLesson: { courseId, lessonId } });
      const telephonySessionId = start.body.telephonySessionId;
      const confirm = await simulate({ telephonySessionId, digits: '0', positionFraction: 0.2 });
      expect(confirm.body.call.phase).toBe('confirm');
      expect((await simulate({ telephonySessionId, digits: '1' })).body.call.resumeAt).toBe(0);
    });
  });

  describe("each sub-chapter plays its own audio and text (never another lesson's)", () => {
    let secondLessonId: string;

    beforeEach(async () => {
      const moduleId = (await ctx.prisma.lesson.findUniqueOrThrow({ where: { id: lessonId } }))
        .moduleId;
      // Second sub-chapter of the same chapter: Markdown text, a TEXT document contentRef, no audio.
      const second = await ctx
        .http()
        .post(`${API}/modules/${moduleId}/lessons`)
        .set(...bearer(admin.accessToken))
        .send({
          title: 'Gusasira inyanya',
          description: 'Uko usasira.',
          lessonType: 'TEXT',
          contentRef: 'media/lessons/mulching.md',
          mainContent:
            '## Gusasira\n\n1. Shyira **ibyatsi** byumye.\n2. Siga umwanya ku gitsinsi.\n\n> **Inama:** Sasira nyuma yo kuhira.',
          learningObjectives: ['Gusasira neza'],
          status: 'PUBLISHED',
        });
      expect(second.status).toBe(201);
      secondLessonId = second.body.id as string;
      // First sub-chapter has its own recorded audio.
      const audio = await ctx
        .http()
        .post(`${API}/lessons/${lessonId}/resources`)
        .set(...bearer(admin.accessToken))
        .send({
          resourceType: 'AUDIO',
          contentRef: `media/audio/${lessonId}.wav`,
          title: 'Kuhira (ijwi)',
          mimeType: 'audio/wav',
        });
      expect(audio.status).toBe(201);
      await tangiraToLesson(); // enrolls the farmer
    });

    const handoff = (id: string) =>
      simulate({ digits: '', startLesson: { courseId, lessonId: id } });

    it.each(['USSD handoff', 'Tangira IVR'])(
      '%s: lesson 1 plays its own recording, lesson 2 its own text',
      async (entry) => {
        const first =
          entry === 'USSD handoff'
            ? await handoff(lessonId)
            : await simulate({ digits: '' }).then(async (res) => {
                let step = res;
                for (const digits of ['1', '1', '1', '1', '1'])
                  step = await simulate({
                    digits,
                    telephonySessionId: res.body.telephonySessionId,
                  });
                return simulate({ digits: '1', telephonySessionId: res.body.telephonySessionId });
              });
        expect(first.body.lessonPlayback).toMatchObject({
          lessonId,
          audioUrl: `media/audio/${lessonId}.wav`,
          audioSource: 'lesson-audio',
        });

        const second = await handoff(secondLessonId);
        expect(second.body.lessonPlayback.lessonId).toBe(secondLessonId);
        // No recording for this sub-chapter: never lesson 1's file, a crop/position demo file or its .md document.
        expect(second.body.lessonPlayback.audioUrl).toBeNull();
        expect(second.body.lessonPlayback.audioSource).toBe('lesson-text');
        const spoken = (second.body.lessonPlayback.parts as { text: string }[])
          .map((part) => part.text)
          .join(' ');
        expect(spoken).toContain('Isomo: Gusasira inyanya.');
        expect(spoken).toContain(
          'Gusasira. Shyira ibyatsi byumye. Siga umwanya ku gitsinsi. Inama: Sasira nyuma yo kuhira.',
        );
        expect(spoken).not.toMatch(/[#*>]/);
        expect(spoken).not.toContain('Water tomato plants');
      },
    );

    it('asking the same lessons again (cached or not) still returns each lesson its own audio', async () => {
      const ids = [lessonId, secondLessonId, lessonId, secondLessonId];
      const results = await Promise.all(ids.map((id) => handoff(id)));
      results.forEach((res, index) => {
        expect(res.body.lessonPlayback.lessonId).toBe(ids[index]);
        expect(res.body.lessonPlayback.audioUrl).toBe(
          ids[index] === lessonId ? `media/audio/${lessonId}.wav` : null,
        );
      });
    });
  });

  it('keeps strict validation: bad startLesson and unknown fields are rejected', async () => {
    const bad = await simulate({ digits: '', startLesson: { courseId: 'nope', lessonId } });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toMatch(/courseId/);
    const unknown = await simulate({ digits: '', startLessonX: true });
    expect(unknown.status).toBe(400);
    expect(JSON.stringify(unknown.body)).toMatch(/should not exist/);
    // startLesson belongs to the call simulator, not to speech synthesis.
    const synth = await ctx
      .http()
      .post(`${API}/admin/ivr/speech/synthesize`)
      .set(...bearer(admin.accessToken))
      .send({ text: 'Muraho', startLesson: { courseId, lessonId } });
    expect(synth.status).toBe(400);
  });
});
