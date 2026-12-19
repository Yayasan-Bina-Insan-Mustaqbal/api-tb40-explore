const request = require('supertest');
const app = require('../app');
const { pb } = require('../services/pocketbase');

describe('v0.3 Submissions Router Endpoints', () => {
  let createdSubmissionId = null;
  // Exercise the in-memory fallback without ever contacting a PocketBase instance.
  beforeAll(() => { jest.spyOn(pb, 'send').mockRejectedValue(new Error('Offline test')); });
  afterAll(() => { jest.restoreAllMocks(); });

  it('POST /api/v0.3/submissions should create a submission and return unique ID & timestamp', async () => {
    const response = await request(app)
      .post('/api/v0.3/submissions')
      .send({
        type: 'tb40',
        is_observer: true,
        subject_name: 'Budi Test'
      });

    expect(response.statusCode).toBe(201);
    expect(response.body.id).toBeDefined();
    expect(response.body.saved).toBe(true);
    expect(response.body.timestamp).toBeDefined();
    createdSubmissionId = response.body.id;
  });

  it('POST /api/v0.3/submissions should auto-detect tb40anak for age < 15', async () => {
    const response = await request(app)
      .post('/api/v0.3/submissions')
      .send({
        birth_date: '2015-05-10' // ~11 years old
      });

    expect(response.statusCode).toBe(201);
    expect(response.body.type).toBe('tb40anak');
    expect(response.body.determined_by).toBe('age_detection');
  });

  it('POST /api/v0.3/submissions should auto-detect tb40 for age >= 15', async () => {
    const response = await request(app)
      .post('/api/v0.3/submissions')
      .send({
        birth_date: '1998-03-25' // ~28 years old
      });

    expect(response.statusCode).toBe(201);
    expect(response.body.type).toBe('tb40');
    expect(response.body.determined_by).toBe('age_detection');
  });

  it('GET /api/v0.3/submissions/:id should return submission state, halfway_report, and next_tier', async () => {
    const response = await request(app).get(`/api/v0.3/submissions/${createdSubmissionId}`);
    expect(response.statusCode).toBe(200);
    expect(response.body.id).toBe(createdSubmissionId);
    expect(response.body.halfway_report).toBeDefined();
    expect(response.body.halfway_report.completion_percentage).toBe(0);
    expect(response.body.next_tier).toBeDefined();
    expect(typeof response.body.next_tier).toBe('string');
  });

  it('POST /api/v0.3/submissions/:id/evaluate should save step and return updated halfway_report', async () => {
    const response = await request(app)
      .post(`/api/v0.3/submissions/${createdSubmissionId}/evaluate`)
      .send({
        sequence_number: 1,
        answers: {
          tier_1: { introvert: 60, extrovert: 40 }
        }
      });

    expect(response.statusCode).toBe(200);
    expect(response.body.saved).toBe(true);
    expect(response.body.next_tier).toBe('tier_2');
    expect(response.body.halfway_report.completion_percentage).toBe(25);
  });

  it('PATCH /api/v0.3/submissions/:id/profile should update profile data and auto-detect age', async () => {
    const response = await request(app)
      .patch(`/api/v0.3/submissions/${createdSubmissionId}/profile`)
      .send({
        subject_name: 'Ahmad Profile Updated',
        birth_date: '2016-01-01'
      });

    expect(response.statusCode).toBe(200);
    expect(response.body.saved).toBe(true);
    expect(response.body.subject_name).toBe('Ahmad Profile Updated');
    expect(response.body.type).toBe('tb40anak');
    expect(response.body.determined_by).toBe('age_detection');
  });

  it('PATCH /api/v0.3/submissions/:id/contact should enrich submission with email and phone', async () => {
    const response = await request(app)
      .patch(`/api/v0.3/submissions/${createdSubmissionId}/contact`)
      .send({
        email: 'test@insanmustaqbal.or.id',
        phone: '+6281234567890'
      });

    expect(response.statusCode).toBe(200);
    expect(response.body.updated).toBe(true);
    expect(response.body.contact.email).toBe('test@insanmustaqbal.or.id');
    expect(response.body.contact.phone).toBe('+6281234567890');
  });

  it('GET /api/v0.3/submissions/:id/share should return public view-only result payload with dual result keys', async () => {
    const response = await request(app).get(`/api/v0.3/submissions/${createdSubmissionId}/share`);
    expect(response.statusCode).toBe(200);
    expect(response.body.id).toBe(createdSubmissionId);
    expect(response.body.is_observer).toBe(true);
    expect(response.body.subject_name).toBe('Ahmad');
    // Dual keys: primary `result` and back-compat `results`
    expect(response.body).toHaveProperty('result');
    expect(response.body).toHaveProperty('results');
    expect(response.body).toHaveProperty('halfway_report');
    expect(response.body).toHaveProperty('next_tier');
  });

  it.each([true, false])('limits profile fields to the owner (anonymous: %s)', async anonymous => {
    const owner = request.agent(app);
    const { body } = await owner.post('/api/v0.3/submissions').send({
      subject_name: 'Fulan Ujicoba', age: 30, birth_date: '1996-01-01',
      is_anonymous: anonymous, is_observer: false
    }).expect(201);
    const path = '/api/v0.3/submissions/' + body.id;
    const personal = await owner.get(path).expect(200);
    expect(personal.headers['cache-control']).toContain('no-store');
    expect(personal.body).not.toHaveProperty('report_owner_hash');
    if (!anonymous) {
      expect(personal.body).toMatchObject({ subject_name: 'Fulan Ujicoba', age: 30, birth_date: '1996-01-01' });
    } else {
      expect(personal.body).not.toHaveProperty('subject_name');
      expect(personal.body).not.toHaveProperty('birth_date');
      expect(personal.body).not.toHaveProperty('age');
    }
    for (const response of [
      await owner.get(path + '/share').expect(200),
      await request(app).get(path).set('Cookie', 'tb40_owner=invalid').expect(200)
    ]) {
      expect(response.body.subject_name).toBe(anonymous ? undefined : 'Fulan');
      expect(response.body).not.toHaveProperty('age');
      expect(response.body).not.toHaveProperty('birth_date');
      expect(response.text).not.toContain('Ujicoba');
    }
  });

  it('GET /api/v0.3/events/:eventId/submissions should return array of submissions for event', async () => {
    const response = await request(app).get('/api/v0.3/events/event_test_123/submissions');
    expect(response.statusCode).toBe(200);
    expect(response.body.event_id).toBe('event_test_123');
    expect(Array.isArray(response.body.submissions)).toBe(true);
  });

  it('POST /api/v0.3/submissions should set anonymous submissions to incomplete', async () => {
    const response = await request(app)
      .post('/api/v0.3/submissions')
      .send({ is_anonymous: true, type: 'tb40' });

    expect(response.statusCode).toBe(201);
    expect(response.body.status).toBe('incomplete');
  });

  it('evaluate with increasing sequence_number should not 409 on tier3 multi-part', async () => {
    // Create fresh submission for multi-step flow
    const createRes = await request(app)
      .post('/api/v0.3/submissions')
      .send({ type: 'tb40', is_observer: true, subject_name: 'Seq Test' });
    const sid = createRes.body.id;

    // Tier 1
    const t1 = await request(app)
      .post(`/api/v0.3/submissions/${sid}/evaluate`)
      .send({ sequence_number: 1, answers: { tier_1: { introvert: 50, extrovert: 50 } } });
    expect(t1.statusCode).toBe(200);

    // Tier 2
    const t2 = await request(app)
      .post(`/api/v0.3/submissions/${sid}/evaluate`)
      .send({ sequence_number: 2, answers: { tier_2: ['karsa', 'cipta', 'rasa'] } });
    expect(t2.statusCode).toBe(200);

    // Profile unlock
    await request(app)
      .patch(`/api/v0.3/submissions/${sid}/profile`)
      .send({ subject_name: 'Seq Test', age: 25 });

    // Tier 3 part 1 (seq 3)
    const t3p1 = await request(app)
      .post(`/api/v0.3/submissions/${sid}/evaluate`)
      .send({ sequence_number: 3, answers: { tier_3: { sub_1: 50, sub_2: 60, sub_3: 70 } } });
    expect(t3p1.statusCode).toBe(200);

    // Tier 3 part 2 (seq 4) — must NOT 409
    const t3p2 = await request(app)
      .post(`/api/v0.3/submissions/${sid}/evaluate`)
      .send({ sequence_number: 4, answers: { tier_3: { sub_4: 50, sub_5: 60, sub_6: 70 } } });
    expect(t3p2.statusCode).toBe(200);
    expect(t3p2.body.next_tier).toBeDefined();
  });

  it('resumes 14 saved pillars at round nine, deduplicates concurrent saves and rejects stale edits', async () => {
    const { body: session } = await request(app).post('/api/v0.3/submissions')
      .send({ type: 'tb40', subject_name: 'Uji' }).expect(201);
    const path = `/api/v0.3/submissions/${session.id}`;
    const save = (sequence_number, answers) => request(app).post(path + '/evaluate')
      .send({ sequence_number, request_precision: true, answers });
    const answers = {
      tier_1: { extrovert: 25, introvert: 75 },
      tier_2: ['cipta', 'karsa', 'rasa'],
      tier_3: { sub_1: 64, sub_10: 23, sub_11: 35, sub_12: 23, sub_13: 31, sub_14: 31, sub_15: 80, sub_16: 15, sub_17: 30, sub_18: 15, sub_2: 64, sub_3: 85, sub_4: 95, sub_5: 15, sub_6: 95, sub_7: 40, sub_8: 15, sub_9: 40 },
      tier_4: { p_11: 95, p_13: 68, p_14: 80, p_16: 68, p_18: 68, p_25: 81, p_26: 95, p_29: 15, p_30: 63, p_34: 80, p_4: 81, p_40: 85, p_6: 20, p_8: 95 }
    };
    const first = await save(19, answers).expect(200);
    expect(first.body).toMatchObject({ current_part: 9, completed_pillars_count: 14 });
    expect(first.body.questions.map(q => q.id)).toEqual(['p_10', 'p_28', 'p_32']);
    const round = { tier_4: { p_10: 0, p_28: 65, p_32: 80 } };
    const results = await Promise.all([save(20, round), save(20, round)]);
    for (const result of results) {
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({ saved: true, current_part: 10, completed_pillars_count: 17, sequence_number: 20 });
    }
    const replay = await save(19, round).expect(200);
    expect(replay.body.sequence_number).toBe(20);
    const changed = { tier_4: { p_10: 45 } };
    const conflict = await save(20, changed).expect(409);
    expect(conflict.body).toMatchObject({ saved: false, current_sequence: 20 });
    await save(21, changed).expect(200);
    const stored = await request(app).get(path).expect(200);
    expect(stored.body.answers.tier_4).toEqual({ ...answers.tier_4, ...round.tier_4, p_10: 45 });
  });

  it('GET /api/v0.3/submissions/:id after evaluate should expose next_tier matching evaluate response', async () => {
    const getRes = await request(app).get(`/api/v0.3/submissions/${createdSubmissionId}`);
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.next_tier).toBeDefined();
    // After profile was updated (tier_1 answers only), next_tier should be tier_2
    expect(getRes.body.next_tier).toBe('tier_2');
  });
});

describe('v0.3 submission organizations', () => {
  const org = { id: 'org000000000001', code: 'rumah-belajar-al-fitrah', name: 'Rumah Belajar Al Fithrah' };
  const metadata = { org_id: org.code, org_name: org.name };
  const empty = { org_id: null, org_name: null };
  const record = {
    id: 'test', type: 'tb40', answers: {}, org_id: org.id, expand: { org_id: org }
  };
  const path = '/api/v0.3/submissions';
  let organizations, submissions;

  beforeEach(() => {
    organizations = {
      getList: jest.fn().mockResolvedValue({ items: [org] })
    };
    submissions = {
      create: jest.fn(async data => data.org_id ? record : { ...data, id: 'legacy' }),
      getOne: jest.fn().mockResolvedValue(record),
      update: jest.fn(async (id, data) => ({ ...record, ...data })),
      getFullList: jest.fn().mockResolvedValue([record, { id: 'legacy', org_id: '' }])
    };
    jest.spyOn(pb, 'collection').mockImplementation(name => ({ organizations, submissions })[name]);
  });

  afterEach(() => { jest.restoreAllMocks(); });

  it('stores the relation ID and returns the public code and name on creation', async () => {
    const response = await request(app).post(path).send({ org_id: org.code }).expect(201);
    expect(organizations.getList).toHaveBeenCalledWith(1, 1, expect.objectContaining({
      filter: pb.filter('code = {:code}', { code: org.code })
    }));
    expect(submissions.create).toHaveBeenCalledWith(
      expect.objectContaining({ org_id: org.id }), { expand: 'org_id' }
    );
    expect(response.body).toMatchObject(metadata);
  });

  it.each([[{}, 0], [{ org_id: 'unknown' }, 1]])('accepts unlinked submissions %j', async (body, queries) => {
    organizations.getList.mockResolvedValue({ items: [] });
    const response = await request(app).post(path).send(body).expect(201);
    expect(organizations.getList).toHaveBeenCalledTimes(queries);
    expect(submissions.create.mock.calls[0][0].org_id).toBeNull();
    expect(response.body).toMatchObject(empty);
  });

  it('changes the profile relation only for a recognized code', async () => {
    const profile = path + '/test/profile';
    const linked = await request(app).patch(profile).send({ org_id: org.code }).expect(200);
    expect(linked.body).toMatchObject(metadata);
    expect(submissions.update.mock.calls[0][2]).toEqual({ expand: 'org_id' });
    expect(submissions.update.mock.calls[0][1].org_id).toBe(org.id);
    organizations.getList.mockResolvedValue({ items: [] });
    await request(app).patch(profile).send({ org_id: 'unknown' }).expect(200);
    await request(app).patch(profile).send({ age: 21 }).expect(200);
    await request(app).patch(path + '/test/contact').send({ phone: '123' }).expect(200);
    await request(app).post(path + '/test/evaluate').send({ answers: {} }).expect(200);
    expect(organizations.getList).toHaveBeenCalledTimes(2);
    for (const [, data] of submissions.update.mock.calls.slice(1)) {
      expect(data).not.toHaveProperty('org_id');
    }
  });

  it('clears the profile organization only on explicit null', async () => {
    submissions.update.mockResolvedValueOnce({ ...record, org_id: '', expand: {} });
    const cleared = await request(app).patch(path + '/test/profile').send({ org_id: null }).expect(200);
    expect(submissions.update.mock.calls[0][1].org_id).toBe('');
    expect(cleared.body).toMatchObject(empty);
  });

  it('persists precision opt-in and keeps existing answers on resume', async () => {
    const tier_3 = Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`sub_${i + 1}`, 80]));
    const answers = { tier_1: { introvert: 60, extrovert: 40 }, tier_2: ['karsa', 'cipta', 'rasa'], tier_3 };
    submissions.getOne.mockResolvedValue({ ...record, subject_name: 'Uji', answers });
    const start = await request(app).post(path + '/test/evaluate').send({ request_precision: true, answers: {} }).expect(200);
    expect(start.body).toMatchObject({ current_part: 1, total_parts: 18 });
    expect(submissions.update.mock.calls[0][1].answers.tier_4).toEqual({});
    const tier_4 = Object.fromEntries(start.body.questions.map(q => [q.id, 60]));
    submissions.getOne.mockResolvedValue({ ...record, subject_name: 'Uji', answers: { ...answers, tier_4 } });
    const next = await request(app).post(path + '/test/evaluate').send({ request_precision: true, answers: {} }).expect(200);
    expect(next.body.current_part).toBe(2);
    expect(submissions.update.mock.calls[1][1].answers.tier_4).toEqual(tier_4);
  });

  it.each(['/test', '/test/share'])('expands organization on GET %s', async suffix => {
    const response = await request(app).get(path + suffix).expect(200);
    expect(submissions.getOne).toHaveBeenCalledWith('test', { expand: 'org_id' });
    expect(response.body).toMatchObject(metadata);
    expect(response.body).not.toHaveProperty('expand');
    if (suffix.endsWith('/share')) expect(response.body).not.toHaveProperty('answers');
  });

  it('expands all participants together and hides internal organization IDs', async () => {
    const response = await request(app).get('/api/v0.3/events/event1/submissions').expect(200);
    expect(submissions.getFullList).toHaveBeenCalledTimes(1);
    expect(submissions.getFullList).toHaveBeenCalledWith(expect.objectContaining({ expand: 'org_id' }));
    expect(response.body.submissions).toMatchObject([metadata, empty]);
    expect(response.body.submissions[0]).not.toHaveProperty('expand');
    expect(organizations.getList).not.toHaveBeenCalled();
  });
});
