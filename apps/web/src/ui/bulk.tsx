import type { ReactNode } from 'react';

export function SelectBox({ checked, onChange, label, disabled }: { checked: boolean; onChange: () => void; label: string; disabled?: boolean }) {
  return <input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={onChange} className="w-4 h-4 accent-[#2C2C2C] cursor-pointer disabled:opacity-30" />;
}

/** A bar that appears while rows are ticked, with the actions for them. */
export function BulkBar({ count, onClear, children }: { count: number; onClear: () => void; children: ReactNode }) {
  if (count === 0) return null;
  return (
    <div className="sticky top-2 z-20 flex flex-wrap items-center gap-3 bg-[#2C2C2C] text-white px-5 py-3 rounded-2xl shadow-lg" role="region" aria-label="Bulk actions" data-testid="bulk-bar">
      <span className="text-xs font-black uppercase tracking-widest">{count} selected</span>
      <div className="flex flex-wrap gap-2">{children}</div>
      <button type="button" onClick={onClear} className="ml-auto text-[10px] font-black uppercase tracking-widest text-white/70 hover:text-white">
        Clear
      </button>
    </div>
  );
}
