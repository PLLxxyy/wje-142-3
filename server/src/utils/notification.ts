import db from '../db';

export interface NotificationData {
  user_id: number;
  title: string;
  content: string;
  type?: 'info' | 'warning' | 'success';
  related_type?: string;
  related_id?: number;
}

export function createNotification(data: NotificationData): number {
  const stmt = db.prepare(
    `INSERT INTO notifications (user_id, title, content, type, related_type, related_id)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  const result = stmt.run(
    data.user_id,
    data.title,
    data.content,
    data.type || 'info',
    data.related_type || null,
    data.related_id || null
  );
  return result.lastInsertRowid as number;
}

export function createNotifications(userIds: number[], data: Omit<NotificationData, 'user_id'>): number[] {
  const ids: number[] = [];
  for (const userId of userIds) {
    const id = createNotification({ ...data, user_id: userId });
    ids.push(id);
  }
  return ids;
}
