import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerTitle,
} from "@ui-sdk/react/drawer";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { buttonVariants } from "./Button.tsx";

export interface SheetProps {
  readonly open: boolean;
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}

/** Right-hand modal drawer. */
export function Sheet({ open, title, closeLabel, onClose, footer, children }: SheetProps) {
  return (
    <Drawer
      side="right"
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DrawerBackdrop className="fixed inset-0 z-50 bg-scrim" />
      <DrawerContent className="reg-paper site fixed inset-y-0 right-0 left-auto z-50 m-0 flex h-dvh max-h-none w-full max-w-md flex-col border-l border-hairline-strong">
        <div className="flex items-center justify-between gap-3 border-b border-hairline-strong py-3 pr-4 pl-5">
          <DrawerTitle className="font-display text-h3 text-ink">{title}</DrawerTitle>
          <DrawerClose aria-label={closeLabel} className={buttonVariants({ size: "icon" })}>
            <X aria-hidden="true" className="h-4 w-4" />
          </DrawerClose>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
        {footer ? (
          <div className="border-t border-hairline-strong p-5">{footer}</div>
        ) : null}
      </DrawerContent>
    </Drawer>
  );
}
