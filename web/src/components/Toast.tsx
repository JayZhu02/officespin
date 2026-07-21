import { Check, X } from "lucide-react";
import { useEffect } from "react";
import type { ToastMessage } from "../useJukebox";

interface ToastProps {
  toast: ToastMessage | null;
  onDismiss: () => void;
}

export function Toast({ toast, onDismiss }: ToastProps) {
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(onDismiss, 4_200);
    return () => window.clearTimeout(timer);
  }, [onDismiss, toast]);

  if (!toast) return null;

  return (
    <div className={`toast toast-${toast.tone}`} role={toast.tone === "error" ? "alert" : "status"}>
      <span className="toast-icon" aria-hidden="true">
        {toast.tone === "success" ? <Check size={17} strokeWidth={2} /> : <X size={17} strokeWidth={2} />}
      </span>
      <span>{toast.message}</span>
      <button type="button" onClick={onDismiss} aria-label="关闭提示">
        <X size={16} strokeWidth={1.8} />
      </button>
    </div>
  );
}

