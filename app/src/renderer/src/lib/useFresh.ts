// Что появилось с прошлого раза: id, которых раньше не было. При первом показе ничего не «новое» — иначе при открытии
// доски (или когда нода снова попадает в кадр) всё разом проигрывало бы анимацию появления.
import { useRef } from 'react';

export function useFresh(ids: readonly string[]): ReadonlySet<string> {
  const seen = useRef<Set<string> | null>(null);
  const fresh = useRef<Set<string>>(new Set());
  if (seen.current === null) {
    seen.current = new Set(ids);
    return fresh.current;
  }
  const now = new Set<string>();
  for (const id of ids)
    if (!seen.current.has(id)) {
      now.add(id);
      seen.current.add(id);
    }
  if (now.size) fresh.current = now;
  return fresh.current;
}
