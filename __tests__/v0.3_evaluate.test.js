const request = require('supertest');
const app = require('../app');
const { evaluateV3, processSchemaForUser, calculateInterimResults, EGO_ORDER_WEIGHTS } = require('../services/calculation_v3');

describe('v0.3 Evaluation Engine & Personalization Tests', () => {
  it('should interpolate {{name}} with subject_name when in observer mode', () => {
    const rawSchema = {
      tiers: {
        tier_1: {
          questions: [
            { id: 'q1', text: 'Text self', text_observer: 'Bagi 100% energi {{name}} antara Introvert' }
          ]
        }
      }
    };
    const processed = processSchemaForUser(rawSchema, true, 'Ahmad', 'tb40');
    expect(processed.tiers.tier_1.questions[0].text).toBe('Bagi 100% energi Ahmad antara Introvert');
  });

  it('should fallback {{name}} to Kamu for kids when name is empty in observer mode', () => {
    const rawSchema = {
      tiers: {
        tier_1: {
          questions: [
            { id: 'q1', text: 'Text self', text_observer: 'Bagi 100% energi {{name}} antara Introvert' }
          ]
        }
      }
    };
    const processed = processSchemaForUser(rawSchema, true, '', 'tb40anak');
    expect(processed.tiers.tier_1.questions[0].text).toBe('Bagi 100% energi Kamu antara Introvert');
  });

  it('should return tier_1 questions when answers is empty', () => {
    const req = {
      params: { version: 'v0.3', type: 'tb40' },
      body: { answers: {} }
    };
    const result = evaluateV3(req);
    expect(result.status).toBe('incomplete');
    expect(result.next_tier).toBe('tier_1');
    expect(result.halfway_report.completion_percentage).toBe(0);
    expect(result.questions).toBeDefined();
    expect(result.saved).toBe(true);
    expect(result.timestamp).toBeDefined();
  });

  it('should return tier_2 questions after tier_1 is answered', () => {
    const req = {
      params: { version: 'v0.3', type: 'tb40' },
      body: {
        answers: {
          tier_1: { introvert: 70, extrovert: 30 }
        }
      }
    };
    const result = evaluateV3(req);
    expect(result.status).toBe('incomplete');
    expect(result.next_tier).toBe('tier_2');
    expect(result.halfway_report.completion_percentage).toBe(25);
  });

  it('should return profile_required after tier_2 if user is anonymous or missing subject_name', () => {
    const req = {
      params: { version: 'v0.3', type: 'tb40' },
      body: {
        is_anonymous: true,
        answers: {
          tier_1: { introvert: 70, extrovert: 30 },
          tier_2: ['karsa', 'cipta', 'rasa']
        }
      }
    };
    const result = evaluateV3(req);
    expect(result.status).toBe('incomplete');
    expect(result.next_tier).toBe('profile_required');
    expect(result.missing_profile).toContain('subject_name');
  });

  it('should return tier_3 Likert questions after tier_2 is answered and profile is provided', () => {
    const req = {
      params: { version: 'v0.3', type: 'tb40' },
      body: {
        subject_name: 'Budi',
        is_anonymous: false,
        answers: {
          tier_1: { introvert: 70, extrovert: 30 },
          tier_2: ['karsa', 'cipta', 'rasa']
        }
      }
    };
    const result = evaluateV3(req);
    expect(result.status).toBe('incomplete');
    expect(result.next_tier).toBe('tier_3');
    expect(result.halfway_report.completion_percentage).toBe(50);
    expect(result.halfway_report.preliminary_results).toBeDefined();
    expect(result.halfway_report.preliminary_results.ranked_categories).toHaveLength(6);
  });

  it('should return Part 2 questions (batch 2 of 6) after Part 1 (3 sub-groups) is answered in tier_3', () => {
    const req = {
      params: { version: 'v0.3', type: 'tb40' },
      body: {
        subject_name: 'Budi',
        answers: {
          tier_1: { introvert: 70, extrovert: 30 },
          tier_2: ['karsa', 'cipta', 'rasa'],
          tier_3: { sub_1: 5, sub_2: 4, sub_3: 3 }
        }
      }
    };
    const result = evaluateV3(req);
    expect(result.status).toBe('incomplete');
    expect(result.next_tier).toBe('tier_3');
    expect(result.current_part).toBe(2);
    expect(result.total_parts).toBe(6);
    expect(result.questions).toHaveLength(3);
    expect(result.questions[0].id).toBe('sub_4');
    expect(result.halfway_report.completion_percentage).toBe(55);
    expect(result.halfway_report.preliminary_results.svg).toContain('<svg');
  });

  it('should complete evaluation after all 18 tier_3 sub-groups are answered', () => {
    const tier3All = {};
    for (let i = 1; i <= 18; i++) tier3All[`sub_${i}`] = 4;

    const req = {
      params: { version: 'v0.3', type: 'tb40' },
      body: {
        subject_name: 'Budi',
        is_anonymous: false,
        answers: {
          tier_1: { introvert: 70, extrovert: 30 },
          tier_2: ['karsa', 'cipta', 'rasa'],
          tier_3: tier3All
        }
      }
    };
    const result = evaluateV3(req);
    expect(result.status).toBe('complete');
    expect(result.halfway_report.completion_percentage).toBe(80);
    expect(result.result.ranked_categories).toBeDefined();
    expect(result.result.top_categories).toHaveLength(3);
    expect(result.result.highest_bahasa_hati).toBeDefined();
    expect(result.result.bahasa_hati).toHaveLength(6);
    expect(result.result.highest_gaya_belajar).toBeDefined();
    expect(result.result.gaya_belajar).toHaveLength(6);
    expect(result.result.top_subgroups_18).toHaveLength(5);
    expect(result.result.weak_subgroups_18).toHaveLength(5);
    expect(result.result.ranked_subgroups_18).toHaveLength(18);
    expect(result.result.default_scores).toHaveLength(40);
  });

  it('should return Part 1 of 18 for Tier 4 precision mode when request_precision is true', () => {
    const tier3All = {};
    for (let i = 1; i <= 18; i++) tier3All[`sub_${i}`] = 75;

    const req = {
      params: { version: 'v0.3', type: 'tb40' },
      body: {
        subject_name: 'Budi',
        is_anonymous: false,
        request_precision: true,
        answers: {
          tier_1: { introvert: 70, extrovert: 30 },
          tier_2: ['karsa', 'cipta', 'rasa'],
          tier_3: tier3All
        }
      }
    };
    const result = evaluateV3(req);
    expect(result.status).toBe('incomplete');
    expect(result.next_tier).toBe('tier_4');
    expect(result.current_part).toBe(1);
    expect(result.total_parts).toBe(18);
    expect(result.halfway_report.completion_percentage).toBe(80);
  });

  it('uses chart ego order weights 0.50 / 0.33 / 0.17 summing to 1.00', () => {
    expect(EGO_ORDER_WEIGHTS).toEqual([0.50, 0.33, 0.17]);
    expect(EGO_ORDER_WEIGHTS.reduce((sum, w) => sum + w, 0)).toBeCloseTo(1.00, 10);

    const result = calculateInterimResults(
      { introvert: 15, extrovert: 85 },
      ['karsa', 'cipta', 'rasa'],
      null,
      'tb40'
    );
    expect(result.tier2_scores).toEqual({ karsa: 50, cipta: 33, rasa: 17 });
    const tegas = result.ranked_categories.find(g => g.id === 'mempengaruhi');
    expect(tegas.raw_score * 100).toBeCloseTo(42.5, 5);
  });

  it('keeps zero tier_1 values as zero and preserves defaults when data is missing', () => {
    const withZero = calculateInterimResults(
      { introvert: 0, extrovert: 100 },
      ['karsa', 'cipta', 'rasa'],
      null,
      'tb40'
    );
    expect(withZero.ranked_categories.find(g => g.id === 'bekerja_keras').raw_score).toBe(0);
    expect(withZero.ranked_categories.find(g => g.id === 'bekerja_keras').score).toBe(15);
    expect(withZero.ranked_categories.find(g => g.id === 'mempengaruhi').raw_score).toBeCloseTo(0.5, 5);

    const defaultTier2 = calculateInterimResults({ introvert: 50, extrovert: 50 }, null, null, 'tb40');
    expect(defaultTier2.tier2_scores).toEqual({ karsa: 50, cipta: 50, rasa: 50 });
    defaultTier2.ranked_categories.forEach(g => expect(g.raw_score).toBeCloseTo(0.25, 5));

    const defaultTier1 = calculateInterimResults(null, null, null, 'tb40');
    expect(defaultTier1.introvert_pct).toBe(50);
    expect(defaultTier1.extrovert_pct).toBe(50);
    defaultTier1.ranked_categories.forEach(g => expect(g.raw_score).toBeCloseTo(0.25, 5));
  });

  it('GET /api/v0.3/tb40/schema should return v0.3 schema', async () => {
    const response = await request(app).get('/api/v0.3/tb40/schema');
    expect(response.statusCode).toBe(200);
    expect(response.body.version).toBe('0.3');
    expect(response.body.tiers.tier_1.questions[0].range_labels).toBeDefined();
  });

  it('POST /api/v0.3/tb40/evaluate should execute evaluateV3 endpoint', async () => {
    const response = await request(app)
      .post('/api/v0.3/tb40/evaluate')
      .send({
        subject_name: 'Budi',
        is_anonymous: false,
        answers: {
          tier_1: { introvert: 80, extrovert: 20 },
          tier_2: ['cipta', 'karsa', 'rasa']
        }
      });
    expect(response.statusCode).toBe(200);
    expect(response.body.status).toBe('incomplete');
    expect(response.body.next_tier).toBe('tier_3');
  });
});

describe.each(['tb40', 'tb40anak'])('Precision rounds for %s', type => {
  const params = { version: 'v0.3', type };
  const answers = {
    tier_1: { introvert: 60, extrovert: 40 },
    tier_2: ['karsa', 'cipta', 'rasa'],
    tier_3: Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`sub_${i + 1}`, 70]))
  };
  const evaluate = tier_4 => evaluateV3({ params, body: { subject_name: 'Uji', answers: { ...answers, tier_4 } } });

  it('covers each pillar exactly once and resumes within a partially completed subgroup', () => {
    const saved = {};
    expect(evaluate(undefined).result.pillars_40).toBeUndefined();
    for (let round = 1; round <= 18; round++) {
      const part = evaluate(saved);
      expect(part).toMatchObject({
        status: 'incomplete', next_tier: 'tier_4', current_part: round, total_parts: 18,
        completed_pillars_count: Object.keys(saved).length, total_pillars_count: 40
      });
      expect(part.questions.length).toBeGreaterThan(0);
      for (const [index, q] of part.questions.entries()) {
        expect(saved[q.id]).toBeUndefined();
        saved[q.id] = Number(q.pillar_no);
        if (index === 0 && part.questions.length > 1) {
          const resumed = evaluate(saved);
          expect(resumed.current_part).toBe(round);
          expect(resumed.questions).toEqual(part.questions.slice(1));
        }
      }
    }
    const done = evaluate(saved);
    expect(done).toMatchObject({ status: 'complete', completed_pillars_count: 40, current_part: 18 });
    expect(done.result.pillars_40).toHaveLength(40);
    done.result.pillars_40.forEach((p, index) => {
      expect(p.no).toBe(index + 1);
      expect(p.score).toBe(saved[p.id]);
      expect(p.name).toBeTruthy();
    });
  });

  it('ignores unknown keys and accepts a zero response without counting it twice', () => {
    const part = evaluate({ p_1: 0, 1: 0, unrelated: 80 });
    expect(part.completed_pillars_count).toBe(1);
    expect(() => evaluate({ p_1: 120 })).toThrow('Skor pilar');
  });
});
