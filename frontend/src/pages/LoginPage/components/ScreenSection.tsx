import type { ReactNode } from 'react';
import type { ScreenName } from '../useAuthScreen';

interface ScreenSectionProps {
  name: ScreenName;
  titleId: string;
  active: boolean;
  children: ReactNode;
}

/** One screen of the card. All screens stay mounted so typed values survive navigation. */
export function ScreenSection({ name, titleId, active, children }: ScreenSectionProps) {
  return (
    <section className={`screen${active ? ' active' : ''}`} data-screen={name} aria-labelledby={titleId} hidden={!active}>
      {children}
    </section>
  );
}

interface ScreenHeadProps {
  titleId: string;
  kicker: string;
  title: string;
  children: ReactNode;
  icon?: string;
  iconClass?: string;
  className?: string;
}

export function ScreenHead({ titleId, kicker, title, children, icon, iconClass = '', className = '' }: ScreenHeadProps) {
  return (
    <div className={`screen-head${className ? ` ${className}` : ''}`}>
      {icon && (
        <span className={`screen-icon${iconClass ? ` ${iconClass}` : ''}`} aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="screen-kicker">{kicker}</span>
      <h2 id={titleId} tabIndex={-1}>
        {title}
      </h2>
      {children}
    </div>
  );
}

export function PrimaryButton({ label, loading }: { label: string; loading?: boolean }) {
  return (
    <button className={`button primary${loading ? ' loading' : ''}`} type="submit" disabled={loading}>
      <span>{label}</span>
      <i aria-hidden="true">→</i>
    </button>
  );
}

export function GoogleButton({ onClick }: { onClick: () => void }) {
  return (
    <button className="button google" type="button" onClick={onClick}>
      <span className="google-mark" aria-hidden="true">
        G
      </span>
      <span>Continue with Google</span>
    </button>
  );
}
