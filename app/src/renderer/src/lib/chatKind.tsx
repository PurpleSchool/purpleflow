// Тип сессии по сводке чата: обычный чат, дизайн (.pen) или доска (.canvas).
// Открывать и подписывать сессию нужно по типу — иначе дизайн откроется как чат.
import type { ChatSummary } from '@purpleflow/core';
import { LayoutDashboard, MessageSquare, PenTool } from 'lucide-react';

type Kinded = Pick<ChatSummary, 'id' | 'design' | 'canvas'>;

export function chatRoute(c: Kinded): { name: 'chat' | 'design' | 'canvas'; chatId: string } {
  return { name: c.design ? 'design' : c.canvas ? 'canvas' : 'chat', chatId: c.id };
}

export function chatKindName(c: Kinded): string {
  return c.design ? 'Дизайн' : c.canvas ? 'Доска' : 'Чат';
}

export function ChatKindIcon({ c, size = 14, className }: { c: Kinded; size?: number; className?: string }) {
  const Icon = c.design ? PenTool : c.canvas ? LayoutDashboard : MessageSquare;
  return <Icon size={size} className={className} />;
}
