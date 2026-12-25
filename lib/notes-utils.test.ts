import test from "node:test";
import assert from "node:assert/strict";
import { NoteManager } from "./live-tools.ts";
import {
  addLocalNote,
  clearCompletedNotes,
  countDoneNotes,
  countOpenNotes,
  removeLocalNote,
  sanitizeNotes,
  toggleLocalNote,
} from "./notes-utils.ts";

test("notes-utils handles add, toggle, remove, clear, and counts cleanly", () => {
  let list = addLocalNote([], "  Buy coffee beans  ");
  list = addLocalNote(list, "   ");
  list = addLocalNote(list, "Call Mom");

  assert.equal(list.length, 2);
  assert.equal(list[0].id, 1);
  assert.equal(list[0].text, "Buy coffee beans");
  assert.equal(list[1].id, 2);
  assert.equal(countOpenNotes(list), 2);
  assert.equal(countDoneNotes(list), 0);

  list = toggleLocalNote(list, 1);
  assert.equal(list[0].done, true);
  assert.equal(countOpenNotes(list), 1);
  assert.equal(countDoneNotes(list), 1);

  list = clearCompletedNotes(list);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 2);

  // Adding after removing #1 assigns id 3 (never reuses id 1 or collides with #2)
  list = addLocalNote(list, "Ship update");
  assert.equal(list[1].id, 3);

  list = removeLocalNote(list, 2);
  assert.equal(list.length, 1);
  assert.equal(list[0].text, "Ship update");
});

test("sanitizeNotes repairs malformed entries and deduplicates IDs", () => {
  const cleaned = sanitizeNotes([
    null,
    { id: 5, text: "Alpha", done: true },
    { id: 5, text: "Beta", done: false },
    { id: -2, text: "Gamma" },
    { text: "   " },
  ]);
  assert.equal(cleaned.length, 3);
  assert.deepEqual(
    cleaned.map((n) => [n.id, n.text, n.done]),
    [
      [5, "Alpha", true],
      [6, "Beta", false],
      [7, "Gamma", false],
    ],
  );
});

test("NoteManager.hydrate preserves IDs across stateless tool calls", () => {
  const manager = new NoteManager();
  manager.hydrate([
    { id: 2, text: "Book flights", done: false, createdAt: "2026-12-25T10:00:00.000Z" },
    { id: 7, text: "Pack charger", done: true, createdAt: "2026-12-25T10:01:00.000Z" },
  ]);

  const completed = manager.execute("complete", undefined, 2);
  assert.equal(completed.message, "Marked task #2 done: Book flights");
  assert.equal(completed.notes[0].id, 2);
  assert.equal(completed.notes[0].done, true);

  const added = manager.execute("add", "Check passport");
  assert.equal(added.notes[2].id, 8);
});
