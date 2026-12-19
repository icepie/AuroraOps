import type { ButtonHTMLAttributes, ReactNode } from 'react';

const paths = {
  pulse: 'M2 12h5l3-6 4 12 3-6h5',
  device: 'M3 4h18v12H3z M9 20h6 M12 16v4',
  search: 'M21 21l-4.3-4.3 M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  refresh: 'M20 7a9 9 0 1 0 1 9 M20 3v5h-5',
  left: 'M19 12H5 M12 19l-7-7 7-7',
  right: 'M5 12h14 M12 5l7 7-7 7',
  prev: 'm15 18-6-6 6-6',
  next: 'm9 18 6-6-6-6',
  logout: 'M10 17l5-5-5-5 M15 12H3 M13 3h8v18h-8',
  layers: 'm12 3 10 5-10 5L2 8z M2 12l10 5 10-5 M2 16l10 5 10-5',
  rows: 'M3 6h18 M3 12h18 M3 18h18',
  shield: 'M12 22s7-4 7-11V5l-7-3-7 3v6c0 7 7 11 7 11Z M9 12l2 2 4-4',
  alert: 'M12 3 2 21h20L12 3Z M12 9v5 M12 17h.01',
} as const;

export function Icon({ name, className, size = 18 }: { name: keyof typeof paths; className?: string; size?: number }) {
  return <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={paths[name]} /></svg>;
}

export function BrandMark() {
  return <span className="brand-mark" aria-hidden="true"><Icon name="pulse" size={22} /></span>;
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  kind?: 'primary' | 'secondary' | 'quiet';
};

export function Button({ kind = 'secondary', className = '', type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={`button button--${kind} ${className}`} {...props} />;
}

export function Badge({ children, tone = 'neutral', dot = false }: {
  children: ReactNode;
  tone?: 'positive' | 'neutral' | 'warning';
  dot?: boolean;
}) {
  return <span className={`badge badge--${tone}`}>{dot && <span className="badge-dot" />} {children}</span>;
}

export function Feedback({ title, children, retry }: {
  title: string;
  children?: ReactNode;
  retry?: () => void;
}) {
  return <div className="feedback" role="alert"><Icon name="alert" size={21} /><div><strong>{title}</strong>{children && <p>{children}</p>}</div>{retry && <Button onClick={retry}>重试</Button>}</div>;
}

export function Empty({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return <div className="empty"><span className="empty-icon"><Icon name="device" size={24} /></span><h2>{title}</h2><p>{text}</p>{action}</div>;
}

export function PendingRows() {
  return <div className="pending-rows" role="status"><span className="sr-only">正在加载设备</span>{[1, 2, 3, 4].map((row) => <div className="pending-row" aria-hidden="true" key={row}><i /><i /><i /></div>)}</div>;
}
