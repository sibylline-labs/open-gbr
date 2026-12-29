import { Hera } from "@sibylline-labs/hera";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";

export const issueDoor = defineDoor({
  door: "srn:door:open-gbr-tis/issue",
  accepts: ["srn:obj:tis/mandate#verified"],
});

export default Hera.worker(
  {
    fetch() {
      return Response.json({ ok: true, service: "open-gbr-tis", mode: "test-unaccredited" });
    },
  },
  { service: "open-gbr-tis" },
);
