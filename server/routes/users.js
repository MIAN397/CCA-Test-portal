import express from 'express';
import bcrypt from 'bcryptjs';
import User, { normalizeGmail } from '../models/User.js';
import { getOrFetchCached, invalidateCache } from '../utils/cache.js';
import { verifyJwtOptional } from '../middleware/security.js';

const router = express.Router();

/**
 * GET /api/users
 * Optional filter: ?role=teacher | student | admin | developer
 */
router.get('/', async (req, res) => {
  try {
    const { role, page, limit } = req.query;
    const cacheKey = `users:${req.originalUrl}`;
    const payload = await getOrFetchCached(cacheKey, 15000, async () => {
      const filter = {};
      if (role) filter.role = role;

      let query = User.find(filter).select('-password').sort({ createdAt: -1 });
      if (limit) {
        const lim = Math.max(1, Math.min(500, parseInt(limit, 10) || 50));
        const pg = Math.max(1, parseInt(page, 10) || 1);
        query = query.skip((pg - 1) * lim).limit(lim);
      }
      const users = await query.lean();
      return { success: true, count: users.length, users };
    });
    res.json(payload);
  } catch (err) {
    console.error('Fetch users error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch users.' });
  }
});

/**
 * GET /api/users/teachers
 * Retrieve all registered faculty teachers
 */
router.get('/teachers', async (req, res) => {
  try {
    const payload = await getOrFetchCached('users:teachers', 15000, async () => {
      const teachers = await User.find({ role: 'teacher' }).select('-password').sort({ createdAt: -1 }).lean();
      return { success: true, count: teachers.length, teachers };
    });
    res.json(payload);
  } catch (err) {
    console.error('Fetch teachers error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch teachers.' });
  }
});

/**
 * GET /api/users/students
 * Retrieve all registered cadet students
 */
router.get('/students', async (req, res) => {
  try {
    const { teacherId } = req.query;
    const cacheKey = `users:students:${teacherId || 'all'}`;
    const payload = await getOrFetchCached(cacheKey, 15000, async () => {
      const filter = { role: 'student' };
      if (teacherId) {
        filter.$or = [
          { enrolledByTeacherId: teacherId },
          { 'enrolledClasses.enrolledByTeacherId': teacherId }
        ];
      }
      const students = await User.find(filter).select('-password').sort({ createdAt: -1 }).lean();
      return { success: true, count: students.length, students };
    });
    res.json(payload);
  } catch (err) {
    console.error('Fetch students error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch students.' });
  }
});

/**
 * POST /api/users
 * Create user (e.g. recruit teacher or enroll student)
 */
router.post('/', verifyJwtOptional, async (req, res) => {
  try {
    const data = { ...req.body };
    const userId = data.id || `usr-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
    const cleanEmail = normalizeGmail(data.email);
    const rawPassword = data.password || 'password123';
    const hashedPassword =
      rawPassword.startsWith('$2a$') || rawPassword.startsWith('$2b$')
        ? rawPassword
        : await bcrypt.hash(rawPassword, 10);

    const user = new User({
      ...data,
      id: userId,
      email: cleanEmail || undefined,
      loginId: (data.loginId || cleanEmail?.split('@')[0] || '').toLowerCase().trim(),
      password: hashedPassword
    });

    await user.save();
    invalidateCache('users:');
    const userObj = user.toObject();
    delete userObj.password;

    res.status(201).json({ success: true, user: userObj });
  } catch (err) {
    console.error('Create user error:', err);
    res.status(500).json({ success: false, message: err.message || 'Failed to create user.' });
  }
});

/**
 * PUT /api/users/:id
 * Update teacher/student/admin details, assignments, or quota
 */
router.put('/:id', verifyJwtOptional, async (req, res) => {
  try {
    const data = { ...req.body };
    if (data.password && !String(data.password).startsWith('$2a$') && !String(data.password).startsWith('$2b$')) {
      data.password = await bcrypt.hash(String(data.password), 10);
    }
    const user = await User.findOneAndUpdate(
      { $or: [{ id: req.params.id }, { loginId: req.params.id.toLowerCase() }] },
      { ...data },
      { new: true, upsert: false }
    ).select('-password');

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    invalidateCache('users:');
    res.json({ success: true, user });
  } catch (err) {
    console.error('Update user error:', err);
    res.status(500).json({ success: false, message: 'Failed to update user.' });
  }
});

/**
 * DELETE /api/users/:id
 * Delete user
 */
router.delete('/:id', verifyJwtOptional, async (req, res) => {
  try {
    const user = await User.findOneAndDelete({
      $or: [{ id: req.params.id }, { loginId: req.params.id.toLowerCase() }]
    });

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found to delete.' });
    }

    invalidateCache('users:');
    res.json({ success: true, message: 'User deleted successfully.' });
  } catch (err) {
    console.error('Delete user error:', err);
    res.status(500).json({ success: false, message: 'Failed to delete user.' });
  }
});

export default router;
