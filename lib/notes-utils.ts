import type { NoteItem } from "./live-tools";

export const NOTES_STORAGE_KEY = "sol_notes_v1";
export const MAX_NOTES = 50;

/** Safely sanitize untrusted/persisted JSON into valid NoteItem records. */
export function sanitizeNotes(raw: unknown): NoteItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const out: NoteItem[] = [];
  let fallbackId = 1;

  for (const entry of raw.slice(0, MAX_NOTES)) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Partial<NoteItem>;
    const text = typeof obj.text === "string" ? obj.text.trim().slice(0, 200) : "";
    if (!text) continue;

    let id =
      typeof obj.id === "number" && Number.isInteger(obj.id) && obj.id > 0
        ? obj.id
        : fallbackId;
    while (seen.has(id)) {
      id += 1;
    }
    seen.add(id);
    if (id >= fallbackId) fallbackId = id + 1;

    out.push({
      id,
      text,
      done: Boolean(obj.done),
      createdAt:
        typeof obj.createdAt === "string" && obj.createdAt.trim()
          ? obj.createdAt
          : new Date().toISOString(),
    });
  }

  return out;
}

/** Add a new todo item with a monotonically increasing ID. */
export function addLocalNote(items: NoteItem[], textRaw: string): NoteItem[] {
  const text = textRaw.trim().slice(0, 200);
  if (!text) return items;
  const maxId = items.reduce((max, item) => Math.max(max, item.id), 0);
  const next: NoteItem = {
    id: maxId + 1,
    text,
    done: false,
    createdAt: new Date().toISOString(),
  };
  const updated = [...items, next];
  return updated.length > MAX_NOTES ? updated.slice(updated.length - MAX_NOTES) : updated;
}

/** Toggle a todo item's completed state by ID. */
export function toggleLocalNote(items: NoteItem[], id: number): NoteItem[] {
  return items.map((item) => (item.id === id ? { ...item, done: !item.done } : item));
}

/** Remove a todo item by ID. */
export function removeLocalNote(items: NoteItem[], id: number): NoteItem[] {
  return items.filter((item) => item.id !== id);
}

/** Clear all completed items (or return unchanged list if none are done). */
export function clearCompletedNotes(items: NoteItem[]): NoteItem[] {
  return items.filter((item) => !item.done);
}

/** Count incomplete todo items. */
export function countOpenNotes(items: NoteItem[]): number {
  let count = 0;
  for (const item of items) {
    if (!item.done) count += 1;
  }
  return count;
}

/** Count completed todo items. */
export function countDoneNotes(items: NoteItem[]): number {
  let count = 0;
  for (const item of items) {
    if (item.done) count += 1;
  }
  return count;
}
