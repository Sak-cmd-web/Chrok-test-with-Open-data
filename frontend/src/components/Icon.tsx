import type { CSSProperties } from 'react';
import { ICONS, type IconName } from './icons';

interface IconProps {
  name: IconName;
  style?: CSSProperties;
}

/** A stroke icon from the shared set. The markup comes from static constants. */
export function Icon({ name, style }: IconProps) {
  return (
    <svg
      className="i"
      viewBox="0 0 24 24"
      style={style}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: ICONS[name] }}
    />
  );
}
