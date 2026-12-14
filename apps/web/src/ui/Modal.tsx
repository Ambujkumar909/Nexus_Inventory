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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`bg-white w-full ${wide ? 'max-w-4xl' : 'max-w-2xl'} max-h-[92vh] flex flex-col rounded-[32px] border border-[#EAE3D5] shadow-2xl overflow-hidden animate-fadeInDown`}
      >
        <div className="bg-[#FDFBF7] px-8 py-6 border-b border-[#EAE3D5] flex justify-between items-center gap-4">
          <div className="min-w-0">
            <h3 id={titleId} className={`font-black text-xl truncate ${tone === 'danger' ? 'text-rose-900' : 'text-slate-900'}`}>
              {title}
            </h3>
            {subtitle && <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest truncate">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 hover:bg-slate-100 rounded-full transition-colors shrink-0">
            <Icons.X className="w-5 h-5 text-slate-500" />
          </button>
        </div>
        <div className="p-8 overflow-y-auto">{children}</div>
        {footer && <div className="bg-slate-50 px-8 py-4 border-t border-[#EAE3D5] flex flex-wrap justify-end gap-3">{footer}</div>}
      </div>
    </div>
  );
}
