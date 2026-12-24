import { useEffect } from 'react';
import { OfflineIndicator } from '@/components/offline/OfflineIndicator';
import { useMessages } from '@/i18n/useMessages';
import { useStore } from '@/store';
import { type Toast, type ToastKind, useToastStore } from './toastStore';

// Accent dot per kind, drawn from the existing palette (brand / status colours).
const ACCENT: Record<ToastKind, string> = {
  info: '#3f6fb0',
  success: '#3f7d54',
  error: '#bd4a3a',
};

function ToastItem({ toast }: { toast: Toast }) {
  const m = useMessages();
  const dismiss = useToastStore((s) => s.dismiss);
  useEffect(() => {
    const handle = window.setTimeout(() => dismiss(toast.id), toast.durationMs);
    return () => window.clearTimeout(handle);
  }, [toast.id, toast.durationMs, dismiss]);

  const action = toast.action;
  return (
    <div
      role="status"
      className="flex w-80 items-start gap-2.5 rounded-lg border border-[#e7e4dc] bg-white px-3.5 py-3 shadow-lg"
    >
      <span
        aria-hidden="true"
        className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
        style={{ background: ACCENT[toast.kind] }}
      />
      <span className="min-w-0 flex-1 text-[13px] text-neutral-700 leading-snug">
        {toast.message}
      </span>
      {action && (
        <button
          type="button"
          onClick={() => {
            action.run();
            dismiss(toast.id);
          }}
          className="shrink-0 rounded-md bg-[#3f6fb0] px-2.5 py-1 font-medium text-[12px] text-white hover:bg-[#365f98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3f6fb0]/40"
        >
          {action.label}
        </button>
      )}
      <button
        type="button"
        aria-label={m.app.dismissToast}
        onClick={() => dismiss(toast.id)}
        className="shrink-0 rounded px-1 text-neutral-400 text-sm hover:text-neutral-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3f6fb0]/40"
      >
        ✕
      </button>
    </div>
  );
}

/**
 * The browser is the only copy of a tree, so a refused write has to be said, and
 * for as long as it lasts: a toast that fades would leave the user typing into a
 * tree that is gone on the next load.
 */
function SaveFailedNotice() {
  const m = useMessages();
  const saveFailed = useStore((s) => s.saveFailed);
  if (!saveFailed) return null;
  return (
    <div
      role="alert"
      className="pointer-events-none fixed inset-x-0 bottom-14 z-[100] mx-auto w-fit max-w-[90vw] rounded-lg border border-[#bd4a3a] bg-white px-3.5 py-2 text-[13px] text-neutral-800 shadow-lg"
    >
      {m.app.saveFailedNotice}
    </div>
  );
}

/**
 * The app's status layer, rendered once at the root next to `<App/>` — so both
 * halves of the app, Start and the canvas, get it without either mounting its
 * own copy.
 *
 * Three things live here: the transient toasts (bottom right) and the standing
 * offline and not-saved notices (each its own live region). They share a home
 * rather than a stack: a toast expires, a notice stays for as long as
 * the condition does, so stacking them would let a toast shove a persistent
 * message around.
 */
export function Toaster() {
  const toasts = useToastStore((s) => s.toasts);
  return (
    <>
      <OfflineIndicator />
      <SaveFailedNotice />
      {toasts.length > 0 && (
        <div className="fixed right-4 bottom-4 z-[100] flex flex-col gap-2" aria-live="polite">
          {toasts.map((toast) => (
            <ToastItem key={toast.id} toast={toast} />
          ))}
        </div>
      )}
    </>
  );
}
