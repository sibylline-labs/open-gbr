import { Tabs as UiTabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils.ts";
import { segmentFrame, segmentItem, type SegmentCount } from "./segment-styles.ts";

export interface TabItem {
  readonly value: string;
  readonly label: string;
  readonly panel: ReactNode;
}

export interface TabsProps {
  readonly label: string;
  readonly items: readonly TabItem[] & { readonly length: SegmentCount };
  readonly listClassName?: string;
}

/** Equal-width tabs over their panels. The first tab starts selected. */
export function Tabs({ label, items, listClassName }: TabsProps) {
  return (
    <UiTabs defaultValue={items[0]?.value}>
      <TabsList
        aria-label={label}
        className={cn(segmentFrame({ columns: items.length, stack: false }), listClassName)}
      >
        {items.map((item) => (
          <TabsTab key={item.value} value={item.value} className={segmentItem()}>
            {item.label}
          </TabsTab>
        ))}
      </TabsList>
      {items.map((item) => (
        <TabsPanel key={item.value} value={item.value} className="mt-6">
          {item.panel}
        </TabsPanel>
      ))}
    </UiTabs>
  );
}
