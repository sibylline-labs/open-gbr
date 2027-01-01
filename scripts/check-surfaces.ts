/**
 * Validates `.claude/surfaces.yml`, its `docs/dev/surfaces/*.md` defect-class taxonomies,
 * Pragma public-door coverage, `REVIEW.md`, and Composable Gates v2 manifests (`gates.yaml`).
 *
 * Pure Bun/Node zero-external-dependency script so it runs cleanly in CI and on fork PRs.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const REGISTRY_PATH = join(ROOT, ".claude/surfaces.yml");
const REVIEW_PATH = join(ROOT, "REVIEW.md");
const GATES_POLICY_PATH = join(ROOT, "gates.yaml");
const GATES_PACK_PATH = join(ROOT, "checks/open-gbr-governance.yaml");

const VALID_SEVERITIES = new Set(["critical", "high", "medium", "low"]);
const SURFACE_NAME_RE = /^ {2}([a-z][a-z0-9-]*):\s*$/;
const FIELD_RE = /^ {4}([a-z_]+):(?:\s*(.*))?$/;
const LIST_ITEM_RE = /^ {6}- (.+?)\s*$/;
const SUB_KEY_RE = /^ {6}([a-z_]+):\s*(.*)?$/;
const SUB_LIST_ITEM_RE = /^ {8}- (.+?)\s*$/;
const CLASS_HEADING_RE = /^## [A-Z]\d+: .+/gm;
const FORBIDDEN_YAML_RE = /(^|\s)(&[A-Za-z0-9_-]+|\*[A-Za-z0-9_-]+|<<\s*:)/;

interface ParsedSurface {
  readonly name: string;
  readonly paths: string[];
  classTaxonomy?: string;
  severityFloor?: string;
  readonly entrypoints: string[];
  readonly unlockActions: Record<string, string[]>;
  readonly errors: string[];
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseSurfacesRegistry(raw: string): { readonly surfaces: readonly ParsedSurface[]; readonly errors: readonly string[] } {
  const errors: string[] = [];
  const surfaces: ParsedSurface[] = [];
  const seenNames = new Set<string>();
  const lines = raw.replace(/\r\n/g, "\n").split("\n");

  let inSurfaces = false;
  let current: ParsedSurface | null = null;
  let activeField: string | null = null;
  let activeUnlockAction: string | null = null;
  let inBlockScalar = false;
  let blockIndent = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const lineNo = i + 1;

    if (inBlockScalar) {
      const trimmed = line.trim();
      if (trimmed === "" || line.search(/\S/) >= blockIndent) continue;
      inBlockScalar = false;
    }

    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    if (line.includes("\t")) {
      errors.push(`.claude/surfaces.yml:${lineNo}: tabs are forbidden in YAML`);
      continue;
    }
    if (FORBIDDEN_YAML_RE.test(line)) {
      errors.push(`.claude/surfaces.yml:${lineNo}: YAML anchors, aliases, and merge keys are forbidden`);
    }
    if (line === "---") {
      errors.push(`.claude/surfaces.yml:${lineNo}: multi-document YAML is forbidden`);
      continue;
    }

    if (line === "surfaces:") {
      inSurfaces = true;
      continue;
    }

    if (!inSurfaces) {
      errors.push(`.claude/surfaces.yml:${lineNo}: unexpected top-level entry "${line.trim()}"`);
      continue;
    }

    const surfaceMatch = SURFACE_NAME_RE.exec(line);
    if (surfaceMatch) {
      const name = surfaceMatch[1]!;
      if (seenNames.has(name)) {
        errors.push(`.claude/surfaces.yml:${lineNo}: duplicate surface "${name}"`);
      }
      seenNames.add(name);
      current = { name, paths: [], entrypoints: [], unlockActions: {}, errors: [] };
      surfaces.push(current);
      activeField = null;
      activeUnlockAction = null;
      continue;
    }

    if (!current) {
      errors.push(`.claude/surfaces.yml:${lineNo}: expected a surface name under surfaces:`);
      continue;
    }

    const fieldMatch = FIELD_RE.exec(line);
    if (fieldMatch) {
      const [, key, rawVal = ""] = fieldMatch;
      const val = rawVal.trim();
      activeField = key!;
      activeUnlockAction = null;

      if (key === "description" && (val === "|" || val === ">")) {
        inBlockScalar = true;
        blockIndent = 6;
      } else if (key === "class_taxonomy") {
        current.classTaxonomy = stripQuotes(val);
      } else if (key === "severity_floor") {
        current.severityFloor = stripQuotes(val);
      } else if (key !== "paths" && key !== "entrypoints" && key !== "one_way_unlock" && key !== "description" && key !== "audit_ttl" && key !== "change_budget" && key !== "ledger") {
        current.errors.push(`unknown field "${key}" at line ${lineNo}`);
      }
      continue;
    }

    if (activeField === "paths") {
      const item = LIST_ITEM_RE.exec(line)?.[1];
      if (item !== undefined) {
        current.paths.push(stripQuotes(item));
        continue;
      }
    }

    if (activeField === "entrypoints") {
      const item = LIST_ITEM_RE.exec(line)?.[1];
      if (item !== undefined) {
        current.entrypoints.push(stripQuotes(item));
        continue;
      }
    }

    if (activeField === "one_way_unlock") {
      const subKey = SUB_KEY_RE.exec(line);
      if (subKey) {
        const [, action, inline = ""] = subKey;
        activeUnlockAction = action!;
        current.unlockActions[activeUnlockAction] = inline.trim() === "[]" ? [] : [];
        continue;
      }
      const subItem = SUB_LIST_ITEM_RE.exec(line)?.[1];
      if (subItem !== undefined && activeUnlockAction) {
        current.unlockActions[activeUnlockAction]!.push(stripQuotes(subItem));
        continue;
      }
    }

    current.errors.push(`unparsed line ${lineNo}: "${line.trim()}"`);
  }

  return { surfaces, errors };
}

function collectFilesMatchingGlob(root: string, pattern: string): string[] {
  const glob = new Bun.Glob(pattern);
  const matches: string[] = [];
  for (const match of glob.scanSync({ cwd: root, dot: true, onlyFiles: true })) {
    matches.push(match);
    if (matches.length >= 1) break;
  }
  return matches;
}

interface DeclaredDoor {
  readonly id: string;
  readonly exposure: string;
  readonly file: string;
}

function extractBalancedObjects(src: string, markerRe: RegExp): string[] {
  const blocks: string[] = [];
  for (const match of src.matchAll(markerRe)) {
    const start = match.index + match[0].length - 1;
    let depth = 0;
    let inString: string | null = null;
    let escaped = false;
    for (let i = start; i < src.length; i += 1) {
      const ch = src[i]!;
      if (inString !== null) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === inString) inString = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        inString = ch;
        continue;
      }
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          blocks.push(src.slice(start + 1, i));
          break;
        }
      }
    }
  }
  return blocks;
}

function collectDeclaredPragmaDoors(root: string): DeclaredDoor[] {
  const appsDir = join(root, "apps");
  const doors: DeclaredDoor[] = [];
  for (const entry of readdirSync(appsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pragmaPath = join(appsDir, entry.name, "pragma.ts");
    if (!existsSync(pragmaPath)) continue;
    const rel = `apps/${entry.name}/pragma.ts`;
    const src = readFileSync(pragmaPath, "utf8");
    for (const block of extractBalancedObjects(src, /defineDoor\s*\(\s*\{/g)) {
      const id = /door:\s*["'](srn:door:[^"']+)["']/.exec(block)?.[1];
      if (!id) continue;
      const exposure = /exposure:\s*["']([^"']+)["']/.exec(block)?.[1] ?? "binding";
      doors.push({ id, exposure, file: rel });
    }
  }
  return doors;
}

export function checkSurfacesAndReview(root = ROOT): { readonly ok: boolean; readonly summary: string; readonly errors: readonly string[] } {
  const errors: string[] = [];

  if (!existsSync(REGISTRY_PATH)) {
    errors.push("missing .claude/surfaces.yml");
  }
  if (!existsSync(REVIEW_PATH)) {
    errors.push("missing REVIEW.md");
  }
  if (!existsSync(GATES_POLICY_PATH)) {
    errors.push("missing gates.yaml");
  }
  if (!existsSync(GATES_PACK_PATH)) {
    errors.push("missing checks/open-gbr-governance.yaml");
  }

  if (errors.length > 0) {
    return { ok: false, summary: "", errors };
  }

  const parsed = parseSurfacesRegistry(readFileSync(REGISTRY_PATH, "utf8"));
  errors.push(...parsed.errors);

  if (parsed.surfaces.length === 0) {
    errors.push(".claude/surfaces.yml declares zero surfaces");
  }

  const declaredDoors = collectDeclaredPragmaDoors(root);
  const declaredDoorIds = new Set(declaredDoors.map((d) => d.id));
  const claimedDoors = new Map<string, string>();
  let totalPaths = 0;

  for (const surface of parsed.surfaces) {
    for (const err of surface.errors) {
      errors.push(`${surface.name}: ${err}`);
    }
    if (surface.paths.length === 0) {
      errors.push(`${surface.name}: paths must be non-empty`);
    }
    if (surface.severityFloor !== undefined && !VALID_SEVERITIES.has(surface.severityFloor)) {
      errors.push(`${surface.name}: invalid severity_floor "${surface.severityFloor}"`);
    }

    for (const glob of surface.paths) {
      totalPaths += 1;
      const hits = collectFilesMatchingGlob(root, glob);
      if (hits.length === 0) {
        errors.push(`${surface.name}: path glob "${glob}" matches zero files`);
      }
    }

    const taxonomyRel = surface.classTaxonomy ?? `thoughts/vocabulary/${surface.name}.md`;
    if (taxonomyRel.startsWith("thoughts/")) {
      errors.push(`${surface.name}: class_taxonomy "${taxonomyRel}" must live under docs/dev/surfaces/ in this public repo`);
    } else {
      const taxonomyAbs = join(root, taxonomyRel);
      if (!existsSync(taxonomyAbs) || !statSync(taxonomyAbs).isFile()) {
        errors.push(`${surface.name}: class_taxonomy "${taxonomyRel}" does not exist`);
      } else {
        const text = readFileSync(taxonomyAbs, "utf8");
        const headings = text.match(CLASS_HEADING_RE) ?? [];
        if (headings.length === 0) {
          errors.push(`${surface.name}: class_taxonomy "${taxonomyRel}" has no "## <ID>: <Name>" defect classes`);
        }
        for (const marker of ["**Shape:**", "**Why it kills:**", "**Fingerprint:**", "**Typical severity:**", "**Check mode:**"]) {
          if (!text.includes(marker)) {
            errors.push(`${surface.name}: class_taxonomy "${taxonomyRel}" is missing required field ${marker}`);
          }
        }
      }
    }

    for (const doorId of surface.entrypoints) {
      if (!declaredDoorIds.has(doorId)) {
        errors.push(`${surface.name}: entrypoint "${doorId}" does not match any declared Pragma door`);
      }
      const existingOwner = claimedDoors.get(doorId);
      if (existingOwner !== undefined) {
        errors.push(`${surface.name}: entrypoint "${doorId}" already claimed by "${existingOwner}"`);
      } else {
        claimedDoors.set(doorId, surface.name);
      }
    }
  }

  for (const door of declaredDoors) {
    if ((door.exposure === "public" || door.exposure === "webhook") && !claimedDoors.has(door.id)) {
      errors.push(`unregistered ${door.exposure} door "${door.id}" (${door.file}) must be claimed in .claude/surfaces.yml entrypoints:`);
    }
  }

  const reviewText = readFileSync(REVIEW_PATH, "utf8");
  const beginIdx = reviewText.indexOf("<!-- socrates-review:begin -->");
  const endIdx = reviewText.indexOf("<!-- socrates-review:end -->");
  if (beginIdx === -1 || endIdx === -1 || endIdx <= beginIdx) {
    errors.push("REVIEW.md must contain a populated <!-- socrates-review:begin --> ... <!-- socrates-review:end --> block");
  } else {
    const inner = reviewText.slice(beginIdx + "<!-- socrates-review:begin -->".length, endIdx).trim();
    if (inner.length === 0) {
      errors.push("REVIEW.md socrates-review block is empty");
    }
  }

  const summary = `  OK: ${parsed.surfaces.length} surfaces, ${totalPaths} path globs, ${claimedDoors.size} external doors claimed, REVIEW.md & gates.yaml present`;
  return { ok: errors.length === 0, summary, errors };
}

if (import.meta.main) {
  const result = checkSurfacesAndReview(ROOT);
  if (!result.ok) {
    for (const err of result.errors) {
      console.error(`  FAIL: ${err}`);
    }
    process.exit(1);
  }
  console.log(result.summary);
}
