export type HeadingLevel = 1 | 2;

export interface SectionHeadingProps {
  readonly id: string;
  readonly eyebrow?: string;
  readonly title: string;
  readonly lead: string;
  /** `1` when the section is the page's main content, `2` on the home page. */
  readonly level: HeadingLevel;
}

export function SectionHeading({ id, eyebrow, title, lead, level }: SectionHeadingProps) {
  const Heading = level === 1 ? "h1" : "h2";
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
      <div className="lg:col-span-5">
        {eyebrow ? (
          <p className="type-eyebrow eyebrow-dot text-ink-3 mb-2">{eyebrow}</p>
        ) : null}
        <Heading id={id} className="type-h2 text-ink">
          {title}
        </Heading>
      </div>
      <p className="max-w-copy text-lead text-ink-2 lg:col-span-7 lg:self-end">{lead}</p>
    </div>
  );
}
