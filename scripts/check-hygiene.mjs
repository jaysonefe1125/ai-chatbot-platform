#!/usr/bin/env node
// Repo hygiene guard. Reads text only; never executes scanned files.
// Usage: node scripts/check-hygiene.mjs [dir]   (default: current dir)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, basename } from "node:path";

const root = process.argv[2] || ".";
const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".next", ".vercel", "coverage"]);
const SKIP_FILES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "check-hygiene.mjs"]);
const MAX_LINE = 1000;

// Patterns that have no business in this project's source.
const SUSPICIOUS = [
  [/\beval\s*\(/, "eval()"],
  [/new\s+Function\s*\(/, "new Function()"],
  [/child_process|\bspawn\s*\(|\bexecSync\s*\(/, "process spawning"],
  [/eth_getBlockByNumber|eth_getTransactionCount|x-payload-b64/i, "blockchain/payload loader"],
  [/global\.r\s*=\s*require|global\[['"]_[A-Za-z]+['"]\]/, "global payload hooks"],
];

const findings = [];
const add = (file, line, msg) => findings.push(`${file}${line ? ":" + line : ""}  ${msg}`);

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = relative(root, full).replaceAll("\\", "/");
    const st = statSync(full);
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(name)) walk(full);
      continue;
    }
    checkFile(full, rel);
  }
}

function checkFile(full, rel) {
  // Auto-run editor configs
  if (/(^|\/)\.vscode\//.test(rel)) add(rel, 0, ".vscode/ files must not be committed (auto-run risk)");
  if (basename(rel) === "tasks.json" && readSafe(full)?.includes("folderOpen")) add(rel, 0, "task with runOn: folderOpen");

  if (SKIP_FILES.has(basename(rel))) return;
  if (!/\.(m?js|cjs|ts|tsx|jsx|json|html|css|sh|cmd|bat|ps1|ya?ml|md)$/i.test(rel) && !/\/eslint$/.test(rel)) return;

  const text = readSafe(full);
  if (text == null) return;
  const lines = text.split("\n");
  lines.forEach((ln, i) => {
    if (ln.length > MAX_LINE) add(rel, i + 1, `line is ${ln.length} chars (> ${MAX_LINE}); hidden/minified code?`);
  });
  if (/\.(m?js|cjs|ts|tsx|jsx|html|sh|cmd|bat|ps1)$/i.test(rel) || /\/eslint$/.test(rel)) {
    lines.forEach((ln, i) => {
      for (const [re, label] of SUSPICIOUS) if (re.test(ln)) add(rel, i + 1, `suspicious: ${label}`);
    });
  }
  if (/\.(bat|cmd)$/i.test(rel) && /(^|\/)config\.bat$/i.test(rel)) add(rel, 0, "unexpected config.bat");
}

function readSafe(p) {
  try { return readFileSync(p, "utf8"); } catch { return null; }
}

walk(root);

if (findings.length) {
  console.error(`Hygiene check FAILED (${findings.length} finding${findings.length > 1 ? "s" : ""}):`);
  for (const f of findings) console.error("  - " + f);
  process.exit(1);
}
console.log("Hygiene check passed.");
