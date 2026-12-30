export interface DemonstratorBannerProps {
  /** Accessible name of the landmark. */
  readonly label: string;
  /** Phase tag, shown only by skins whose design system has one. */
  readonly phase: string;
  readonly lead: string;
  readonly message: string;
  readonly linkLabel: string;
  readonly href: string;
}

export function DemonstratorBanner({
  label,
  phase,
  lead,
  message,
  linkLabel,
  href,
}: DemonstratorBannerProps) {
  return (
    <aside aria-label={label} className="bg-crimson font-sans text-on-crimson">
      <p className="mx-auto max-w-wide px-4 py-2 text-micro font-medium sm:px-6 sm:text-ui lg:px-10">
        <strong className="phase-tag">{phase}</strong>
        <strong className="font-bold tracking-wide">{lead}</strong> {message}{" "}
        <a
          href={href}
          className="font-bold whitespace-nowrap underline underline-offset-3 hover:no-underline"
        >
          {linkLabel}
        </a>
      </p>
    </aside>
  );
}
