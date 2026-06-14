import { Router, Response } from 'express';
import db from '../db';
import { AuthRequest } from '../middleware/auth';

const router = Router();

router.get('/', (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const { page = 1, pageSize = 20, unread_only } = req.query;

  const pageNum = Number(page);
  const pageSizeNum = Number(pageSize);
  const offset = (pageNum - 1) * pageSizeNum;

  let whereClause = 'WHERE user_id = ?';
  const params: (number | string)[] = [user.id];

  if (unread_only === 'true') {
    whereClause += ' AND is_read = 0';
  }

  const notifications = db.prepare(
    `SELECT * FROM notifications ${whereClause}
     ORDER BY created_at DESC, id DESC
     LIMIT ? OFFSET ?`
  ).all(...params, pageSizeNum, offset);

  const total = db.prepare(
    `SELECT COUNT(*) as count FROM notifications ${whereClause}`
  ).get(...params) as { count: number };

  const unreadCount = db.prepare(
    'SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0'
  ).get(user.id) as { count: number };

  res.json({
    list: notifications,
    pagination: {
      page: pageNum,
      pageSize: pageSizeNum,
      total: total.count,
      totalPages: Math.ceil(total.count / pageSizeNum),
    },
    unread_count: unreadCount.count,
  });
});

router.get('/unread-count', (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const result = db.prepare(
    'SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0'
  ).get(user.id) as { count: number };

  res.json({ unread_count: result.count });
});

router.put('/:id/read', (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const id = Number(req.params.id);

  const notification = db.prepare(
    'SELECT * FROM notifications WHERE id = ? AND user_id = ?'
  ).get(id, user.id);

  if (!notification) {
    res.status(404).json({ error: '通知不存在' });
    return;
  }

  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(id);

  const unreadCount = db.prepare(
    'SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0'
  ).get(user.id) as { count: number };

  res.json({ success: true, unread_count: unreadCount.count });
});

router.put('/read-all', (req: AuthRequest, res: Response) => {
  const user = req.user!;

  db.prepare(
    'UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0'
  ).run(user.id);

  res.json({ success: true, unread_count: 0 });
});

export default router;
