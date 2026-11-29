// Fetch Freesound sources into the gitignored cache assets/downloads/audio/.
// Original WAVs need a browser login the shell cannot use, so we take the public
// HQ preview (44.1 kHz stereo mp3) — see design 2026-11-29-audio-design.md.
// Verifies each page's licence and writes the fetched fields back into the manifest.
// Usage: node tools/audio/fetch.mjs [--check]   (--check = verify only, no downloads)
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const MANIFEST = path.join(ROOT, "tools", "audio", "manifest.json");
const OUT = path.join(ROOT, "assets", "downloads", "audio");

const UA = { "User-Agent": "DailyDriverRacing (private game project; Freesound preview fetch)" };
const ua = () => ({ headers: UA, signal: AbortSignal.timeout(30000) });

async function fetchPage(page) {
  const res = await fetch(page, { ...ua(), redirect: "follow" });
  if (!res.ok) throw new Error(`page HTTP ${res.status} for ${page}`);
  return res.text();
}

function parsePage(html) {
  // Read the licence from the Creative Commons link on the page (text varies by version).
  const cc = html.match(/creativecommons\.org\/(publicdomain\/zero|licenses\/[a-z-]+)\//)?.[1] ?? "";
  const lic = cc === "publicdomain/zero" ? "CC0" : cc === "licenses/by" ? "CC-BY" : "other";
  const prev = html.match(/https:\/\/cdn\.freesound\.org\/previews\/[^"]+-hq\.mp3/)?.[0] ?? null;
  const dur = html.match(/Duration\s*<\/[^>]+>\s*([\d:.]+)/)?.[1] ?? html.match(/"duration":\s*([\d.]+)/)?.[1] ?? "?";
  return { lic, prev, dur };
}

function probe(file) {
  // ffprobe from the npm ffmpeg-static package (sibling binary is ffmpeg only; use ffmpeg -i)
  try {
    const out = execFileSync(process.env.FFMPEG || "ffmpeg", ["-hide_banner", "-i", file], { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] });
    return out;
  } catch (e) {
    return String(e.stderr ?? e);
  }
}

async function main() {
  const mf = JSON.parse(await readFile(MANIFEST, "utf8"));
  await mkdir(OUT, { recursive: true });
  const rows = [];
  for (const e of mf.entries) {
   try {
    const file = path.join(OUT, `${e.id}.mp3`);
    const htmlFile = path.join(OUT, `${e.id}.page.html`);
    let html;
    try {
      html = await readFile(htmlFile, "utf8");
    } catch {
      html = await fetchPage(e.page);
      writeFileSync(htmlFile, html);
    }
    const { lic, prev, dur } = parsePage(html);
    e.license_verified = lic;
    e.preview = prev;
    e.duration = String(dur);
    e.file = null;
    let ok = lic === "CC0" || lic === "CC-BY";
    if (prev) {
      try {
        await readFile(file); // cached
        e.file = path.relative(ROOT, file);
      } catch {
        const res = await fetch(prev, ua());
        if (!res.ok) throw new Error(`preview HTTP ${res.status} for ${e.id}`);
        writeFileSync(file, Buffer.from(await res.arrayBuffer()));
        e.file = path.relative(ROOT, file);
      }
      const head = probe(e.file);
      e.sample = /Audio: .*, (\d+) Hz/.exec(head)?.[1] ?? "?";
      ok = ok && (e.sample === "44100" || e.sample === "48000"); // build.mjs resamples to 44.1 kHz
    } else ok = false;
    rows.push(`${e.id}\t${lic}\t${dur}\t${e.sample ?? "?"}\t${e.purpose.join(",")}\t${ok ? "OK" : "CHECK"}`);
   } catch (err) {
    rows.push(`${e.id}\terror\t-\t-\t${e.purpose.join(",")}\tCHECK ${String(err).slice(0, 80)}`);
   }
    await new Promise((r) => setTimeout(r, 350)); // polite pacing
  }
  await writeFile(MANIFEST, JSON.stringify(mf, null, 2) + "\n");
  console.log("id\tlicense\tduration\tsamplerate\tpurpose\tstatus");
  console.log(rows.join("\n"));
  const bad = rows.filter((r) => r.includes("\tCHECK"));
  if (bad.length) {
    console.error(`${bad.length} source(s) need attention`);
    process.exit(1);
  }
  console.log(`all ${rows.length} sources OK (licence + 44100 Hz)`);
}

main().catch((e) => {
  console.error(String(e));
  process.exit(1);
});
