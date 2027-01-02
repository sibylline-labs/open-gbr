"use client";

import { Menu } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";
import { cn } from "@/lib/sibylline-cn";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";

export interface NavItem {
  readonly href: string;
  readonly label: string;
  /** Drawn quieter, for links most visitors do not need. */
  readonly quiet?: boolean;
}

/** What the header asks of a link. */
export interface NavLinkProps {
  readonly href: string;
  readonly className: string;
  readonly children: string;
  readonly "aria-current": "page" | undefined;
  readonly onClick?: () => void;
}

export interface NavHeaderProps {
  readonly brand: ReactNode;
  readonly items: readonly NavItem[];
  /** Draws each link, for a router's own link component. A plain `<a>` without it. */
  readonly renderLink?: (props: NavLinkProps) => ReactNode;
  /** The `href` of the page it is on. */
  readonly current?: string;
  /** Stays in the bar at every width. */
  readonly actions?: ReactNode;
  /** In the bar on a desktop, and at the foot of the menu below that. */
  readonly preferences?: ReactNode;
  readonly navLabel?: string;
  readonly menuLabel?: string;
  readonly closeLabel?: string;
  readonly className?: string;
}

const LINK = "flex items-center text-ink-2 no-underline hover:text-ink aria-[current=page]:font-semibold aria-[current=page]:text-ink";

/** The bar across the top. Below `xl` its links and preferences move into a sheet. */
export function NavHeader({
  brand,
  items,
  renderLink = (props) => <a {...props} />,
  current,
  actions,
  preferences,
  navLabel = "Main",
  menuLabel = "Menu",
  closeLabel = "Close menu",
  className,
}: NavHeaderProps) {
  const [open, setOpen] = useState(false);
  const mark = (href: string) => (href === current ? "page" : undefined);
  return (
    <>
      <header className={cn("reg-masthead", className)}>
        <div className="mx-auto flex min-h-16 max-w-site items-center gap-2 px-4 sm:px-6 xl:gap-3">
          <div className="mr-auto shrink-0 xl:mr-3">{brand}</div>
          <nav aria-label={navLabel} className="mr-auto hidden self-stretch xl:flex">
            {items.map(({ href, label, quiet }) => (
              <Fragment key={href}>
                {renderLink({
                  href,
                  "aria-current": mark(href),
                  className: cn(
                    LINK,
                    "border-y-3 border-transparent px-2 type-ui whitespace-nowrap aria-[current=page]:border-b-accent 2xl:px-3",
                    quiet && "font-normal text-ink-3",
                  ),
                  children: label,
                })}
              </Fragment>
            ))}
          </nav>
          {preferences !== undefined && <div className="hidden shrink-0 xl:block">{preferences}</div>}
          {actions !== undefined && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
          <Button size="icon" aria-label={menuLabel} aria-haspopup="dialog" onClick={() => setOpen(true)} className="xl:hidden">
            <Menu aria-hidden="true" />
          </Button>
        </div>
      </header>
      {/* Beside the header and not in it, so the sheet stands on the page's register and not the masthead's. */}
      <Sheet open={open} onOpenChange={(next) => setOpen(next)} title={menuLabel} closeLabel={closeLabel} footer={preferences}>
        <nav aria-label={navLabel}>
          <ul className="grid list-none divide-y divide-hairline border-y border-hairline p-0">
            {items.map(({ href, label, quiet }) => (
              <li key={href}>
                {renderLink({
                  href,
                  "aria-current": mark(href),
                  onClick: () => setOpen(false),
                  className: cn(
                    LINK,
                    "min-h-13 border-l-3 border-transparent px-3 type-body aria-[current=page]:border-l-accent",
                    quiet && "text-ink-3",
                  ),
                  children: label,
                })}
              </li>
            ))}
          </ul>
        </nav>
      </Sheet>
    </>
  );
}
