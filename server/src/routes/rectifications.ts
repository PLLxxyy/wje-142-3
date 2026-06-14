import { Router, Response } from 'express';
import db from '../db';
import { AuthRequest, roleGuard } from '../middleware/auth';
import { createNotification } from '../utils/notification';

const router = Router();

// Get rectification orders
router.get('/', (req: AuthRequest, res: Response) => {
  const user = req.user!;
  let orders;

  if (user.role === 'inspector') {
    // Inspector sees orders they created (from their tasks)
    orders = db.prepare(
      `SELECT ro.*,
              ii.item_name, ii.category,
              t.title as task_title, t.area,
              rp.display_name as responsible_person_name,
              rv.display_name as reviewer_name
       FROM rectification_orders ro
       JOIN inspection_items ii ON ro.inspection_item_id = ii.id
       JOIN tasks t ON ro.task_id = t.id
       JOIN users rp ON ro.responsible_person = rp.id
       LEFT JOIN users rv ON ro.reviewed_by = rv.id
       WHERE t.assigned_to = ?
       ORDER BY ro.created_at DESC`
    ).all(user.id);
  } else if (user.role === 'responsible') {
    // Responsible person sees orders assigned to them
    orders = db.prepare(
      `SELECT ro.*,
              ii.item_name, ii.category,
              t.title as task_title, t.area,
              rp.display_name as responsible_person_name,
              rv.display_name as reviewer_name
       FROM rectification_orders ro
       JOIN inspection_items ii ON ro.inspection_item_id = ii.id
       JOIN tasks t ON ro.task_id = t.id
       JOIN users rp ON ro.responsible_person = rp.id
       LEFT JOIN users rv ON ro.reviewed_by = rv.id
       WHERE ro.responsible_person = ?
       ORDER BY ro.created_at DESC`
    ).all(user.id);
  } else {
    // Admin sees all
    orders = db.prepare(
      `SELECT ro.*,
              ii.item_name, ii.category,
              t.title as task_title, t.area,
              rp.display_name as responsible_person_name,
              rv.display_name as reviewer_name
       FROM rectification_orders ro
       JOIN inspection_items ii ON ro.inspection_item_id = ii.id
       JOIN tasks t ON ro.task_id = t.id
       JOIN users rp ON ro.responsible_person = rp.id
       LEFT JOIN users rv ON ro.reviewed_by = rv.id
       ORDER BY ro.created_at DESC`
    ).all();
  }

  res.json(orders);
});

// Get single rectification order
router.get('/:id', (req: AuthRequest, res: Response) => {
  const orderId = Number(req.params.id);
  const order = db.prepare(
    `SELECT ro.*,
            ii.item_name, ii.category, ii.description as item_description, ii.photo_url as item_photo_url,
            t.title as task_title, t.area,
            rp.display_name as responsible_person_name,
            rv.display_name as reviewer_name
     FROM rectification_orders ro
     JOIN inspection_items ii ON ro.inspection_item_id = ii.id
     JOIN tasks t ON ro.task_id = t.id
     JOIN users rp ON ro.responsible_person = rp.id
     LEFT JOIN users rv ON ro.reviewed_by = rv.id
     WHERE ro.id = ?`
  ).get(orderId);

  if (!order) {
    res.status(404).json({ error: '整改单不存在' });
    return;
  }

  res.json(order);
});

// Create rectification order (inspector creates after finding issues)
router.post('/', roleGuard('inspector'), (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const { task_id, inspection_item_id, description, responsible_person, deadline } = req.body;

  if (!task_id || !inspection_item_id || !description || !responsible_person || !deadline) {
    res.status(400).json({ error: '请填写完整信息' });
    return;
  }

  const item = db.prepare('SELECT photo_url, item_name FROM inspection_items WHERE id = ?').get(inspection_item_id) as { photo_url: string | null; item_name: string } | undefined;
  const task = db.prepare('SELECT title, area FROM tasks WHERE id = ?').get(task_id) as { title: string; area: string } | undefined;
  const responsibleUser = db.prepare('SELECT display_name FROM users WHERE id = ?').get(responsible_person) as { display_name: string } | undefined;

  const result = db.prepare(
    `INSERT INTO rectification_orders (task_id, inspection_item_id, description, photo_url, responsible_person, deadline)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(task_id, inspection_item_id, description, item?.photo_url || null, responsible_person, deadline);

  const orderId = result.lastInsertRowid as number;

  createNotification({
    user_id: responsible_person,
    title: '新的整改任务',
    content: `您有新的整改任务需要处理：${item?.item_name || '隐患整改'}（${task?.area || ''}），请在 ${deadline} 前完成。`,
    type: 'warning',
    related_type: 'rectification',
    related_id: orderId,
  });

  res.json({ id: orderId, success: true });
});

// Process rectification (responsible person submits fix)
router.put('/:id/process', roleGuard('responsible'), (req: AuthRequest, res: Response) => {
  const orderId = Number(req.params.id);
  const { result_description, result_photo_url } = req.body;

  if (!result_description) {
    res.status(400).json({ error: '请填写整改说明' });
    return;
  }

  const order = db.prepare(
    `SELECT ro.*, t.assigned_to, t.title, ii.item_name
     FROM rectification_orders ro
     JOIN tasks t ON ro.task_id = t.id
     JOIN inspection_items ii ON ro.inspection_item_id = ii.id
     WHERE ro.id = ?`
  ).get(orderId) as { assigned_to: number; title: string; item_name: string } | undefined;

  db.prepare(
    `UPDATE rectification_orders
     SET status = 'review', result_description = ?, result_photo_url = ?, processed_at = datetime('now', 'localtime')
     WHERE id = ? AND status IN ('pending', 'processing')`
  ).run(result_description, result_photo_url || null, orderId);

  if (order) {
    createNotification({
      user_id: order.assigned_to,
      title: '整改待复查',
      content: `整改任务「${order.item_name}」已完成处理，等待您的复查。`,
      type: 'info',
      related_type: 'rectification',
      related_id: orderId,
    });
  }

  res.json({ success: true });
});

// Start processing (responsible person acknowledges)
router.put('/:id/acknowledge', roleGuard('responsible'), (req: AuthRequest, res: Response) => {
  const orderId = Number(req.params.id);
  const user = req.user!;

  const order = db.prepare(
    `SELECT ro.*, t.assigned_to, t.title, ii.item_name
     FROM rectification_orders ro
     JOIN tasks t ON ro.task_id = t.id
     JOIN inspection_items ii ON ro.inspection_item_id = ii.id
     WHERE ro.id = ?`
  ).get(orderId) as { assigned_to: number; title: string; item_name: string } | undefined;

  db.prepare(
    "UPDATE rectification_orders SET status = 'processing' WHERE id = ? AND status = 'pending'"
  ).run(orderId);

  if (order) {
    createNotification({
      user_id: order.assigned_to,
      title: '整改已受理',
      content: `整改任务「${order.item_name}」已被受理，正在处理中。`,
      type: 'info',
      related_type: 'rectification',
      related_id: orderId,
    });
  }

  res.json({ success: true });
});

// Review rectification (inspector confirms or rejects)
router.put('/:id/review', roleGuard('inspector'), (req: AuthRequest, res: Response) => {
  const orderId = Number(req.params.id);
  const { approved, comment } = req.body;
  const user = req.user!;

  const order = db.prepare(
    `SELECT ro.*, ii.item_name
     FROM rectification_orders ro
     JOIN inspection_items ii ON ro.inspection_item_id = ii.id
     WHERE ro.id = ?`
  ).get(orderId) as { responsible_person: number; item_name: string } | undefined;

  if (approved) {
    db.prepare(
      `UPDATE rectification_orders
       SET status = 'completed', reviewed_at = datetime('now', 'localtime'), reviewed_by = ?
       WHERE id = ? AND status = 'review'`
    ).run(user.id, orderId);

    if (order) {
      createNotification({
        user_id: order.responsible_person,
        title: '整改已通过',
        content: `整改任务「${order.item_name}」复查通过，整改完成。`,
        type: 'success',
        related_type: 'rectification',
        related_id: orderId,
      });
    }
  } else {
    db.prepare(
      `UPDATE rectification_orders
       SET status = 'rejected', result_description = result_description || ' [退回原因: ' || ? || ']',
           reviewed_at = datetime('now', 'localtime'), reviewed_by = ?
       WHERE id = ? AND status = 'review'`
    ).run(comment || '整改不达标', user.id, orderId);

    if (order) {
      createNotification({
        user_id: order.responsible_person,
        title: '整改被退回',
        content: `整改任务「${order.item_name}」复查未通过，请重新整改。退回原因：${comment || '整改不达标'}`,
        type: 'warning',
        related_type: 'rectification',
        related_id: orderId,
      });
    }
  }

  res.json({ success: true });
});

export default router;
