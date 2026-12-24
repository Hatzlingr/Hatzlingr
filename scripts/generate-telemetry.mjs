import fs from "node:fs";
import path from "node:path";

const USERNAME = process.env.GITHUB_USERNAME || "Hatzlingr";
const TOKEN = process.env.GITHUB_TOKEN || "";
const OUT_DIR = path.resolve(process.cwd(), "dist");

const HEADERS = {
  "User-Agent": `${USERNAME}-profile-telemetry`,
  Accept: "application/vnd.github+json",
  ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
};

const LANG_COLORS = ["#00e676", "#39ff88", "#10b981", "#34d399", "#6ee7b7"];

// Per-repo byte cap keeps a single huge repo from drowning out others.
const DEFAULT_BYTE_CAP = 120_000;

// Exclude markup, stylesheets, templates, data, and notebook formats so only
// actual programming languages appear in telemetry.
const NON_PROGRAMMING_LANGUAGES = new Set([
  "HTML",
  "CSS",
  "SCSS",
  "Sass",
  "Less",
  "Blade",
  "Jupyter Notebook",
  "Markdown",
  "JSON",
  "YAML",
  "TOML",
  "XML",
  "SVG",
  "Dockerfile",
  "Makefile",
  "Batchfile",
  "Shell",
  "PowerShell",
  "Rich Text Format",
  "Text",
]);

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { ...HEADERS, ...(options.headers || {}) },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

async function fetchOwnedRepos() {
  const repos = await fetchJson(
    `https://api.github.com/users/${encodeURIComponent(USERNAME)}/repos?per_page=100&type=owner&sort=pushed`,
  );
  return repos.filter(
    (r) =>
      !r.fork &&
      !r.archived &&
      r.size > 0 &&
      r.name.toLowerCase() !== USERNAME.toLowerCase(),
  );
}

async function fetchLanguagesForRepos(repos) {
  const totals = new Map();
  const batchSize = 6;

  for (let i = 0; i < repos.length; i += batchSize) {
    const batch = repos.slice(i, i + batchSize);
    const results = await Promise.all(
      batch.map(async (repo) => {
        try {
          return await fetchJson(repo.languages_url);
        } catch {
          return repo.language ? { [repo.language]: 10_000 } : {};
        }
      }),
    );

    for (const langMap of results) {
      for (const [lang, rawBytes] of Object.entries(langMap)) {
        if (!rawBytes || rawBytes <= 0) continue;
        if (NON_PROGRAMMING_LANGUAGES.has(lang)) continue;
        const weighted = Math.min(rawBytes, DEFAULT_BYTE_CAP);
        totals.set(lang, (totals.get(lang) || 0) + weighted);
      }
    }
  }

  return totals;
}

async function fetchYearlyCommits() {
  if (!TOKEN) return null;
  try {
    const body = JSON.stringify({
      query: `query($login: String!) {
        user(login: $login) {
          contributionsCollection {
            totalCommitContributions
          }
        }
      }`,
      variables: { login: USERNAME },
    });
    const data = await fetchJson("https://api.github.com/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    const commits =
      data?.data?.user?.contributionsCollection?.totalCommitContributions;
    return typeof commits === "number" ? commits : null;
  } catch {
    return null;
  }
}

function renderTelemetrySvg({
  repoCount,
  languageCount,
  thirdMetricLabel,
  thirdMetricValue,
  topLanguages,
  updatedDate,
}) {
  const maxPct = Math.max(...topLanguages.map((l) => l.pct), 1);

  const langRows = topLanguages
    .map((item, idx) => {
      const y = 86 + idx * 23;
      const barMaxW = 264;
      const barW = Math.max(12, Math.round((item.pct / maxPct) * barMaxW));
      const color = LANG_COLORS[idx % LANG_COLORS.length];
      const delay = (idx * 0.08).toFixed(2);
      const pctLabel = `${item.pct.toFixed(1)}%`;

      return `
      <g>
        <text x="372" y="${y}" class="lang-name">${escapeXml(item.name)}</text>
        <rect x="498" y="${y - 9}" width="${barMaxW}" height="8" rx="4" fill="#0d1b13" stroke="#123a27" stroke-width="0.8" />
        <rect x="498" y="${y - 9}" width="${barW}" height="8" rx="4" fill="${color}" class="bar-fill" style="transform-origin: 498px ${y - 5}px; animation-delay: ${delay}s;" />
        <text x="836" y="${y}" text-anchor="end" class="lang-pct">${pctLabel}</text>
      </g>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 880 204" width="880" height="204" fill="none" role="img" aria-label="GitHub Telemetry for ${escapeXml(USERNAME)}">
  <defs>
    <pattern id="grid" width="36" height="36" patternUnits="userSpaceOnUse">
      <path d="M 36 0 L 0 0 0 36" stroke="#123a27" stroke-width="0.7" stroke-opacity="0.32" />
    </pattern>
    <radialGradient id="glow" cx="84%" cy="50%" r="48%">
      <stop offset="0%" stop-color="#00e676" stop-opacity="0.12" />
      <stop offset="100%" stop-color="#050807" stop-opacity="0" />
    </radialGradient>
    <clipPath id="clip">
      <rect x="1" y="1" width="878" height="202" rx="16" />
    </clipPath>
  </defs>

  <style>
    .eyebrow {
      font: 500 11.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      fill: #00e676;
      letter-spacing: 0.08em;
    }
    .meta {
      font: 400 11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      fill: #91a99a;
    }
    .metric-label {
      font: 400 11.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      fill: #91a99a;
    }
    .metric-val {
      font: 600 24px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
      fill: #e8f5ec;
    }
    .metric-val-accent {
      font: 600 24px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
      fill: #39ff88;
    }
    .section-title {
      font: 500 11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      fill: #91a99a;
      letter-spacing: 0.08em;
    }
    .lang-name {
      font: 500 12px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      fill: #e8f5ec;
    }
    .lang-pct {
      font: 400 11.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      fill: #91a99a;
    }
    .bar-fill {
      animation: growBar 0.75s cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    @keyframes growBar {
      from { transform: scaleX(0); opacity: 0.3; }
      to { transform: scaleX(1); opacity: 1; }
    }
    @media (prefers-reduced-motion: reduce) {
      .bar-fill { animation: none; }
    }
  </style>

  <g clip-path="url(#clip)">
    <rect x="0" y="0" width="880" height="204" fill="#050807" />
    <rect x="0" y="0" width="880" height="204" fill="url(#grid)" />
    <rect x="0" y="0" width="880" height="204" fill="url(#glow)" />

    <!-- Header Row -->
    <text x="44" y="34" class="eyebrow">// GITHUB TELEMETRY</text>
    <text x="836" y="34" text-anchor="end" class="meta">Updated ${escapeXml(updatedDate)} UTC</text>
    <line x1="44" y1="46" x2="836" y2="46" stroke="#123a27" stroke-width="1" stroke-opacity="0.7" />

    <!-- Left Column: Summary Metrics -->
    <rect x="44" y="64" width="132" height="54" rx="10" fill="#0a1510" stroke="#123a27" stroke-width="1" />
    <text x="58" y="83" class="metric-label">Owned Repos</text>
    <text x="58" y="108" class="metric-val">${escapeXml(repoCount)}</text>

    <rect x="188" y="64" width="132" height="54" rx="10" fill="#0a1510" stroke="#123a27" stroke-width="1" />
    <text x="202" y="83" class="metric-label">Languages</text>
    <text x="202" y="108" class="metric-val">${escapeXml(languageCount)}</text>

    <rect x="44" y="128" width="276" height="54" rx="10" fill="#0a1510" stroke="#123a27" stroke-width="1" />
    <text x="58" y="147" class="metric-label">${escapeXml(thirdMetricLabel)}</text>
    <text x="58" y="172" class="metric-val-accent">${escapeXml(thirdMetricValue)}</text>

    <!-- Vertical Divider -->
    <line x1="346" y1="62" x2="346" y2="182" stroke="#123a27" stroke-width="1" stroke-opacity="0.75" />

    <!-- Right Column: Top Languages -->
    <text x="372" y="66" class="section-title">TOP LANGUAGES</text>
    ${langRows}
  </g>

  <rect x="1" y="1" width="878" height="202" rx="16" stroke="#123a27" stroke-width="1.2" />
</svg>
`;
}

async function main() {
  const repos = await fetchOwnedRepos();
  const langTotals = await fetchLanguagesForRepos(repos);

  const totalScore = [...langTotals.values()].reduce((acc, v) => acc + v, 0);
  const sortedLangs = [...langTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, score]) => ({
      name,
      pct: totalScore > 0 ? (score / totalScore) * 100 : 0,
    }));

  const yearlyCommits = await fetchYearlyCommits();
  const oneYearAgo = Date.now() - 365 * 24 * 60 * 60 * 1000;
  const activeRepos12m = repos.filter(
    (r) => new Date(r.pushed_at).getTime() >= oneYearAgo,
  ).length;

  const thirdMetricLabel =
    yearlyCommits !== null ? "Public Commits (12 mo)" : "Active Repos (12 mo)";
  const thirdMetricValue =
    yearlyCommits !== null ? String(yearlyCommits) : String(activeRepos12m);

  const updatedDate = new Date().toISOString().slice(0, 10);

  const svg = renderTelemetrySvg({
    repoCount: repos.length,
    languageCount: langTotals.size,
    thirdMetricLabel,
    thirdMetricValue,
    topLanguages: sortedLangs,
    updatedDate,
  });

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outPath = path.join(OUT_DIR, "telemetry.svg");
  fs.writeFileSync(outPath, svg, "utf8");
  console.log("Generated:", outPath);
  console.log("Summary:", {
    repoCount: repos.length,
    languageCount: langTotals.size,
    [thirdMetricLabel]: thirdMetricValue,
    topLanguages: sortedLangs.map((l) => `${l.name} (${l.pct.toFixed(1)}%)`),
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
