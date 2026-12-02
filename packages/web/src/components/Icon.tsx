import type { SVGProps } from 'react';
import type { AgentKind } from '@agentdeck/shared';

const icons = {
  bell: <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21h4" />,
  check: <path d="m5 12 4 4L19 6" />,
  chevron: <path d="m6 9 6 6 6-6" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  layers: <><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5M3 16l9 5 9-5" /></>,
  phone: <><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18.5h2" /></>,
  reply: <path d="m9 5-6 6 6 6v-4h4a6 6 0 0 1 6 6v-3a6 6 0 0 0-6-6H9V5Z" />,
  restart: <><path d="M3 12a9 9 0 1 1 2.5 6.2M3 4v8h8" /></>,
  send: <><path d="m21 3-7 18-3.5-7.5L3 10l18-7ZM21 3 10.5 13.5" /></>,
  terminal: <><rect x="3" y="5" width="18" height="14" rx="3" /><path d="m7 9 3 3-3 3m6 0h4" /></>,
  warning: <><path d="m10.2 5-7 12a2 2 0 0 0 1.7 3h14.2a2 2 0 0 0 1.7-3l-7-12a2 2 0 0 0-3.6 0Z" /><path d="M12 9v4m0 3h.01" /></>,
} satisfies Record<string, React.JSX.Element>;

export function Icon({ name, ...props }: SVGProps<SVGSVGElement> & { name: keyof typeof icons }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" {...props}>{icons[name]}</svg>;
}

const agentIcons: Partial<Record<AgentKind, string>> = {
  'claude-code': '/agents/claude-code.png',
  codex: '/agents/codex.png',
  zcode: '/agents/zcode.png',
  antigravity: '/agents/antigravity.svg',
};

export function AgentIcon({ kind, className = 'size-3.5' }: { kind: AgentKind; className?: string }) {
  const src = agentIcons[kind];
  const alignment = `${className} block shrink-0 self-center`;
  if (!src) return <Icon name="terminal" className={`${alignment} text-zinc-400`} />;
  return <img className={`${alignment} object-contain object-center`} src={src} alt="" aria-hidden="true" draggable={false} />;
}
