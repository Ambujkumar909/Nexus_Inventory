import { useEffect, useId, type ReactNode } from 'react';
import { Icons } from './icons';

interface ModalProps {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  tone?: 'default' | 'danger';
}

/** A dialog that closes on Escape or the backdrop, and labels itself for screen readers. */
export function Modal({ title, subtitle, onClose, children, footer, wide, tone = 'default' }: ModalProps) {
  const titleId = useId();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 sm:p-4 animate-fadeIn" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`bg-surface w-full ${wide ? 'sm:max-w-4xl' : 'sm:max-w-2xl'} max-h-[92dvh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-line shadow-xl overflow-hidden animate-fadeInDown`}
      >
        <div className="px-4 sm:px-6 py-4 border-b border-line flex justify-between items-start gap-4">
          <div className="min-w-0">
            <h3 id={titleId} className={`text-lg leading-7 font-semibold ${tone === 'danger' ? 'text-rose-700' : 'text-ink'}`}>
              {title}
            </h3>
            {subtitle && <p className="text-sm text-ink-3 truncate">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="-mr-2 w-10 h-10 inline-flex items-center justify-center rounded-lg text-ink-3 hover:text-ink hover:bg-subtle transition-colors duration-150 shrink-0">
            <Icons.X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-4 sm:p-6 overflow-y-auto overscroll-contain">{children}</div>
        {footer && <div className="bg-subtle px-4 sm:px-6 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-line flex flex-col-reverse sm:flex-row sm:flex-wrap sm:justify-end gap-2 [&>button]:w-full sm:[&>button]:w-auto">{footer}</div>}
      </div>
    </div>
  );
}
