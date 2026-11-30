"use client";

import { useEffect, useState, type ReactNode } from "react";
import ChevronIcon from "../icons/ChevronIcon";

// A collapsible heading in the sidebar: one of the reader's folder groups, or
// the Hidden list. Open state is remembered per group so the shape of the
// tree survives a reload — a reader who parks old courses in a closed group
// shouldn't see them reopen on every visit.
const OPEN_KEY = "lecture.openFolderGroups";

function readOpen(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(OPEN_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export default function FolderGroup({
  id,
  label,
  count,
  defaultOpen = true,
  actions,
  children,
}: {
  /** what the open state is remembered by */
  id: string;
  label: string;
  count: number;
  defaultOpen?: boolean;
  /** hover-revealed row actions (rename, delete) */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  // Read persisted state after mount, not during render: localStorage does not
  // exist on the server and reading it in useState would break hydration.
  useEffect(() => {
    const stored = readOpen()[id];
    if (typeof stored === "boolean") setOpen(stored);
  }, [id]);

  function toggle() {
    const next = !open;
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify({ ...readOpen(), [id]: next }));
    } catch {
      // Storage denied: the group still toggles, it just won't be remembered.
    }
  }

  return (
    <div className="mb-1">
      <div className="group flex items-center">
        <button
          onClick={toggle}
          aria-expanded={open}
          className="ui-row flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5 text-left"
        >
          <ChevronIcon
            className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform duration-150 ease-out ${open ? "rotate-90" : ""}`}
          />
          <span className="truncate ui-section-title">{label}</span>
          <span data-numeric className="ml-auto shrink-0 text-[11px] text-muted">
            {count}
          </span>
        </button>
        {actions}
      </div>
      {open && <div>{children}</div>}
    </div>
  );
}
