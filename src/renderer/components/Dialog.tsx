import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

/** Stack of open dialogs, so Escape only closes the topmost one. */
const openDialogs: object[] = [];

export const Dialog: React.FC<{
  title: string;
  onClose: () => void;
  widthClass?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, onClose, widthClass = 'w-[440px]', footer, children }) => {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const token = {};
    openDialogs.push(token);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && openDialogs[openDialogs.length - 1] === token) {
        // Deferred so the dialog underneath does not become topmost within the same key event.
        queueMicrotask(() => closeRef.current());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      openDialogs.splice(openDialogs.indexOf(token), 1);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`${widthClass} max-w-full max-h-full flex flex-col rounded-xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)] shadow-2xl`}
      >
        <div className="px-4 py-3 flex items-center justify-between border-b border-[var(--dsw-border)]">
          <span className="text-sm font-semibold">{title}</span>
          <button
            onClick={onClose}
            aria-label="关闭"
            className="p-1 rounded hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
        <div className="p-4 overflow-y-auto min-h-0">{children}</div>
        {footer && (
          <div className="px-4 py-3 border-t border-[var(--dsw-border)] flex justify-end gap-2">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};

export const ConfirmDialog: React.FC<{
  title: string;
  message: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}> = ({ title, message, confirmLabel, danger, onConfirm, onClose }) => (
  <Dialog
    title={title}
    onClose={onClose}
    footer={
      <>
        <button className="dsh-btn" onClick={onClose}>
          取消
        </button>
        <button
          autoFocus
          className={`dsh-btn ${danger ? '!bg-red-500 !border-red-500 !text-white' : 'dsh-btn-primary'}`}
          onClick={() => {
            onConfirm();
            onClose();
          }}
        >
          {confirmLabel}
        </button>
      </>
    }
  >
    <div className="text-xs leading-relaxed text-[var(--dsw-label-secondary)]">{message}</div>
  </Dialog>
);
