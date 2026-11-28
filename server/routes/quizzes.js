import express from 'express';
import Quiz from '../models/Quiz.js';
import { getOrFetchCached, invalidateCache } from '../utils/cache.js';

const router = express.Router();

const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const buildQuizIdFilter = (idParam) => {
  const or = [{ id: idParam }];
  if (/^[0-9a-fA-F]{24}$/.test(idParam)) {
    or.push({ _id: idParam });
  }
  return { $or: or };
};

/**
 * GET /api/quizzes
 * Retrieve quizzes with optional query parameters:
 * ?teacherId=...&subject=...&publishStatus=...&className=...
 */
router.get('/', async (req, res) => {
  try {
    const { teacherId, subject, publishStatus, className, isInQuizBank, summary, page, limit } = req.query;
    const cacheKey = `quizzes:${req.originalUrl}`;

    const payload = await getOrFetchCached(cacheKey, 15000, async () => {
      const filter = {};

      if (teacherId) filter.teacherId = teacherId;
      if (subject) filter.subject = new RegExp(`^${escapeRegex(subject.trim())}$`, 'i');
      if (publishStatus) filter.publishStatus = publishStatus;
      if (isInQuizBank !== undefined) filter.isInQuizBank = isInQuizBank === 'true';

      if (className) {
        const escapedClass = escapeRegex(className.trim());
        filter.$or = [
          { 'allocation.mode': 'all' },
          { 'allocation.targetClasses': { $regex: new RegExp(escapedClass, 'i') } },
          { targetClass: { $regex: new RegExp(escapedClass, 'i') } },
          { className: { $regex: new RegExp(escapedClass, 'i') } }
        ];
      }

      let query = Quiz.find(filter).sort({ updatedAt: -1, createdAt: -1 });
      if (summary === 'true') {
        query = query.select('-questions');
      }
      if (limit) {
        const lim = Math.max(1, Math.min(500, parseInt(limit, 10) || 50));
        const pg = Math.max(1, parseInt(page, 10) || 1);
        query = query.skip((pg - 1) * lim).limit(lim);
      }

      const quizzes = await query.lean();
      return { success: true, count: quizzes.length, quizzes };
    });

    res.json(payload);
  } catch (err) {
    console.error('Fetch quizzes error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch quizzes.' });
  }
});

/**
 * GET /api/quizzes/:id
 * Retrieve a specific quiz
 */
router.get('/:id', async (req, res) => {
  try {
    const quiz = await Quiz.findOne(buildQuizIdFilter(req.params.id));

    if (!quiz) {
      return res.status(404).json({ success: false, message: 'Quiz not found.' });
    }

    invalidateCache('quizzes:');
    res.json({ success: true, quiz });
  } catch (err) {
    console.error('Fetch quiz by id error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch quiz.' });
  }
});

/**
 * POST /api/quizzes
 * Create a new quiz
 */
router.post('/', async (req, res) => {
  try {
    const data = req.body;
    const newId = data.id || `quiz_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    const quiz = new Quiz({
      ...data,
      id: newId,
      createdAt: data.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });

    await quiz.save();
    invalidateCache('quizzes:');
    res.status(201).json({ success: true, quiz });
  } catch (err) {
    console.error('Create quiz error:', err);
    res.status(500).json({ success: false, message: err.message || 'Failed to create quiz.' });
  }
});

/**
 * PUT /api/quizzes/:id
 * Update an existing quiz
 */
router.put('/:id', async (req, res) => {
  try {
    const data = req.body;
    const now = new Date().toISOString();

    const quiz = await Quiz.findOneAndUpdate(
      buildQuizIdFilter(req.params.id),
      { ...data, updatedAt: now },
      { new: true, upsert: true }
    );

    invalidateCache('quizzes:');
    res.json({ success: true, quiz });
  } catch (err) {
    console.error('Update quiz error:', err);
    res.status(500).json({ success: false, message: 'Failed to update quiz.' });
  }
});

/**
 * DELETE /api/quizzes/:id
 * Delete a quiz
 */
router.delete('/:id', async (req, res) => {
  try {
    const result = await Quiz.findOneAndDelete(buildQuizIdFilter(req.params.id));

    if (!result) {
      return res.status(404).json({ success: false, message: 'Quiz not found to delete.' });
    }

    invalidateCache('quizzes:');
    res.json({ success: true, message: 'Quiz deleted successfully.' });
  } catch (err) {
    console.error('Delete quiz error:', err);
    res.status(500).json({ success: false, message: 'Failed to delete quiz.' });
  }
});

/**
 * POST /api/quizzes/:id/clone
 * Clone a quiz duplicate in Quiz Bank
 */
router.post('/:id/clone', async (req, res) => {
  try {
    const sourceQuiz = await Quiz.findOne(buildQuizIdFilter(req.params.id));

    if (!sourceQuiz) {
      return res.status(404).json({ success: false, message: 'Source quiz not found to clone.' });
    }

    const clonedData = sourceQuiz.toObject();
    delete clonedData._id;
    delete clonedData.__v;

    const clonedId = `quiz_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const cloned = new Quiz({
      ...clonedData,
      id: clonedId,
      title: `${clonedData.title} (Copy)`,
      publishStatus: 'draft',
      isInQuizBank: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });

    await cloned.save();
    invalidateCache('quizzes:');
    res.status(201).json({ success: true, quiz: cloned });
  } catch (err) {
    console.error('Clone quiz error:', err);
    res.status(500).json({ success: false, message: 'Failed to clone quiz.' });
  }
});

export default router;
