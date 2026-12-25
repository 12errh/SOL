"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, ListTodo, Plus, Trash2, X } from "lucide-react";
import type { NoteItem } from "@/lib/live-tools";
import { countDoneNotes, countOpenNotes } from "@/lib/notes-utils";

interface TasksDrawerProps {
  notes: NoteItem[];
  notesUpdatedKey: number;
  onAdd: (text: string) => void;
  onToggle: (id: number) => void;
  onRemove: (id: number) => void;
  onClearCompleted: () => void;
}

export function TasksDrawer({
  notes,
  notesUpdatedKey,
  onAdd,
  onToggle,
  onRemove,
  onClearCompleted,
}: TasksDrawerProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastSeenKeyRef = useRef(notesUpdatedKey);

  const openCount = countOpenNotes(notes);
  const doneCount = countDoneNotes(notes);

  // Reveal the drawer automatically whenever Sol adds or updates a task by voice.
  useEffect(() => {
    if (notesUpdatedKey > lastSeenKeyRef.current) {
      lastSeenKeyRef.current = notesUpdatedKey;
      const id = window.setTimeout(() => setOpen(true), 0);
      return () => window.clearTimeout(id);
    }
  }, [notesUpdatedKey]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) return;
    onAdd(cleaned);
    setDraft("");
    inputRef.current?.focus();
  };

  return (
    <div ref={containerRef} className="fixed right-5 top-5 z-30 flex flex-col items-end sm:right-8 sm:top-6">
      {/* Quiet, unboxed corner trigger matching the Sol wordmark */}
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-controls="sol-tasks-drawer"
        aria-label={
          openCount > 0 ? `Tasks, ${openCount} open` : "Tasks"
        }
        className={`flex min-h-[40px] items-center gap-2 whitespace-nowrap rounded-full px-3 text-[13px] font-medium tracking-[0.01em] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60 ${
          open
            ? "bg-white/10 text-white"
            : "text-white/62 hover:bg-white/[0.06] hover:text-white"
        }`}
      >
        <ListTodo aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        <span>Tasks</span>
        {openCount > 0 && (
          <span className="inline-flex items-center gap-1.5 text-white/45 tabular-nums">
            <span aria-hidden="true">·</span>
            <span>{openCount}</span>
          </span>
        )}
      </button>

      {/* Sleek obsidian glass drawer */}
      <AnimatePresence>
        {open && (
          <motion.aside
            id="sol-tasks-drawer"
            aria-label="Tasks"
            data-testid="tasks-drawer"
            initial={{ opacity: 0, y: -8, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.985 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="mt-2.5 flex max-h-[calc(100dvh-180px)] w-[calc(100vw-40px)] max-w-[320px] flex-col overflow-hidden rounded-2xl border border-white/[0.11] bg-[#080808]/90 backdrop-blur-2xl shadow-[0_24px_80px_rgba(0,0,0,0.85)] sm:max-h-[calc(100dvh-150px)]"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-3">
              <div className="flex items-baseline gap-2">
                <h2 className="text-[14px] font-medium tracking-[0.01em] text-white/92">
                  Tasks
                </h2>
                {notes.length > 0 && (
                  <span className="text-[12px] text-white/45 tabular-nums">
                    {openCount === 0 ? "All done" : `${openCount} open`}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close tasks"
                className="flex h-8 w-8 items-center justify-center rounded-full text-white/45 transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Quick-add form */}
            <form
              onSubmit={handleSubmit}
              className="flex items-center gap-2 border-b border-white/[0.07] px-3 py-2.5"
            >
              <label htmlFor="sol-new-task-input" className="sr-only">
                New task
              </label>
              <input
                id="sol-new-task-input"
                ref={inputRef}
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Add a task..."
                maxLength={200}
                autoComplete="off"
                className="h-9 min-w-0 flex-1 bg-transparent px-1.5 text-[13px] text-white/92 placeholder:text-white/35 focus-visible:outline-none"
              />
              <button
                type="submit"
                disabled={!draft.trim()}
                aria-label="Add task"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-white/90 transition-colors hover:bg-white/20 disabled:opacity-25 disabled:hover:bg-white/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60"
              >
                <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </form>

            {/* Task list */}
            <div className="min-h-[88px] flex-1 overflow-y-auto overscroll-contain">
              {notes.length === 0 ? (
                <p className="px-5 py-8 text-center text-[13px] leading-relaxed text-white/42">
                  No tasks yet. Ask Sol to add one, or type above.
                </p>
              ) : (
                <ul className="divide-y divide-white/[0.06]" role="list">
                  {notes.map((item) => (
                    <li
                      key={item.id}
                      className="group flex items-start gap-2.5 px-3.5 py-2.5 transition-colors hover:bg-white/[0.03]"
                    >
                      <button
                        type="button"
                        onClick={() => onToggle(item.id)}
                        aria-pressed={item.done}
                        aria-label={
                          item.done
                            ? `Mark "${item.text}" incomplete`
                            : `Mark "${item.text}" complete`
                        }
                        className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70 ${
                          item.done
                            ? "border-white/80 bg-white text-black"
                            : "border-white/28 bg-transparent text-transparent hover:border-white/60"
                        }`}
                      >
                        <Check aria-hidden="true" className="h-3 w-3 stroke-[2.5]" />
                      </button>

                      <span
                        className={`min-w-0 flex-1 break-words text-[13px] leading-snug transition-colors duration-150 ${
                          item.done
                            ? "text-white/35 line-through"
                            : "text-white/88"
                        }`}
                      >
                        {item.text}
                      </span>

                      <button
                        type="button"
                        onClick={() => onRemove(item.id)}
                        aria-label={`Delete "${item.text}"`}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white/35 transition-colors hover:bg-white/[0.08] hover:text-white/90 sm:opacity-60 sm:group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Quiet footer shown only when there are completed items */}
            {doneCount > 0 && (
              <div className="flex items-center justify-between border-t border-white/[0.07] px-4 py-2.5 text-[12px] text-white/45">
                <span className="tabular-nums">{doneCount} done</span>
                <button
                  type="button"
                  onClick={onClearCompleted}
                  className="whitespace-nowrap rounded-md px-1.5 py-0.5 text-white/60 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60"
                >
                  Clear completed
                </button>
              </div>
            )}
          </motion.aside>
        )}
      </AnimatePresence>
    </div>
  );
}
