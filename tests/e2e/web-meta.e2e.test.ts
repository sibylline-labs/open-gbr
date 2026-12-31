import { describe, expect, test } from "bun:test";
import { PAGE_HEADS, SITE_ORIGIN } from "../../apps/web/src/lib/page-head.ts";
import { startTopology } from "../../scripts/e2e/harness.ts";

const PAGES = Object.values(PAGE_HEADS);

interface Head {
  readonly title: string;
  /** Every value seen for each `name` or `property`, so a duplicate tag is visible. */
  readonly meta: Readonly<Record<string, readonly string[]>>;
  readonly links: readonly Readonly<Record<string, string>>[];
}

async function readHead(res: Response): Promise<Head> {
  let title = "";
  const meta: Record<string, string[]> = {};
  const links: Record<string, string>[] = [];
  await new HTMLRewriter()
    .on("head title", { text: (chunk) => void (title += chunk.text) })
    .on("head meta", {
      element(el) {
        const key = el.getAttribute("property") ?? el.getAttribute("name");
        if (key !== null) (meta[key] ??= []).push(el.getAttribute("content") ?? "");
      },
    })
    .on("head link", { element: (el) => void links.push(Object.fromEntries(el.attributes)) })
    .transform(res)
    .text();
  return { title, meta, links };
}

/** Width and height from a PNG's IHDR chunk, after checking the file signature. */
async function pngSize(res: Response): Promise<readonly [number, number]> {
  const bytes = Buffer.from(await res.arrayBuffer());
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

describe("link previews and icons on the built web Worker", () => {
  // admits: integration: link-preview bots run no JavaScript, so tags lost in route merging or streaming SSR, or a per-route preview PNG left out of the build, only show in the built Worker's responses.
  test("every page unfurls with its own tags and unique social card, and every image it names is served", async () => {
    // `topology.fetch` enters by the first Worker's front door, which serves its static files as the edge does.
    const topology = await startTopology({
      workers: [
        { appDir: "apps/web" },
        { appDir: "apps/gateway" },
        { appDir: "apps/journey" },
        { appDir: "apps/darwin-ingest" },
        { appDir: "apps/tis" },
      ],
    });

    try {
      const titles = new Set<string>();
      const descriptions = new Set<string>();
      const images = new Set<string>();
      const imageAlts = new Set<string>();

      for (const spec of PAGES) {
        const { path, image, imageAlt } = spec;
        const expectedImageUrl = `${SITE_ORIGIN}${image}`;
        const res = await topology.fetch(path, { headers: { "user-agent": "Twitterbot/1.0" } });
        expect({ path, status: res.status }).toEqual({ path, status: 200 });
        const { title, meta, links } = await readHead(res);
        const description = meta.description?.[0] ?? "";

        expect(title).toBe(spec.title);
        expect(title).toContain("Open GBR");
        expect(description.length).toBeGreaterThan(50);
        expect(imageAlt.length).toBeGreaterThan(20);
        expect({ path, meta }).toMatchObject({
          path,
          meta: {
            viewport: [expect.stringContaining("interactive-widget=resizes-content")],
            "theme-color": ["#0d2e2b"],
            description: [spec.description],
            "og:type": ["website"],
            "og:site_name": ["Open GBR"],
            "og:locale": ["en_GB"],
            "og:url": [`${SITE_ORIGIN}${path}`],
            "og:title": [spec.title],
            "og:description": [spec.description],
            "og:image": [expectedImageUrl],
            "og:image:width": ["1200"],
            "og:image:height": ["630"],
            "og:image:type": ["image/png"],
            "og:image:alt": [imageAlt],
            "twitter:card": ["summary_large_image"],
            "twitter:title": [spec.title],
            "twitter:description": [spec.description],
            "twitter:image": [expectedImageUrl],
            "twitter:image:alt": [imageAlt],
          },
        });
        expect(links.filter((l) => l.rel === "canonical").map((l) => l.href)).toEqual([`${SITE_ORIGIN}${path}`]);
        expect(links).toContainEqual({ rel: "icon", type: "image/svg+xml", href: "/icon.svg" });
        expect(links).toContainEqual({ rel: "icon", type: "image/png", sizes: "32x32", href: "/favicon-32x32.png" });
        expect(links).toContainEqual({ rel: "apple-touch-icon", sizes: "180x180", href: "/apple-touch-icon.png" });

        titles.add(title);
        descriptions.add(description);
        images.add(expectedImageUrl);
        imageAlts.add(imageAlt);
      }
      expect(titles.size).toBe(PAGES.length);
      expect(descriptions.size).toBe(PAGES.length);
      expect(images.size).toBe(PAGES.length);
      expect(imageAlts.size).toBe(PAGES.length);

      const assets: readonly (readonly [string, readonly [number, number]])[] = [
        ...PAGES.map((spec) => [spec.image, [1200, 630] as const] as const),
        ["/apple-touch-icon.png", [180, 180]],
        ["/favicon-32x32.png", [32, 32]],
      ];
      for (const [path, size] of assets) {
        const res = await topology.fetch(path);
        expect({ path, status: res.status, type: res.headers.get("content-type") }).toEqual({
          path,
          status: 200,
          type: "image/png",
        });
        expect(await pngSize(res)).toEqual(size);
      }
    } finally {
      await topology.dispose();
    }
  }, 45_000);
});
