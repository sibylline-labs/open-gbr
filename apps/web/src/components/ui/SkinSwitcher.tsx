import { setSkin, SKINS, useSkin } from "../../lib/skin.ts";
import { SegmentedControl } from "./SegmentedControl.tsx";

export function SkinSwitcher({ label }: { readonly label: string }) {
  const skin = useSkin();
  return (
    <SegmentedControl
      size="sm"
      label={label}
      value={skin}
      onChange={setSkin}
      segments={[
        { value: SKINS[0].id, label: SKINS[0].label },
        { value: SKINS[1].id, label: SKINS[1].label },
        { value: SKINS[2].id, label: SKINS[2].label },
      ]}
    />
  );
}
