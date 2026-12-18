const express = require('express');
const { createHash, randomBytes } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const winstonLogger = require('../utils/logger');
const {
  createSubmission,
  getSubmissionById,
  updateSubmissionProgress,
  listSubmissionsByEvent
} = require('../services/pocketbase');
const { evaluateV3 } = require('../services/calculation_v3');

const hashToken = token => createHash('sha256').update(token).digest('hex');

function ownsReport(req, record) {
  const token = req.cookies?.tb40_owner;
  return typeof token === 'string' && hashToken(token) === record.report_owner_hash;
}

function reportName(record, owner = false) {
  const name = typeof record.subject_name === 'string' && record.subject_name.trim();
  if (record.is_anonymous || !name) return undefined;
  return owner ? name : name.split(/\s+/)[0];
}

function organizationFields(expand) {
  const org = expand?.org_id;
  return { org_id: org?.code ?? null, org_name: org?.name ?? null };
}

// Older completed records only stored default_scores, without named pillars.
function reportResult(record, evaluation) {
  if (evaluation.result?.pillars_40 && !record.results?.pillars_40) return evaluation.result;
  // Earlier results omitted the two inner levels of the structure diagram.
  if (record.results && evaluation.result) {
    return { ...evaluation.result, ...record.results };
  }
  return record.results || evaluation.result;
}

// Dedicated rate limiter for fast-track anonymous submissions
const fastTrackLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === 'production' ? 30 : 500, // allow higher limit for testing
  message: { error: 'Too many anonymous submissions created from this IP. Please try again later.' },
  handler: (req, res, next, options) => {
    winstonLogger.warn(`Fast-track rate limit exceeded for IP: ${req.ip}`);
    res.status(options.statusCode).json(options.message);
  }
});

// Middleware for fast-track route check
function checkFastTrackLimiter(req, res, next) {
  if (req.body && req.body.is_anonymous) {
    return fastTrackLimiter(req, res, next);
  }
  next();
}

// Helper function to determine whether to use adult ('tb40') or child ('tb40anak') version
function determineAssessmentType({ type, birth_date, age, override_type }) {
  if (override_type && (type === 'tb40' || type === 'tb40anak')) {
    return { type, determined_by: 'explicit_selection' };
  }

  let computedAge = age;
  if (birth_date && (computedAge === undefined || computedAge === null)) {
    const dob = new Date(birth_date);
    if (!isNaN(dob.getTime())) {
      const today = new Date();
      computedAge = today.getFullYear() - dob.getFullYear();
      const m = today.getMonth() - dob.getMonth();
      if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) {
        computedAge--;
      }
    }
  }

  if (typeof computedAge === 'number' && !isNaN(computedAge)) {
    const detectedType = computedAge < 15 ? 'tb40anak' : 'tb40';
    return { type: detectedType, determined_by: 'age_detection', detected_age: computedAge };
  }

  if (type === 'tb40' || type === 'tb40anak') {
    return { type, determined_by: 'explicit_selection' };
  }

  return { type: 'tb40', determined_by: 'default' };
}

/* POST /api/v0.3/submissions - Initialize new submission */
router.post('/submissions', checkFastTrackLimiter, async (req, res) => {
  try {
    const { type, birth_date, age, is_anonymous, is_observer, subject_name, org_id, event_id, author_id } = req.body;
    
    const typeInfo = determineAssessmentType({ type, birth_date, age });
    
    const token = randomBytes(32).toString('hex');
    const record = await createSubmission({
      report_owner_hash: hashToken(token),
      type: typeInfo.type,
      status: 'incomplete',
      current_tier: 'tier_1',
      sequence_number: 1,
      answers: {},
      is_anonymous: Boolean(is_anonymous),
      is_observer: Boolean(is_observer),
      subject_name,
      birth_date,
      age: typeInfo.detected_age !== undefined ? typeInfo.detected_age : age,
      org_id,
      event_id,
      author_id
    });

    res.cookie('tb40_owner', token, {
      path: `${req.baseUrl}/submissions/${record.id}`,
      httpOnly: true, sameSite: 'lax', secure: req.secure,
      maxAge: 365 * 24 * 60 * 60 * 1000
    });
    res.status(201).json({
      id: record.id,
      ...organizationFields(record.expand),
      type: record.type,
      determined_by: typeInfo.determined_by,
      detected_age: typeInfo.detected_age,
      status: record.status,
      current_tier: record.current_tier,
      saved: true,
      timestamp: record.created || new Date().toISOString()
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/* GET /api/v0.3/submissions/:id - Fetch submission progress & halfway report */
router.get('/submissions/:id', async (req, res) => {
  try {
    const record = await getSubmissionById(req.params.id);
    
    const owner = ownsReport(req, record);
    res.set('Cache-Control', 'private, no-store');
    // Generate evaluation & halfway report from saved answers
    const evalReq = {
      params: { version: 'v0.3', type: record.type },
      body: {
        answers: record.answers || {},
        is_anonymous: record.is_anonymous,
        is_observer: record.is_observer,
        subject_name: reportName(record, owner)
      }
    };
    const evalResponse = evaluateV3(evalReq);

    res.json({
      id: record.id,
      ...organizationFields(record.expand),
      type: record.type,
      status: record.status,
      current_tier: record.current_tier,
      next_tier: evalResponse.next_tier,
      created: record.created,
      is_anonymous: record.is_anonymous,
      is_observer: record.is_observer,
      subject_name: reportName(record, owner),
      age: owner && !record.is_anonymous && record.age > 0 ? record.age : undefined,
      birth_date: owner && !record.is_anonymous ? record.birth_date || undefined : undefined,
      sequence_number: record.sequence_number || 1,
      answers: record.answers || {},
      completed_pillars_count: evalResponse.completed_pillars_count,
      total_pillars_count: evalResponse.total_pillars_count,
      current_part: evalResponse.current_part,
      total_parts: evalResponse.total_parts,
      part_title: evalResponse.part_title,
      questions: evalResponse.questions,
      range_labels: evalResponse.range_labels,
      saved: true,
      timestamp: record.updated || record.created,
      halfway_report: evalResponse.halfway_report,
      result: reportResult(record, evalResponse)
    });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

// Serialize the read/check/write cycle per submission within this API process.
// Different sessions still run concurrently.
const pendingEvaluations = new Map();
router.post('/submissions/:id/evaluate', async (req, res) => {
  const id = req.params.id;
  const previous = pendingEvaluations.get(id) || Promise.resolve();
  const task = previous.then(() => evaluateSubmission(req, res));
  pendingEvaluations.set(id, task);
  try {
    await task;
  } finally {
    if (pendingEvaluations.get(id) === task) pendingEvaluations.delete(id);
  }
});

async function evaluateSubmission(req, res) {
  try {
    const record = await getSubmissionById(req.params.id);
    const currentSeq = record.sequence_number || 0;
    const incomingSeq = req.body.sequence_number ?? currentSeq + 1;
    if (!Number.isSafeInteger(incomingSeq) || incomingSeq < 1) {
      return res.status(400).json({ error: 'Nomor urut penyimpanan tidak valid.' });
    }

    const changes = req.body.answers || {};
    const updatedAnswers = { ...record.answers, ...changes };
    if (changes.tier_4) {
      updatedAnswers.tier_4 = { ...record.answers?.tier_4, ...changes.tier_4 };
    }

    // Retries can arrive after the first response was lost. A duplicate
    // acknowledges the persisted sequence without writing or advancing twice.
    const duplicate = !!changes.tier_4 && req.body.org_id === undefined &&
      isDeepStrictEqual(updatedAnswers, record.answers);
    if (!duplicate && (incomingSeq < currentSeq || (changes.tier_4 && incomingSeq === currentSeq))) {
      return res.status(409).json({
        error: 'Out of order interaction update ignored',
        saved: false,
        current_sequence: currentSeq
      });
    }

    const evalReq = {
      params: { version: 'v0.3', type: record.type },
      body: {
        answers: updatedAnswers,
        is_anonymous: record.is_anonymous,
        is_observer: record.is_observer,
        subject_name: reportName(record, ownsReport(req, record)),
        request_precision: req.body.request_precision
      }
    };
    const evalResponse = evaluateV3(evalReq);

    // An empty tier_4 marks opt-in before the first slider is answered.
    if (req.body.request_precision && evalResponse.next_tier === 'tier_4') {
      updatedAnswers.tier_4 ??= {};
    }

    // Update PocketBase record
    const updatedRecord = duplicate ? record : await updateSubmissionProgress(req.params.id, {
      org_id: req.body.org_id ?? undefined,
      answers: updatedAnswers,
      status: evalResponse.status,
      current_tier: evalResponse.next_tier ?? record.current_tier,
      sequence_number: incomingSeq,
      results: evalResponse.result
    });

    res.json({
      id: updatedRecord.id,
      timestamp: updatedRecord.updated || new Date().toISOString(),
      saved: true,
      status: evalResponse.status,
      next_tier: evalResponse.next_tier,
      sequence_number: duplicate ? currentSeq : incomingSeq,
      current_part: evalResponse.current_part,
      total_parts: evalResponse.total_parts,
      part_title: evalResponse.part_title,
      completed_subgroups_count: evalResponse.completed_subgroups_count,
      total_subgroups_count: evalResponse.total_subgroups_count,
      completed_pillars_count: evalResponse.completed_pillars_count,
      total_pillars_count: evalResponse.total_pillars_count,
      questions: evalResponse.questions,
      range_labels: evalResponse.range_labels,
      halfway_report: evalResponse.halfway_report,
      result: evalResponse.result
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}

/* PATCH /api/v0.3/submissions/:id/profile - Update submission profile data (name, age, type, observer mode) */
router.patch('/submissions/:id/profile', async (req, res) => {
  try {
    const record = await getSubmissionById(req.params.id);
    const { subject_name, birth_date, age, type, is_observer, org_id, event_id } = req.body;

    const typeInfo = determineAssessmentType({
      type: type || record.type,
      birth_date: birth_date !== undefined ? birth_date : record.birth_date,
      age: age !== undefined ? age : record.age,
      override_type: Boolean(type)
    });

    const updates = {
      is_anonymous: record.is_anonymous && !subject_name?.trim(),
      type: typeInfo.type,
      subject_name: subject_name !== undefined ? subject_name : record.subject_name,
      birth_date: birth_date !== undefined ? birth_date : record.birth_date,
      age: typeInfo.detected_age !== undefined ? typeInfo.detected_age : (age !== undefined ? age : record.age),
      is_observer: is_observer !== undefined ? Boolean(is_observer) : record.is_observer,
      org_id,
      event_id: event_id !== undefined ? event_id : record.event_id
    };

    // Re-evaluate to update next_tier
    const evalReq = {
      params: { version: 'v0.3', type: updates.type },
      body: {
        answers: record.answers || {},
        is_anonymous: updates.is_anonymous,
        is_observer: updates.is_observer,
        subject_name: reportName(updates, subject_name !== undefined || ownsReport(req, record))
      }
    };
    const evalResponse = evaluateV3(evalReq);
    updates.current_tier = evalResponse.next_tier ?? record.current_tier;

    const updatedRecord = await updateSubmissionProgress(req.params.id, updates);

    res.json({
      id: updatedRecord.id,
      ...organizationFields(updatedRecord.expand),
      type: updatedRecord.type,
      determined_by: typeInfo.determined_by,
      detected_age: typeInfo.detected_age,
      subject_name: reportName(updatedRecord, subject_name !== undefined || ownsReport(req, record)),
      is_observer: updatedRecord.is_observer,
      status: evalResponse.status,
      next_tier: evalResponse.next_tier,
      current_part: evalResponse.current_part,
      total_parts: evalResponse.total_parts,
      part_title: evalResponse.part_title,
      completed_subgroups_count: evalResponse.completed_subgroups_count,
      total_subgroups_count: evalResponse.total_subgroups_count,
      questions: evalResponse.questions,
      range_labels: evalResponse.range_labels,
      halfway_report: evalResponse.halfway_report,
      result: evalResponse.result,
      saved: true,
      timestamp: updatedRecord.updated || new Date().toISOString()
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/* PATCH /api/v0.3/submissions/:id/contact - Post-report contact enrichment */
router.patch('/submissions/:id/contact', async (req, res) => {
  try {
    const { email, phone } = req.body;
    const updatedRecord = await updateSubmissionProgress(req.params.id, {
      org_id: req.body.org_id ?? undefined,
      email,
      phone
    });

    res.json({
      id: updatedRecord.id,
      timestamp: updatedRecord.updated || new Date().toISOString(),
      updated: true,
      contact: {
        email: updatedRecord.email,
        phone: updatedRecord.phone
      }
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/* GET /api/v0.3/submissions/:id/share - Public view-only result payload */
router.get('/submissions/:id/share', async (req, res) => {
  try {
    const record = await getSubmissionById(req.params.id);

    // Re-run evaluateV3 for halfway_report on incomplete shares
    const evalReq = {
      params: { version: 'v0.3', type: record.type },
      body: {
        answers: record.answers || {},
        is_anonymous: record.is_anonymous,
        is_observer: record.is_observer,
        subject_name: reportName(record)
      }
    };
    const evalResponse = evaluateV3(evalReq);

    res.json({
      id: record.id,
      ...organizationFields(record.expand),
      type: record.type,
      status: record.status,
      current_tier: record.current_tier,
      next_tier: evalResponse.next_tier,
      is_anonymous: record.is_anonymous,
      is_observer: record.is_observer,
      subject_name: reportName(record),
      result: reportResult(record, evalResponse),
      results: reportResult(record, evalResponse),
      halfway_report: evalResponse.halfway_report,
      created: record.created
    });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

/* GET /api/v0.3/events/:eventId/submissions - Event admin batch export */
router.get('/events/:eventId/submissions', async (req, res) => {
  try {
    const records = await listSubmissionsByEvent(req.params.eventId);
    res.json({
      event_id: req.params.eventId,
      total_submissions: records.length,
      submissions: records.map(({ expand, report_owner_hash, ...record }) => ({
        ...record,
        ...organizationFields(expand)
      }))
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
