#!/usr/bin/env node
/*
  Runs the engine inside index.html and filter_themer.py over the same filters, with every theme
  and every option combination, and checks the two outputs are byte-identical and that no item
  moved between Show and Hide.

    node tools/test_parity.js "path/to/a.filter" ["path/to/b.filter" ...]

  Needs Python 3 on PATH as "python" (or set PYTHON).
*/
"use strict";
const fs = require("fs"), os = require("os"), path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const data = html.match(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/)[1];
const engine = html.match(/\/\* engine:start[\s\S]*?\*\/([\s\S]*?)\/\* engine:end \*\//)[1];
const { convert, verify } = new Function("D", engine + "\nreturn {convert, verify};")(JSON.parse(data));
const D = JSON.parse(data);
// the engine runs here on its own, so also parse the whole page script, catching names it clashes with
for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
  try { new Function(m[1]); } catch (e) { console.log("PAGE SCRIPT " + e.message); process.exit(1); }
}

const files = process.argv.slice(2);
if (!files.length) { console.error("give one or more .filter files"); process.exit(2); }
const PY = process.env.PYTHON || "python";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "themer-"));
// tier D layouts the engines or verify once got wrong, run on every call
const ITEMS = '"Orb of Transmutation" "Greater Orb of Augmentation" "Regal Orb"';
const TIER_D = (size, items = ITEMS, tail = []) => ["Show # %H5 $type->currency $tier->d !currency_d",
  '\tClass == "Stackable Currency"', "\tBaseType == " + items, ...size,
  "\tSetTextColor 0 0 0 255", "\tPlayEffect White", "\tMinimapIcon 2 White Circle", 'CustomAlertSound "2currency.ogg" 300', "", ...tail].join("\n");
const TIER_E = lines => ["Show # %H3 $type->currency $tier->e !currency_e", '\tBaseType == "Lesser Jeweller\'s Orb"', ...lines, ""];
[[["\tSetFontSize 40#big"]], [["\tSetFontSize 44", "\tSetFontSize 40"]], [["\tSetFontSize 4_0"]],
 [["\tSetFontSize 1000000000000000000000"]],
 [["\tSetFontSize 40"], '"Orb of Transmutation" "Greater Orb of Transmutation"', TIER_E(["\tSetFontSize 30"])],   // no loud part
 [["\t#SetFontSize 45", "\tSetFontSize 40"]],
 [["", "\tSetFontSize 40", "\tSetFontSize 40"]],
 [["\tSetFontSize 44"], ITEMS, TIER_E(["\u0085", "\tSetFontSize 43"])],
 [["\tSetFontSize 44"], ITEMS, TIER_E(["﻿SetFontSize 43", "\u0085SetFontSize 42"])]]
  .forEach((a, n) => { const p = path.join(tmp, `edge-${n}.filter`); fs.writeFileSync(p, TIER_D(...a)); files.push(p); });
// tier D with a built-in sound instead of a custom one, and with its size after the sound line
const RAW_D = tail => ["Show # %H5 $type->currency $tier->d !currency_d", '\tClass == "Stackable Currency"',
  "\tBaseType == " + ITEMS, ...tail, "",
  "Show # %H3 $type->currency $tier->e !currency_e", '\tBaseType == "Lesser Jeweller\'s Orb"', "\tSetFontSize 40",
  'CustomAlertSound "3currency.ogg" 300', ""].join("\n");
[["\tSetFontSize 42", "\tMinimapIcon 2 White Circle", "\tPlayAlertSound 2 300"],
 ["\tMinimapIcon 2 White Circle", 'CustomAlertSound "2currency.ogg" 300', "\tSetFontSize 42"]]
  .forEach((t, n) => { const p = path.join(tmp, `edge-raw-${n}.filter`); fs.writeFileSync(p, RAW_D(t)); files.push(p); });
// a non-ASCII letter after a tier name, which JS and Python word boundaries once read differently
fs.writeFileSync(path.join(tmp, "edge-tier.filter"), ["Show # %H3 $type->currency $tier->eé !currency_e",
  '\tBaseType == "Orb of Transmutation"', "\tSetTextColor 1 2 3", ""].join("\n"));
files.push(path.join(tmp, "edge-tier.filter"));
const OPTS = [{ t0: true, split: true }, { t0: false, split: true }, { t0: true, split: false }, { t0: false, split: false }];
let failed = 0, runs = 0;

// The tier D split may only quiet things: the main rule keeps the file's own size and icon,
// and no part of it ends up bigger than the file's tier D
function splitTooLoud(before, after) {
  const block = (text, head) => {
    const ls = text.split(/\r?\n/), i = ls.findIndex(l => l.startsWith(head));
    if (i < 0) return null;
    const end = ls.findIndex((l, n) => n > i && /^(#?\s*(Show|Hide)\b|\s*$)/.test(l));
    return ls.slice(i, end < 0 ? ls.length : end);
  };
  // the last line, as the engines read it
  const val = (blk, kw) => { const l = blk && blk.filter(x => new RegExp("^[ \\t]*" + kw + "\\b").test(x)).pop(); return l ? l.trim().split(/\s+/)[1] : null; };
  const orig = block(before, "Show # %H5 $type->currency $tier->d !currency_d");
  if (!orig) return "";
  const size = +val(orig, "SetFontSize"), iconSize = val(orig, "MinimapIcon");
  const main = block(after, "Show # %H5 $type->currency $tier->d !currency_d");
  if (main && val(main, "SetFontSize") !== val(orig, "SetFontSize")) return "main tier D font " + val(main, "SetFontSize") + ", file has " + size;
  if (main && val(main, "MinimapIcon") !== iconSize) return "main tier D icon size " + val(main, "MinimapIcon") + ", file has " + iconSize;
  for (const head of ["Show # %H4 $type->currency $tier->dvariant", "Show # %H3 $type->currency $tier->dsupply"]) {
    const b = block(after, head), s = b && +val(b, "SetFontSize");
    if (b && s > size) return head.split("->").pop() + " font " + s + " above the file's " + size;
  }
  // a Greater or Perfect orb never ends up smaller than tier E's plain orbs
  const e = +val(block(before, "Show # %H3 $type->currency $tier->e !currency_e"), "SetFontSize");
  const v = block(after, "Show # %H4 $type->currency $tier->dvariant"), vs = v && +val(v, "SetFontSize");
  if (v && e && vs < Math.min(e, size)) return "dvariant font " + vs + " below tier E's " + e;
  return "";
}

for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  for (const theme of D.themes) {
    const themePath = path.join(tmp, "theme.json");
    fs.writeFileSync(themePath, JSON.stringify(theme));
    for (const o of OPTS) {
      runs++;
      const res = convert(text, theme, o);
      const out = path.join(tmp, "out.filter");
      const args = [path.join(ROOT, "filter_themer.py"), file, out, "--theme=" + themePath];
      if (!o.t0) args.push("--no-t0");
      if (!o.split) args.push("--no-split");
      const label = `${path.basename(file)} | ${theme.name} | t0=${o.t0} split=${o.split}`;
      try { execFileSync(PY, args, { stdio: "ignore" }); }
      catch (e) { failed++; console.log("CLI FAILED " + label); continue; }
      const py = fs.readFileSync(out, "utf8");
      if (py !== res.text) { failed++; console.log("DIFFERENT  " + label); continue; }
      const moved = verify(res.before, res.after, o, res.split).filter(([, d, okAdd, okRem]) => d.add > okAdd || d.rem > okRem);
      if (moved.length) { failed++; console.log("MOVED      " + label + ": " + moved.map(r => r[0]).join(", ")); continue; }
      const loud = o.split ? splitTooLoud(text, res.text) : "";
      if (loud) { failed++; console.log("SPLIT      " + label + ": " + loud); continue; }
      if (res.unmapped.length) console.log("unmapped   " + label + ": " + res.unmapped.join(" "));
    }
  }
}
// verify must notice lines the split never adds: three extra sounds and sizes, a changed main size,
// and rules added to a file the split never touched
{
  const o = { t0: true, split: true }, res = convert(TIER_D(["\tSetFontSize 40"]), D.themes[0], o);
  const extra = res.after.concat(Array(3).fill('CustomAlertSound "x.ogg" 300'), Array(3).fill("\tSetFontSize 12"));
  const resized = res.after.map(l => l === "\tSetFontSize 40" ? "\tSetFontSize 41" : l);
  const plain = convert(TIER_E(["\tSetFontSize 40"]).join("\n"), D.themes[0], o);
  const rule = ['Show # extra', '\tBaseType == "Lesser Jeweller\'s Orb"', "\tSetFontSize 45", 'CustomAlertSound "x.ogg" 300', ""];
  const unsplit = plain.after.concat(rule, rule);
  for (const [name, r, after, want] of [["extra lines", res, extra, ["Alert sounds", "Font sizes"]],
      ["main size changed", res, resized, ["Font sizes"]], ["rules added, no split", plain, unsplit, ["Active rules", "Alert sounds", "Font sizes"]]]) {
    runs++;
    const flagged = verify(r.before, after, o, r.split).filter(([, d, okAdd, okRem]) => d.add > okAdd || d.rem > okRem).map(x => x[0]);
    if (want.some(w => !flagged.includes(w))) { failed++; console.log("VERIFY     " + name + ": flagged [" + flagged.join(", ") + "], wanted " + want.join(", ")); }
  }
}
// Transmutation, Augmentation and Wisdom gain a background in active Show rules only, once, in every theme
{
  const rule = (head, extra = [], items = '"Orb of Transmutation"') => [head, "\tBaseType == " + items, "\tSetFontSize 42",
    "\tSetTextColor 220 175 132", ...extra, ""];
  const text = [...rule("Show # %D4 $type->currency->leveling $tier->magic"),
    ...rule("Show # %D4 $type->currency->leveling $tier->magic", ["\tSetBackgroundColor 1 2 3"]),
    ...rule("Hide # %H1 $type->currency $tier->supplieslow !currency_supply4"),
    ...rule("#Show # %D3 $type->currency->leveling $tier->wisdomstart"),
    ...rule("Show # %H4 $type->sockets->general $tier->e !currency_e"),   // a rune, never gains one
    // 0.10 put other items in tier E and the vendor bucket, they keep their own look
    ...rule("Show # %H3 $type->currency $tier->e !currency_e", [], '"Arcanist\'s Etcher" "Lesser Jeweller\'s Orb"'),
    ...rule("Show # %H3 $type->currency $tier->dsupply !currency_dlow", [], '"Blacksmith\'s Whetstone"'),
    ...rule("Show # %H3 $type->currency $tier->e !currency_e")].join("\n");
  fs.writeFileSync(path.join(tmp, "ground.filter"), text);
  for (const theme of D.themes) {
    runs++;
    const res = convert(text, theme, { t0: false, split: false }), out = res.after;
    const bg = out.map((l, i) => [l, i]).filter(([l]) => /^\s*#?\s*SetBackgroundColor/.test(l)).map(([, i]) => i);
    const want = ["\tSetBackgroundColor " + theme.roles.leveling_currency_magic.g, null, "\tSetBackgroundColor " + theme.roles.orb_e.g];
    const ok = res.added === 2 && bg.length === 3 && out[bg[0]] === want[0] && out[bg[2]] === want[2] &&
      out[bg[0] - 1].trim().startsWith("SetTextColor") && out[bg[2] - 1].trim().startsWith("SetTextColor");
    if (!ok) { failed++; console.log("GROUND     " + theme.name + ": added " + res.added + ", lines " + bg.map(i => out[i].trim()).join(" | ")); }
  }
  // a theme background that isn't a plain colour is never added, and a theme role set to null falls back
  // to the class role, with both engines agreeing
  // (orb_e's rule here has no background line, so only the adding path reads its g)
  const nulled = r => { r.orb_e = null; };
  for (const g of [5, "31 58 93\n\tAreaLevel > 999", '31 58 93\n\nHide\n\tBaseType == "Divine Orb"', nulled]) {
    runs++;
    const theme = JSON.parse(JSON.stringify(D.themes[0]));
    if (typeof g === "function") g(theme.roles); else theme.roles.orb_e.g = g;
    const res = convert(text, theme, { t0: false, split: false });
    const themePath = path.join(tmp, "bad.json"), out = path.join(tmp, "bad.filter");
    fs.writeFileSync(themePath, JSON.stringify(theme));
    let py = null;
    try { execFileSync(PY, [path.join(ROOT, "filter_themer.py"), path.join(tmp, "ground.filter"), out, "--theme=" + themePath, "--no-t0", "--no-split"], { stdio: "ignore" }); py = fs.readFileSync(out, "utf8"); }
    catch (e) { py = "CLI FAILED"; }
    // only the campaign rule's background is added, never orb_e's
    if (res.added !== 1 || py !== res.text) { failed++; console.log("BAD GROUND " + JSON.stringify(g) + ": added " + res.added + (py === res.text ? "" : ", engines differ")); }
  }
}
// gold piles with no background gain the theme's dark plate, the rest keep their own line
{
  const rule = (head, extra = []) => [head, "\tStackSize >= 650", '\tBaseType == "Gold"',
    "\tSetTextColor 255 255 255 255", "\tSetBorderColor 255 255 255 255", ...extra, ""];
  const text = [...rule("Show # %D6 $type->gold $tier->stack2 !gold_pilelarge"),
    ...rule("Show # %D5 $type->gold $tier->stack1lvl !gold_pilemedium"),
    ...rule("Show # %D5 $type->gold $tier->stack2lvl !gold_pilemedium", ["#\tSetBackgroundColor 1 2 3"]),
    ...rule("Show # %D7 $type->gold $tier->stack3 !gold_pilehuge", ["\tSetBackgroundColor 20 20 0 255"]),
    ...rule("Hide # %D5 $type->gold $tier->stack1 !gold_pilemedium"),
    ...rule("#Show # %D6 $type->gold $tier->stackxl1lvl !gold_pilelarge")].join("\n");
  for (const theme of D.themes) {
    runs++;
    const out = convert(text, theme, { t0: false, split: false }), a = out.after;
    const bg = a.map((l, i) => [l, i]).filter(([l]) => /^\s*#?\s*SetBackgroundColor/.test(l)).map(([, i]) => i);
    const want = ["\tSetBackgroundColor " + theme.roles.gold_large.g, "\tSetBackgroundColor " + theme.roles.gold_medium.g];
    const ok = out.added === 2 && bg.length === 4 && a[bg[0]] === want[0] && a[bg[1]] === want[1] &&
      a[bg[0] - 1].trim().startsWith("SetBorderColor") && a[bg[1] - 1].trim().startsWith("SetBorderColor") &&
      a[bg[3]] === "\tSetBackgroundColor " + theme.roles.gold_huge.g + " 255";   // the file's alpha stays
    if (!ok) { failed++; console.log("GOLD       " + theme.name + ": added " + out.added + ", lines " + bg.map(i => a[i].trim()).join(" | ")); }
  }
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${runs - failed} of ${runs} runs identical and clean`);
process.exit(failed ? 1 : 0);
