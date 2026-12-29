import { Hera } from "@sibylline-labs/hera";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";

export const searchDoor = defineDoor({
  door: "srn:door:open-gbr-journey/search",
  accepts: ["srn:obj:journey/query#raw"],
  open: { because: "public national rail fare and timetable search" },
});

export default Hera.worker(
  {
    fetch() {
      return Response.json({ ok: true, service: "open-gbr-journey" });
    },
  },
  { service: "open-gbr-journey" },
);
