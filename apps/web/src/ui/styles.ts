// Shared control styles. One height (40px, 44px on touch), one radius (8px), one focus treatment.
const field =
  'rounded-lg border border-line bg-surface text-sm text-ink placeholder:text-ink-3 outline-none transition-colors duration-150 hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:opacity-60';

export const inputClass = `w-full min-h-11 sm:min-h-10 px-3 py-2 ${field}`;
export const labelClass = 'block text-sm font-medium text-ink-2 mb-1.5';
export const selectClass = `min-h-11 sm:min-h-10 pl-3 pr-8 py-2 cursor-pointer ${field}`;
export const smallSelectClass = `w-full sm:w-auto min-h-9 pl-3 pr-8 py-1.5 cursor-pointer ${field}`;

const button =
  'inline-flex items-center justify-center gap-2 min-h-11 sm:min-h-10 px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors duration-150 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100';
export const primaryButton = `${button} bg-accent-fill text-white shadow-sm hover:bg-accent-fill-hover`;
export const secondaryButton = `${button} border border-line bg-surface text-ink hover:bg-subtle hover:border-line-strong`;
export const dangerButton = `${button} bg-rose-solid text-white shadow-sm hover:bg-rose-solid/90`;

export const card = 'bg-surface rounded-2xl border border-line shadow-sm';
export const tableWrap = 'bg-surface rounded-2xl border border-line overflow-hidden shadow-sm mobile-stack-table-wrapper';
export const theadClass = 'bg-subtle text-xs font-medium text-ink-3 border-b border-line';
export const bulkButton = 'min-h-8 px-3 py-1 bg-surface text-ink rounded-md text-xs font-medium hover:bg-subtle disabled:opacity-40';
