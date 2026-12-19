import { useEffect, useRef, useState } from 'react';
import { authService } from '../../../services/authService';

interface GoogleDialogProps {
  open: boolean;
  onClose: () => void;
}

/** The "Continue with Google" dialog. Until OAuth exists it reports that. */
export function GoogleDialog({ open, onClose }: GoogleDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    if (!open) {
      if (dialog.open) dialog.close();
      return undefined;
    }
    setDone(false);
    if (!dialog.open) dialog.showModal();
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    authService.signInWithGoogle().then(() => {
      timer = setTimeout(() => !cancelled && setDone(true), 1050);
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open]);

  return (
    <dialog
      className="google-dialog"
      id="googleDialog"
      ref={dialogRef}
      aria-labelledby="googleTitle"
      onClose={onClose}
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="dialog-glow" aria-hidden="true" />
      <button className="dialog-close" type="button" aria-label="Close Google authentication" onClick={onClose}>
        ×
      </button>
      <span className="google-orbit" aria-hidden="true">
        <b>G</b>
      </span>
      <span className="screen-kicker">SECURE CONNECTION</span>
      <h2 id="googleTitle">{done ? 'Integration Required' : 'Connecting to Google'}</h2>
      <p hidden={done}>Preparing the protected authentication handoff…</p>
      <div className="dialog-progress" aria-hidden="true" hidden={done}>
        <span />
      </div>
      <div className="dialog-result" hidden={!done}>
        <strong>Google OAuth isn’t connected yet.</strong>
        <span>This prototype does not access your Google account or create a Chrok session.</span>
        <button className="button primary" type="button" onClick={onClose}>
          Return to Chrok
        </button>
      </div>
    </dialog>
  );
}
