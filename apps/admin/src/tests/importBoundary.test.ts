import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Import boundary (ADR-0039, Phase 5 T121).
 *
 * The editing session store is the only writer of the direction document and
 * is mutated through `dispatchSession` / `resetSessionStore`. UI code must not
 * reach past the editor adapters and the plotting facade to those mutators,
 * nor resurrect a legacy store module. This check scans every source file
 * under `apps/admin/src` (tests excluded) and fails on a violation, so a new
 * component cannot quietly bypass the editing core.
 */

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    if (entry === "tests") continue;
    const full = join(directory, entry);
    if (statSync(full).isDirectory()) {
      files.push(...sourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

function posix(path: string): string {
  return path.replaceAll("\\", "/");
}

function importsOf(
  source: string,
): Array<{ specifier: string; names: string[] }> {
  const found: Array<{ specifier: string; names: string[] }> = [];
  const pattern = /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
  for (const match of source.matchAll(pattern)) {
    const names = match[1]
      .split(",")
      .map((part) => part.replace(/\btype\b/g, "").trim())
      .filter((part) => part.length > 0)
      .map((part) => part.split(/\s+as\s+/)[0]!.trim());
    found.push({ specifier: match[2]!, names });
  }
  const sideEffect = /import\s*["']([^"']+)["']/g;
  for (const match of source.matchAll(sideEffect)) {
    found.push({ specifier: match[1]!, names: [] });
  }
  return found;
}

const MUTATORS = new Set(["dispatchSession", "resetSessionStore"]);
const LEGACY_MODULES =
  /(?:^|\/)(?:lib\/plottingStore|detourStore|detourPreviewStore|restrictionStore|workspace\/session\/)/;
const LEGACY_LAYER_TOOLKIT = new Set(["MAP_LAYER_ORDER", "useLayerGroup"]);

describe("import boundary", () => {
  it("keeps UI off the session store mutators and legacy stores", () => {
    const violations: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const rel = posix(relative(SRC, file));
      const source = readFileSync(file, "utf8");
      const coreOrFacade =
        rel.startsWith("features/routes/workspace/editing/") ||
        rel.startsWith("features/routes/workspace/plotting/");
      for (const entry of importsOf(source)) {
        const specifier = entry.specifier;
        if (LEGACY_MODULES.test(specifier)) {
          violations.push(`${rel}: imports legacy module "${specifier}"`);
        }
        if (
          /lib\/mapLayers$/.test(specifier) &&
          entry.names.some((name) => LEGACY_LAYER_TOOLKIT.has(name))
        ) {
          violations.push(
            `${rel}: imports the deleted layer toolkit from "${specifier}"`,
          );
        }
        if (
          !coreOrFacade &&
          /workspace\/editing\/(?:sessionStore|session\/reduce)/.test(specifier)
        ) {
          violations.push(
            `${rel}: imports the session store/reducer directly ("${specifier}")`,
          );
        }
        if (!coreOrFacade && entry.names.some((name) => MUTATORS.has(name))) {
          violations.push(
            `${rel}: imports session mutator(s) ${entry.names
              .filter((name) => MUTATORS.has(name))
              .join(", ")} from "${specifier}"`,
          );
        }
      }
      if (!coreOrFacade && /useSessionStore\.setState\s*\(/.test(source)) {
        violations.push(`${rel}: writes the session store directly`);
      }
    }
    expect(violations).toEqual([]);
  });
});
