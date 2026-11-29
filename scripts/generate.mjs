// Builds the profile's yearly contribution heatmaps, stats and language cards
// from the GitHub GraphQL API, and refreshes the heatmap block in README.md.
// No dependencies: Node 20+ (global fetch). Run with GITHUB_TOKEN set.
import { mkdir, readFile, writeFile } from "node:fs/promises";

const LOGIN = process.env.PROFILE_LOGIN || "olgunozoktas";
const TOKEN = process.env.GITHUB_TOKEN;
const OUT = "assets";
const MOCK = process.env.MOCK_DATA; // path to a JSON fixture, for local testing

const THEMES = {
  dark: {
    bg: "#0d1117", border: "#30363d", text: "#e6edf3", muted: "#8b949e", accent: "#58a6ff",
    levels: ["#161b22", "#0e4429", "#006d32", "#26a641", "#39d353"],
  },
  light: {
    bg: "#ffffff", border: "#d0d7de", text: "#1f2328", muted: "#59636e", accent: "#0969da",
    levels: ["#ebedf0", "#9be9a8", "#40c463", "#30a14e", "#216e39"],
  },
};
const LEVEL = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FONT = `font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"`;

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmt = (n) => n.toLocaleString("en-US");

async function gql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${TOKEN}`, "Content-Type": "application/json", "User-Agent": LOGIN },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  return json.data;
}

async function loadData() {
  if (MOCK) return JSON.parse(await readFile(MOCK, "utf8"));
  const base = await gql(
    `query($login:String!){ user(login:$login){
      createdAt followers{totalCount}
      contributionsCollection{ contributionYears }
      repositories(first:100, ownerAffiliations:OWNER, isFork:false, privacy:PUBLIC){
        totalCount
        nodes{ stargazerCount forkCount
          languages(first:10, orderBy:{field:SIZE, direction:DESC}){ edges{ size node{ name color } } } }
      } } }`,
    { login: LOGIN },
  );
  const user = base.user;
  const years = {};
  for (const y of user.contributionsCollection.contributionYears) {
    const d = await gql(
      `query($login:String!,$from:DateTime!,$to:DateTime!){ user(login:$login){
        contributionsCollection(from:$from,to:$to){
          contributionCalendar{ totalContributions
            weeks{ contributionDays{ date contributionCount contributionLevel weekday } } } } } }`,
      { login: LOGIN, from: `${y}-01-01T00:00:00Z`, to: `${y}-12-31T23:59:59Z` },
    );
    years[y] = d.user.contributionsCollection.contributionCalendar;
  }
  return { user, years };
}

function heatmapSvg(year, cal, t) {
  const cell = 11, gap = 3, step = cell + gap;
  const left = 32, top = 46;
  const weeks = cal.weeks;
  const width = left + weeks.length * step + 14;
  const height = top + 7 * step + 34;
  const out = [];
  let lastMonth = -1;
  weeks.forEach((w, i) => {
    const first = w.contributionDays.find((d) => d.date.endsWith("-01") && d.date.startsWith(String(year)));
    if (first && i < weeks.length - 1) {
      const m = Number(first.date.slice(5, 7)) - 1;
      if (m !== lastMonth) {
        lastMonth = m;
        out.push(`<text x="${left + i * step}" y="${top - 8}" fill="${t.muted}" font-size="10">${MONTHS[m]}</text>`);
      }
    }
    for (const d of w.contributionDays) {
      const lvl = LEVEL[d.contributionLevel] ?? 0;
      out.push(
        `<rect x="${left + i * step}" y="${top + d.weekday * step}" width="${cell}" height="${cell}" rx="2" fill="${t.levels[lvl]}"><title>${d.date}: ${d.contributionCount} contribution${d.contributionCount === 1 ? "" : "s"}</title></rect>`,
      );
    }
  });
  const days = ["", "Mon", "", "Wed", "", "Fri", ""];
  days.forEach((d, i) => d && out.push(`<text x="0" y="${top + i * step + 9}" fill="${t.muted}" font-size="9">${d}</text>`));
  // legend
  const lx = width - 14 - 5 * step - 62;
  const ly = top + 7 * step + 12;
  out.push(`<text x="${lx}" y="${ly + 9}" fill="${t.muted}" font-size="10">Less</text>`);
  t.levels.forEach((c, i) => out.push(`<rect x="${lx + 28 + i * step}" y="${ly}" width="${cell}" height="${cell}" rx="2" fill="${c}"/>`));
  out.push(`<text x="${lx + 32 + 5 * step}" y="${ly + 9}" fill="${t.muted}" font-size="10">More</text>`);
  const best = Math.max(0, ...weeks.flatMap((w) => w.contributionDays.map((d) => d.contributionCount)));
  const active = weeks.flatMap((w) => w.contributionDays).filter((d) => d.contributionCount > 0).length;
  out.push(`<text x="${left}" y="${ly + 9}" fill="${t.muted}" font-size="10">${active} active days · best day ${best}</text>`);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${FONT}>
<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="8" fill="${t.bg}" stroke="${t.border}"/>
<text x="${left}" y="22" fill="${t.text}" font-size="14" font-weight="600">${year}</text>
<text x="${width - 14}" y="22" fill="${t.accent}" font-size="12" font-weight="600" text-anchor="end">${fmt(cal.totalContributions)} contributions</text>
<g transform="translate(0,0)">${out.join("")}</g>
</svg>`;
}

function streaks(years) {
  const days = Object.keys(years).sort()
    .flatMap((y) => years[y].weeks.flatMap((w) => w.contributionDays))
    .filter((d, i, a) => a.findIndex((x) => x.date === d.date) === i)
    .sort((a, b) => a.date.localeCompare(b.date));
  const today = new Date().toISOString().slice(0, 10);
  const past = days.filter((d) => d.date <= today);
  let longest = 0, run = 0;
  for (const d of past) { run = d.contributionCount > 0 ? run + 1 : 0; longest = Math.max(longest, run); }
  let current = 0;
  let i = past.length - 1;
  if (i >= 0 && past[i].contributionCount === 0) i--; // today not done yet
  for (; i >= 0 && past[i].contributionCount > 0; i--) current++;
  const best = past.reduce((m, d) => (d.contributionCount > m.contributionCount ? d : m), { contributionCount: 0, date: "" });
  return { current, longest, best };
}

function statsSvg(data, t) {
  const { user, years } = data;
  const ys = Object.keys(years).sort();
  const total = ys.reduce((s, y) => s + years[y].totalContributions, 0);
  const thisYear = years[ys[ys.length - 1]]?.totalContributions ?? 0;
  const stars = user.repositories.nodes.reduce((s, r) => s + r.stargazerCount, 0);
  const st = streaks(years);
  const items = [
    [fmt(total), "Total contributions", `since ${ys[0]}`],
    [fmt(thisYear), `Contributions in ${ys[ys.length - 1]}`, ""],
    [`${st.current}`, "Current streak", "days"],
    [`${st.longest}`, "Longest streak", "days"],
    [fmt(user.repositories.totalCount), "Public repositories", "owned, not forks"],
    [fmt(stars), "Stars earned", ""],
  ];
  const w = 840, h = 150, colW = (w - 40) / items.length;
  const cells = items.map(([v, label, sub], i) => {
    const x = 20 + i * colW + colW / 2;
    return `<text x="${x}" y="68" fill="${i < 2 ? t.accent : t.text}" font-size="28" font-weight="700" text-anchor="middle">${esc(v)}</text>
<text x="${x}" y="94" fill="${t.text}" font-size="12" text-anchor="middle">${esc(label)}</text>
<text x="${x}" y="112" fill="${t.muted}" font-size="10" text-anchor="middle">${esc(sub)}</text>`;
  });
  const sep = items.slice(1).map((_, i) => `<line x1="${20 + (i + 1) * colW}" y1="44" x2="${20 + (i + 1) * colW}" y2="116" stroke="${t.border}"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" ${FONT}>
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="8" fill="${t.bg}" stroke="${t.border}"/>
<text x="20" y="26" fill="${t.text}" font-size="14" font-weight="600">GitHub at a glance</text>
<text x="${w - 20}" y="26" fill="${t.muted}" font-size="10" text-anchor="end">best day: ${st.best.contributionCount} on ${st.best.date} · updated ${new Date().toISOString().slice(0, 10)}</text>
${sep.join("")}${cells.join("")}
</svg>`;
}

function yearsSvg(data, t) {
  const ys = Object.keys(data.years).sort();
  const vals = ys.map((y) => data.years[y].totalContributions);
  const max = Math.max(1, ...vals);
  const w = 840, h = 190, left = 20, bottom = 160, plotH = 100;
  const bw = Math.min(48, (w - 40) / ys.length - 10);
  const slot = (w - 40) / ys.length;
  const bars = ys.map((y, i) => {
    const bh = Math.max(2, (vals[i] / max) * plotH);
    const x = left + i * slot + (slot - bw) / 2;
    return `<rect x="${x}" y="${bottom - bh}" width="${bw}" height="${bh}" rx="3" fill="${t.levels[3]}"><title>${y}: ${fmt(vals[i])}</title></rect>
<text x="${x + bw / 2}" y="${bottom - bh - 6}" fill="${t.text}" font-size="10" text-anchor="middle">${fmt(vals[i])}</text>
<text x="${x + bw / 2}" y="${bottom + 16}" fill="${t.muted}" font-size="10" text-anchor="middle">${y}</text>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" ${FONT}>
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="8" fill="${t.bg}" stroke="${t.border}"/>
<text x="20" y="26" fill="${t.text}" font-size="14" font-weight="600">Contributions per year</text>
<line x1="20" y1="${bottom}" x2="${w - 20}" y2="${bottom}" stroke="${t.border}"/>
${bars.join("")}
</svg>`;
}

function languagesSvg(data, t) {
  const totals = {};
  for (const r of data.user.repositories.nodes)
    for (const e of r.languages.edges) {
      const k = e.node.name;
      totals[k] = totals[k] || { size: 0, color: e.node.color || t.muted };
      totals[k].size += e.size;
    }
  const sorted = Object.entries(totals).sort((a, b) => b[1].size - a[1].size);
  const top = sorted.slice(0, 8);
  const rest = sorted.slice(8).reduce((s, [, v]) => s + v.size, 0);
  if (rest) top.push(["Other", { size: rest, color: t.muted }]);
  const sum = top.reduce((s, [, v]) => s + v.size, 0) || 1;
  const w = 840, barW = w - 40;
  let x = 20;
  const segs = top.map(([, v]) => {
    const sw = (v.size / sum) * barW;
    const r = `<rect x="${x}" y="44" width="${Math.max(sw, 0)}" height="10" fill="${v.color}"/>`;
    x += sw;
    return r;
  });
  const cols = 3, colW = barW / cols;
  const legend = top.map(([name, v], i) => {
    const lx = 20 + (i % cols) * colW, ly = 82 + Math.floor(i / cols) * 22;
    return `<circle cx="${lx + 5}" cy="${ly - 4}" r="5" fill="${v.color}"/>
<text x="${lx + 16}" y="${ly}" fill="${t.text}" font-size="12">${esc(name)}</text>
<text x="${lx + colW - 20}" y="${ly}" fill="${t.muted}" font-size="12" text-anchor="end">${((v.size / sum) * 100).toFixed(1)}%</text>`;
  });
  const h = 82 + Math.ceil(top.length / cols) * 22 + 6;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" ${FONT}>
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="8" fill="${t.bg}" stroke="${t.border}"/>
<text x="20" y="28" fill="${t.text}" font-size="14" font-weight="600">Languages across my public repositories</text>
<clipPath id="c"><rect x="20" y="44" width="${barW}" height="10" rx="5"/></clipPath>
<g clip-path="url(#c)">${segs.join("")}</g>
${legend.join("")}
</svg>`;
}

function picture(name, alt) {
  return `<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./${OUT}/${name}-dark.svg" />
  <img src="./${OUT}/${name}-light.svg" alt="${alt}" width="100%" />
</picture>`;
}

// ---------- Hero banner and product cards ----------
// Edit these to change what the hero and product cards say.
const PRODUCTS = [
  { slug: "mainapp", name: "Main App", domain: "main.app", emoji: "🧭", color: "#f97316", metric: "3,447 apps", tag: "BUILDING NOW", wide: true,
    lines: ["Find the right app for your problem — apps, browser extensions and website templates in one place.", "Compare 3,447 apps across 21 categories and install in one click. HTMLPick templates now live here too."] },
  { slug: "findutils", name: "FindUtils", domain: "findutils.com", emoji: "⚡", color: "#2f81f7", metric: "463 tools",
    lines: ["Browser tools, one job each.", "REST API and MCP server included."] },
  { slug: "emojifavicons", name: "EmojiFavicons", domain: "emojifavicons.com", emoji: "🎯", color: "#e3a008", metric: "3,773 emojis",
    lines: ["Any emoji as a favicon from one <link> tag.", "Plus badges, OG images, cursors and an SDK."] },
  { slug: "datavisitors", name: "DataVisitors", domain: "datavisitors.com", emoji: "📊", color: "#a371f7", metric: "Waitlist open",
    lines: ["Analytics for websites, apps and servers.", "Cohorts, funnels and AI explanations."] },
  { slug: "portfolio", name: "Olgun Özoktaş", domain: "olgunozoktas.com", emoji: "🌐", color: "#3fb950", metric: "AI assistant",
    lines: ["Portfolio, projects and experience.", "Ask the assistant anything about my work."] },
];

const MONO = `font-family="ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,monospace"`;

function heroSvg(data, t, dark) {
  const ys = Object.keys(data.years).sort();
  const total = ys.reduce((s, y) => s + data.years[y].totalContributions, 0);
  const repos = data.user.repositories.totalCount;
  const w = 880, h = 330;
  const bg2 = dark ? "#161b22" : "#f6f8fa";
  const chips = ["Laravel", "Livewire", "React", "TypeScript", "Go", "Cloudflare Workers"];
  let cx = 40, cy = 222;
  const chipEls = chips.map((c) => {
    const cw = c.length * 7 + 22;
    if (cx + cw > 440) { cx = 40; cy += 32; }
    const el = `<rect x="${cx}" y="${cy}" width="${cw}" height="24" rx="12" fill="${dark ? "#21262d" : "#ffffff"}" stroke="${t.border}"/><text x="${cx + cw / 2}" y="${cy + 16}" fill="${t.text}" font-size="11.5" text-anchor="middle">${esc(c)}</text>`;
    cx += cw + 8;
    return el;
  });
  // terminal
  const tx = 470, ty = 34, tw = 380, th = 262;
  const term = [
    ["$ whoami", t.accent],
    ["senior engineer · team lead · ph.d. candidate", t.text],
    ["$ ls ~/products", t.accent],
    ...PRODUCTS.slice(0, 4).map((p) => [`${p.domain.padEnd(19, " ")}${p.metric}`, t.text]),
    ["$ git log --since=2016 --oneline | wc -l", t.accent],
    [`${fmt(total)} contributions · ${repos} public repos`, t.levels[4] === "#39d353" ? "#3fb950" : "#1a7f37"],
  ];
  const lineEls = term.map(([s, c], i) => {
    const y = ty + 58 + i * 20;
    const begin = (0.4 + i * 0.45).toFixed(2);
    return `<text x="${tx + 18}" y="${y}" fill="${c}" font-size="12.5" ${MONO} xml:space="preserve" opacity="0">${esc(s)}<animate attributeName="opacity" from="0" to="1" begin="${begin}s" dur="0.25s" fill="freeze"/></text>`;
  });
  const cursorY = ty + 58 + term.length * 20 - 11;
  const cursorBegin = (0.4 + term.length * 0.45).toFixed(2);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" ${FONT}>
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${t.bg}"/><stop offset="1" stop-color="${bg2}"/></linearGradient>
  <radialGradient id="glow" cx="0.18" cy="0.2" r="0.6"><stop offset="0" stop-color="${t.accent}" stop-opacity="${dark ? 0.22 : 0.12}"/><stop offset="1" stop-color="${t.accent}" stop-opacity="0"/></radialGradient>
  <pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="${t.border}" opacity="0.6"/></pattern>
  <linearGradient id="name" x1="0" x2="1"><stop offset="0" stop-color="${t.text}"/><stop offset="1" stop-color="${t.accent}"/></linearGradient>
</defs>
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="14" fill="url(#bg)" stroke="${t.border}"/>
<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="14" fill="url(#dots)"/>
<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="14" fill="url(#glow)"/>
<text x="40" y="72" fill="${t.muted}" font-size="13" ${MONO} letter-spacing="2">HI, I'M</text>
<text x="40" y="116" fill="url(#name)" font-size="40" font-weight="800">Olgun Özoktaş</text>
<text x="40" y="150" fill="${t.text}" font-size="17" font-weight="600">Senior Software Engineer &amp; Team Lead</text>
<text x="40" y="180" fill="${t.muted}" font-size="14">I build products that do one job well —</text>
<text x="40" y="200" fill="${t.muted}" font-size="14">8+ years shipping systems for 30,000+ users.</text>
${chipEls.join("")}
<circle cx="46" cy="${h - 26}" r="4" fill="#3fb950"><animate attributeName="opacity" values="1;0.3;1" dur="2s" repeatCount="indefinite"/></circle>
<text x="58" y="${h - 22}" fill="${t.muted}" font-size="12">Northern Cyprus Turkcell · building main.app · Istanbul</text>
<rect x="${tx}" y="${ty}" width="${tw}" height="${th}" rx="10" fill="${dark ? "#010409" : "#ffffff"}" stroke="${t.border}"/>
<circle cx="${tx + 18}" cy="${ty + 18}" r="5" fill="#ff5f57"/><circle cx="${tx + 34}" cy="${ty + 18}" r="5" fill="#febc2e"/><circle cx="${tx + 50}" cy="${ty + 18}" r="5" fill="#28c840"/>
<text x="${tx + tw / 2}" y="${ty + 22}" fill="${t.muted}" font-size="11" text-anchor="middle" ${MONO}>olgun@github: ~</text>
<line x1="${tx}" y1="${ty + 34}" x2="${tx + tw}" y2="${ty + 34}" stroke="${t.border}"/>
${lineEls.join("\n")}
<rect x="${tx + 18}" y="${cursorY}" width="8" height="14" fill="${t.accent}" opacity="0"><animate attributeName="opacity" values="0;1;0" dur="1s" begin="${cursorBegin}s" repeatCount="indefinite"/></rect>
</svg>`;
}

function cardSvg(p, t, dark) {
  const w = p.wide ? 880 : 430, h = 130;
  const tagW = p.tag ? p.tag.length * 6.6 + 16 : 0;
  const mW = p.metric.length * 7 + 20;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" ${FONT}>
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.color}" stop-opacity="${dark ? 0.16 : 0.1}"/><stop offset="0.6" stop-color="${p.color}" stop-opacity="0"/></linearGradient></defs>
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="12" fill="${t.bg}" stroke="${t.border}"/>
<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="12" fill="url(#g)"/>
<rect x="0.5" y="18" width="3" height="${h - 36}" rx="1.5" fill="${p.color}"/>
<circle cx="44" cy="44" r="22" fill="${p.color}" fill-opacity="${dark ? 0.18 : 0.14}"/>
<text x="44" y="52" font-size="22" text-anchor="middle">${p.emoji}</text>
<text x="78" y="41" fill="${t.text}" font-size="17" font-weight="700">${esc(p.name)}</text>
<text x="78" y="60" fill="${t.muted}" font-size="12" ${MONO}>${esc(p.domain)} ↗</text>
${p.tag ? `<rect x="${w - 18 - tagW}" y="20" width="${tagW}" height="20" rx="10" fill="${p.color}"/><text x="${w - 18 - tagW / 2}" y="34" fill="#ffffff" font-size="10" font-weight="700" text-anchor="middle" letter-spacing="0.5">${esc(p.tag)}</text>` :
  `<rect x="${w - 18 - mW}" y="20" width="${mW}" height="20" rx="10" fill="none" stroke="${p.color}"/><text x="${w - 18 - mW / 2}" y="34" fill="${p.color}" font-size="11" font-weight="600" text-anchor="middle">${esc(p.metric)}</text>`}
<text x="24" y="94" fill="${t.text}" font-size="13">${esc(p.lines[0])}</text>
<text x="24" y="113" fill="${t.muted}" font-size="12.5">${esc(p.lines[1])}</text>
</svg>`;
}

// ---------- Tech stack card ----------
const STACK = [
  ["AI & agents", "#d97757", [["Claude", "#d97757"], ["Claude Code", "#d97757"], ["Codex", "#10a37f"], ["Gemini", "#8e75b2"], ["Antigravity", "#4285f4"], ["Grok", "#9ca3af"], ["GitHub Copilot", "#6e7681"], ["Cursor", "#9ca3af"], ["MCP", "#58a6ff"]]],
  ["Backend", "#ff2d20", [["PHP", "#777bb4"], ["Laravel", "#ff2d20"], ["Livewire", "#fb70a9"], ["Go", "#00add8"], ["Node.js", "#5fa04e"], ["Python", "#3776ab"], ["FastAPI", "#009688"]]],
  ["Frontend", "#61dafb", [["React", "#61dafb"], ["TypeScript", "#3178c6"], ["Astro", "#bc52ee"], ["Next.js", "#9ca3af"], ["Inertia", "#9553e9"], ["Alpine.js", "#8bc0d0"], ["Tailwind CSS", "#06b6d4"]]],
  ["Data", "#336791", [["MySQL", "#4479a1"], ["PostgreSQL", "#336791"], ["Oracle SQL", "#f80000"], ["SQLite", "#0f80cc"], ["Redis", "#dc382d"], ["Vector DBs", "#a371f7"]]],
  ["Infra & ops", "#f38020", [["Cloudflare Workers", "#f38020"], ["Docker", "#2496ed"], ["Linux", "#fcc624"], ["Red Hat", "#ee0000"], ["Nginx", "#009639"], ["Grafana", "#f46800"], ["GitLab", "#fc6d26"]]],
];

function stackSvg(t, dark) {
  const w = 880, padX = 28, labelW = 150, chipH = 26, gapX = 8, gapY = 10, rowGap = 18;
  const chipBg = dark ? "#161b22" : "#f6f8fa";
  let y = 64;
  const rows = STACK.map(([label, color, items], ri) => {
    const out = [];
    let x = padX + labelW, rowTop = y;
    for (const [name, c] of items) {
      const cw = name.length * 7.1 + 34;
      if (x + cw > w - padX) { x = padX + labelW; y += chipH + gapY; }
      out.push(`<rect x="${x}" y="${y}" width="${cw}" height="${chipH}" rx="13" fill="${chipBg}" stroke="${t.border}"/>` +
        `<circle cx="${x + 14}" cy="${y + chipH / 2}" r="4" fill="${c}"/>` +
        `<text x="${x + 24}" y="${y + 17}" fill="${t.text}" font-size="12.5">${esc(name)}</text>`);
      x += cw + gapX;
    }
    const rowH = y + chipH - rowTop;
    const head = `<rect x="${padX}" y="${rowTop + rowH / 2 - 9}" width="3" height="18" rx="1.5" fill="${color}"/>` +
      `<text x="${padX + 14}" y="${rowTop + rowH / 2 + 5}" fill="${t.text}" font-size="13.5" font-weight="700">${esc(label)}</text>`;
    const sep = ri < STACK.length - 1 ? `<line x1="${padX}" y1="${y + chipH + rowGap / 2}" x2="${w - padX}" y2="${y + chipH + rowGap / 2}" stroke="${t.border}" stroke-dasharray="2 4"/>` : "";
    y += chipH + rowGap;
    return head + out.join("") + sep;
  });
  const h = y + 8;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" ${FONT}>
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="12" fill="${t.bg}" stroke="${t.border}"/>
<text x="${padX}" y="38" fill="${t.text}" font-size="16" font-weight="700">What I build with</text>
<text x="${w - padX}" y="38" fill="${t.muted}" font-size="12" text-anchor="end">AI agents at every step · deterministic checks before every merge</text>
${rows.join("\n")}
</svg>`;
}

async function main() {
  if (!TOKEN && !MOCK) throw new Error("GITHUB_TOKEN is required");
  const data = await loadData();
  await mkdir(OUT, { recursive: true });
  const ys = Object.keys(data.years).sort().reverse();
  for (const [name, t] of Object.entries(THEMES)) {
    for (const y of ys) await writeFile(`${OUT}/heatmap-${y}-${name}.svg`, heatmapSvg(y, data.years[y], t));
    await writeFile(`${OUT}/stats-${name}.svg`, statsSvg(data, t));
    await writeFile(`${OUT}/years-${name}.svg`, yearsSvg(data, t));
    await writeFile(`${OUT}/languages-${name}.svg`, languagesSvg(data, t));
    await writeFile(`${OUT}/hero-${name}.svg`, heroSvg(data, t, name === "dark"));
    await writeFile(`${OUT}/stack-${name}.svg`, stackSvg(t, name === "dark"));
    for (const p of PRODUCTS) await writeFile(`${OUT}/card-${p.slug}-${name}.svg`, cardSvg(p, t, name === "dark"));
  }
  const pics = ys.map((y) => picture(`heatmap-${y}`, `${y} contribution heatmap`));
  const recent = pics.slice(0, 2); // this year and last year
  const older = pics.slice(2);
  let block = recent.join("\n\n");
  if (older.length)
    block += `\n\n<details>\n<summary><b>Show earlier years (${ys.at(-1)}–${ys[2]})</b></summary>\n<br/>\n\n${older.join("\n\n")}\n\n</details>`;
  block += `\n\n${picture("snake", "Contribution snake eating this year's graph")}`;
  const readme = await readFile("README.md", "utf8");
  const next = readme.replace(
    /<!-- HEATMAPS:START -->[\s\S]*?<!-- HEATMAPS:END -->/,
    `<!-- HEATMAPS:START -->\n${block}\n<!-- HEATMAPS:END -->`,
  );
  await writeFile("README.md", next);
  console.log(`Wrote ${ys.length} yearly heatmaps (${ys.at(-1)}–${ys[0]}), stats, years and languages cards.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
