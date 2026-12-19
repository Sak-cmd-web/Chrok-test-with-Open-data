import { memo } from 'react';

interface ToastProps {
  message: string;
  hidden: boolean;
  visible: boolean;
}

export const Toast = memo(function Toast({ message, hidden, visible }: ToastProps) {
  return (
    <div className="toast glass" id="toast" role="status" aria-live="polite" hidden={hidden} style={{ opacity: visible ? 1 : 0 }}>
      {message}
    </div>
  );
});
