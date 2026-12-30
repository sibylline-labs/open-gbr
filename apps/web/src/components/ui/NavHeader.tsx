import { Menu } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "../../lib/utils.ts";
import { Button } from "./Button.tsx";
import { Sheet } from "./Sheet.tsx";

export interface NavItem {
  readonly href: string;
  readonly label: string;
}

export interface NavHeaderProps {
  readonly brand: ReactNode;
  readonly items: readonly NavItem[];
  readonly currentHref: string;
  readonly navLabel: string;
  readonly menuLabel: string;
  readonly closeLabel: string;
  /** Controls that stay in the bar at every width. */
  readonly actions: ReactNode;
  /** Controls shown in the bar from `lg` and inside the menu below it. */
  readonly preferences: ReactNode;
}

export function NavHeader({
  brand,
  items,
  currentHref,
  navLabel,
  menuLabel,
  closeLabel,
  actions,
  preferences,
}: NavHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <header className="reg-masthead masthead-rule">
      <div
        data-header-bar=""
        className="mx-auto flex h-16 max-w-wide items-center justify-between gap-4 px-4 sm:px-6 lg:h-15 lg:px-10"
      >
        {brand}
        <div className="flex shrink-0 items-center gap-2">
          <div className="hidden items-center gap-2 lg:flex">{preferences}</div>
          {actions}
          <Button
            size="icon"
            aria-label={menuLabel}
            aria-haspopup="dialog"
            onClick={() => setMenuOpen(true)}
            className="lg:hidden"
          >
            <Menu aria-hidden="true" className="h-5 w-5" />
          </Button>
        </div>
      </div>

      <nav aria-label={navLabel} className="hidden border-t border-hairline lg:block">
        <div className="mx-auto flex max-w-wide px-7">
          {items.map((item) => {
            const current = item.href === currentHref;
            return (
              <a
                key={item.href}
                href={item.href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "flex min-h-11 items-center border-y-3 border-transparent px-3 text-ui whitespace-nowrap transition-colors",
                  current ? "border-b-gold font-semibold text-ink" : "text-ink-2 hover:text-ink",
                )}
              >
                {item.label}
              </a>
            );
          })}
        </div>
      </nav>

      <Sheet
        open={menuOpen}
        title={menuLabel}
        closeLabel={closeLabel}
        onClose={() => setMenuOpen(false)}
        footer={
          <div className="grid gap-3">{preferences}</div>
        }
      >
        <nav aria-label={navLabel}>
          <ul className="divide-y divide-hairline border-y border-hairline">
            {items.map((item) => {
              const current = item.href === currentHref;
              return (
                <li key={item.href}>
                  <a
                    href={item.href}
                    aria-current={current ? "page" : undefined}
                    onClick={() => setMenuOpen(false)}
                    className={cn(
                      "flex min-h-13 items-center border-l-3 border-transparent px-3 text-body",
                      current
                        ? "border-l-gold font-semibold text-ink"
                        : "text-ink-2 hover:bg-ink/5 hover:text-ink",
                    )}
                  >
                    {item.label}
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
      </Sheet>
    </header>
  );
}
