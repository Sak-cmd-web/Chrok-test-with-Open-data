import type { ReactNode } from 'react';

export interface Status {
  kind: 'success' | 'error';
  content: ReactNode;
}

export function StatusBanner({ id, status, className = '' }: { id?: string; status: Status | null; className?: string }) {
  return (
    <div className={`status-banner ${className} ${status?.kind ?? ''}`.trim()} id={id} hidden={!status}>
      {status?.content}
    </div>
  );
}
