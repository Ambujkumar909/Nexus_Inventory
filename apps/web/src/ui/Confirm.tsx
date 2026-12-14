import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { Modal } from './Modal';
import { dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from './styles';

interface ConfirmOptions {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  /** Ask for a line of text too, such as a reason. */
  input?: { label: string; placeholder?: string; required?: boolean; multiline?: boolean };
  /** Extra tick box, such as "send to repair". */
  checkbox?: { label: string };
}

export interface ConfirmResult {
  text: string;
  checked: boolean;
}

type Ask = (o: ConfirmOptions) => Promise<ConfirmResult | null>;
const ConfirmContext = createContext<Ask | null>(null);

/** A styled confirm dialog in place of window.confirm and prompt (issue L11). */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<ConfirmOptions | null>(null);
  const [text, setText] = useState('');
  const [checked, setChecked] = useState(false);
  const resolver = useRef<((r: ConfirmResult | null) => void) | null>(null);

  const ask = useCallback<Ask>((o) => {
    setText('');
    setChecked(false);
    setOpen(o);
    return new Promise((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const close = (result: ConfirmResult | null) => {
    resolver.current?.(result);
    resolver.current = null;
    setOpen(null);
  };

  const canConfirm = !open?.input?.required || text.trim().length > 0;

  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      {open && (
        <Modal
          title={open.title}
          tone={open.danger ? 'danger' : 'default'}
          onClose={() => close(null)}
          footer={
            <>
              <button type="button" className={secondaryButton} onClick={() => close(null)}>
                Cancel
              </button>
              <button
                type="button"
                data-testid="confirm-ok"
                className={open.danger ? dangerButton : primaryButton}
                disabled={!canConfirm}
                onClick={() => close({ text: text.trim(), checked })}
              >
                {open.confirmLabel ?? 'Confirm'}
              </button>
            </>
          }
        >
          <div className="space-y-6">
            <div className="text-sm text-slate-700 leading-relaxed">{open.message}</div>
            {open.input && (
              <div>
                <label className={labelClass} htmlFor="confirm-input">
                  {open.input.label}
                </label>
                {open.input.multiline ? (
                  <textarea id="confirm-input" rows={3} className={inputClass} placeholder={open.input.placeholder} value={text} onChange={(e) => setText(e.target.value)} maxLength={500} autoFocus />
                ) : (
                  <input id="confirm-input" className={inputClass} placeholder={open.input.placeholder} value={text} onChange={(e) => setText(e.target.value)} maxLength={500} autoFocus />
                )}
              </div>
            )}
            {open.checkbox && (
              <label className="flex items-center gap-3 text-sm font-bold text-slate-700 cursor-pointer">
                <input type="checkbox" className="w-5 h-5 accent-[#2C2C2C]" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                {open.checkbox.label}
              </label>
            )}
          </div>
        </Modal>
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): Ask {
  const v = useContext(ConfirmContext);
  if (!v) throw new Error('useConfirm must be used inside ConfirmProvider');
  return v;
}
