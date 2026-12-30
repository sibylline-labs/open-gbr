import { useApp } from "./AppState.tsx";
import { PragmaGraph } from "./PragmaGraph.tsx";
import { ReceiptBanner } from "./ReceiptBanner.tsx";
import { SixWalls } from "./SixWalls.tsx";

export function Architecture() {
  const { locale } = useApp();
  return (
    <>
      <PragmaGraph locale={locale} headingLevel={1} />
      <ReceiptBanner locale={locale} />
      <SixWalls locale={locale} />
    </>
  );
}
