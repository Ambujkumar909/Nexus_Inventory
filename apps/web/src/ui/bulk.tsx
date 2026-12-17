import type { ReactNode } from 'react';

export function SelectBox({ checked, onChange, label, disabled }: { checked: boolean; onChange: () => void; label: string; disabled?: boolean }) {
  return <input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={onChange} className="w-4 h-4 accent-accent cursor-pointer disabled:opacity-30" />;
}

/**
 * On phones the table header (and its select-all box) is hidden, because rows stack
 * as cards. This shows the same box above the cards there, so bulk actions still work.
 */
export function PhoneSelectAll({ checked, onChange, label, disabled }: { checked: boolean; onChange: () => void; label: string; disabled?: boolean }) {
  return (
    <label className="md:hidden flex items-center gap-3 min-h-10 px-1 text-sm text-ink-2">
      <SelectBox label={label} checked={checked} disabled={disabled} onChange={onChange} />
      <span aria-hidden="true">Select all on this page</span>
    </label>
  );
}

/** A bar that appears while rows are ticked, with the actions for them. */
export function BulkBar({ count, onClear, children }: { count: number; onClear: () => void; children: ReactNode }) {
  if (count === 0) return null;
  return (
    <div className="sticky top-16 lg:top-4 z-20 flex flex-wrap items-center gap-3 bg-ink text-canvas px-4 py-2.5 rounded-xl shadow-lg" role="region" aria-label="Bulk actions" data-testid="bulk-bar">
      <span className="text-sm font-medium tabular-nums">{count} selected</span>
      <div className="flex flex-wrap gap-2">{children}</div>
      <button type="button" onClick={onClear} className="ml-auto min-h-8 px-2 rounded-md text-sm text-canvas/70 hover:text-canvas">
        Clear
      </button>
    </div>
  );
}
