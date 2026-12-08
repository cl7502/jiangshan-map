#!/usr/bin/env node
/**
 * inject_third_party_notice.js
 *
 * Build-time injector for third-party (fork) deployments of 江山时序 / Chronicles of the Realm.
 *
 * WHY THIS EXISTS
 * ---------------
 * This fork is deployed to Cloudflare Pages by a third party (see deploy.config.json).
 * The upstream README requires a fork deployment to:
 *   1. State on the site AND in the README that it is a third-party deployment / derivative,
 *      not the official site.
 *   2. Keep a visible link to https://github.com/DeanChensj/jiangshan-map (do not remove it).
 *
 * To survive daily upstream syncs WITHOUT merge conflicts, this fork does NOT edit any
 * upstream file. Instead every customization lives in deploy.config.json (values) and this
 * script (logic), and the changes are INJECTED INTO THE BUILD OUTPUT at deploy time.
 * Upstream files in the repo stay pristine -> `git merge upstream/main` stays clean forever.
 *
 * WHAT IT DOES (idempotent; re-running only re-injects over its own prior markers)
 *   A. Inject a visible "third-party deployment" banner into index.html (top of <body>)
 *      + a JSON-LD / meta disclaimer + a runtime override that re-points the optional
 *      stats/feedback beacons at THIS deployment's Workers.
 *   B. Inject a short third-party notice into README.md (after the first heading block).
 *
 * USAGE
 *   node scripts/inject_third_party_notice.js [--config deploy.config.json]
 *   (Run from the repo root. Exits non-zero on a hard error so CI/CF Pages fail loudly.)
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

// ---------- config ----------
const cfgArgIdx = process.argv.indexOf('--config');
const cfgPath = path.resolve(
  process.cwd(),
  cfgArgIdx !== -1 ? process.argv[cfgArgIdx + 1] || 'deploy.config.json' : 'deploy.config.json'
);
if (!fs.existsSync(cfgPath)) {
  console.error(`[inject] config not found: ${cfgPath}`);
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

const REQUIRED = ['deployer', 'site_url', 'upstream_repo', 'official_site'];
for (const k of REQUIRED) {
  if (!cfg[k]) {
    console.error(`[inject] deploy.config.json missing required key: ${k}`);
    process.exit(1);
  }
}

// ---------- markers (stable; idempotent) ----------
const BANNER_START = '<!-- third-party-deploy:banner:start -->';
const BANNER_END = '<!-- third-party-deploy:banner:end -->';
const RUNTIME_START = '<script id="third-party-deploy-runtime">';
const RUNTIME_END = '</script>';
const META_START = '<!-- third-party-deploy:meta:start -->';
const META_END = '<!-- third-party-deploy:meta:end -->';
const README_START = '<!-- third-party-deploy:readme:start -->';
const README_END = '<!-- third-party-deploy:readme:end -->';

// Insert a <head>-level block before </head>. Re-injects in place on repeat runs.
function injectIntoHead(block, start, end, full) {
  if (full.includes(start) && full.includes(end)) {
    const s = full.indexOf(start);
    const e = full.indexOf(end) + end.length;
    return full.slice(0, s) + block + full.slice(e);
  }
  const headClose = full.toLowerCase().lastIndexOf('</head>');
  if (headClose === -1) {
    console.error('[inject] </head> not found; cannot inject head-level block');
    process.exit(1);
  }
  return full.slice(0, headClose) + block + '\n' + full.slice(headClose);
}

// ---------- helpers ----------
const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const deployNameZh = cfg.deploy_name_zh || `${cfg.project_name_zh || '江山时序'} · 第三方部署`;
const deployNameEn = cfg.deploy_name_en || `${cfg.project_name_en || 'Jiangshan Atlas'} · Third-party deployment`;
const site = cfg.site_url.replace(/\/+$/, '');
const official = cfg.official_site.replace(/\/+$/, '');
const upstream = cfg.upstream_repo;
const author = cfg.upstream_author || 'DeanChensj';

// ---------- A1: visible banner (top of <body>) ----------
const bannerHtml = `
${BANNER_START}
<div id="third-party-deploy-banner" style="
  position:sticky;top:0;z-index:99999;
  background:#1f2937;color:#f9fafb;
  font:500 13px/1.45 system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;
  padding:8px 16px;text-align:center;
  border-bottom:1px solid rgba(255,255,255,.12);">
  <strong>${esc(deployNameZh)}</strong> · 这是一个第三方部署站点，非官方。&nbsp;
  <strong>${esc(deployNameEn)}</strong> · Third-party deployment, not the official site.&nbsp;
  源项目 / Source project:
  <a href="${esc(upstream)}" target="_blank" rel="noopener noreferrer"
     style="color:#93c5fd;text-decoration:underline;">${esc(author)}/jiangshan-map</a> &nbsp;·&nbsp;
  唯一官方网站 / Official site:
  <a href="${esc(official)}" target="_blank" rel="noopener noreferrer"
     style="color:#93c5fd;text-decoration:underline;">deanchen.me/jiangshan-map</a>
</div>
${BANNER_END}
`.trim();

// ---------- A2: meta + JSON-LD disclaimer ----------
const metaBlock = `
${META_START}
<meta name="robots" content="index,follow" />
<meta name="description" content="${esc(deployNameZh)}：本站为 ${esc(author)}/jiangshan-map 的第三方部署，非官方网站。官方站点：${esc(official)}" />
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "WebSite",
  "name": ${JSON.stringify(deployNameZh)},
  "alternateName": ${JSON.stringify(deployNameEn)},
  "url": ${JSON.stringify(site + '/')},
  "description": "Third-party community deployment of jiangshan-map. Not the official site.",
  "isBasedOn": ${JSON.stringify(upstream)},
  "author": { "@type": "Person", "name": ${JSON.stringify(cfg.deployer)} },
  "about": {
    "@type": "SoftwareApplication",
    "name": "jiangshan-map",
    "url": ${JSON.stringify(official)},
    "author": { "@type": "Person", "name": ${JSON.stringify(author)} }
  }
}
</script>
${META_END}
`.trim();

// ---------- A3: runtime endpoint override (only if analytics enabled) ----------
let runtimeBlock = '';
const eps = cfg.endpoints || {};
const hasOverride = Boolean(eps.stats || eps.feedback);
if (cfg.enable_analytics && hasOverride) {
  const overrideJs = `(function () {
  try {
    var MAP = ${JSON.stringify({
      'stats.deanchen.me': eps.stats || null,
      'feedback.deanchen.me': eps.feedback || null,
    })};
    window.__JSM_ENDPOINT_OVERRIDE__ = MAP;
    var origFetch = window.fetch ? window.fetch.bind(window) : null;
    if (origFetch) {
      window.fetch = function (input, init) {
        try {
          var url = typeof input === 'string' ? input : (input && input.url) || '';
          for (var host in MAP) {
            if (MAP[host] && url.indexOf(host) !== -1) {
              url = url.replace(new RegExp('https?://' + host.replace(/\\./g, '\\\\.'), 'g'), MAP[host].replace(/\\/+$/, ''));
              input = typeof input === 'string' ? url : new Request(url, input);
              break;
            }
          }
        } catch (e) { /* never break the app */ }
        return origFetch(input, init);
      };
    }
  } catch (e) { /* never break the app */ }
})();`;
  runtimeBlock = `
${RUNTIME_START}
${overrideJs}
${RUNTIME_END}
`.trim();
}

// ---------- apply to index.html ----------
function applyIndex() {
  const p = path.resolve(process.cwd(), 'index.html');
  if (!fs.existsSync(p)) {
    console.error('[inject] index.html not found (run from repo root)');
    process.exit(1);
  }
  let html = fs.readFileSync(p, 'utf8');
  html = injectIntoHead(metaBlock + '\n', META_START, META_END, html);
  if (runtimeBlock) html = injectIntoHead(runtimeBlock + '\n', RUNTIME_START, RUNTIME_END, html);
  // banner right after <body ...>
  const bodyRe = /(<body[^>]*>)/i;
  if (!bodyRe.test(html)) {
    console.error('[inject] <body> tag not found in index.html');
    process.exit(1);
  }
  if (html.includes(BANNER_START) && html.includes(BANNER_END)) {
    const s = html.indexOf(BANNER_START);
    const e = html.indexOf(BANNER_END) + BANNER_END.length;
    html = html.slice(0, s) + bannerHtml + html.slice(e);
  } else {
    html = html.replace(bodyRe, `$1\n${bannerHtml}`);
  }
  fs.writeFileSync(p, html);
  console.log('[inject] index.html: banner + meta' + (runtimeBlock ? ' + endpoint override' : '') + ' OK');
}

// ---------- apply to README.md ----------
const readmeBlock = `
${README_START}
> **第三方部署声明 / Third-Party Deployment Notice**
>
> 本仓库是 [${author}/jiangshan-map](${upstream}) 的第三方部署（fork），由 **${esc(cfg.deployer)}** 部署到 Cloudflare Pages：
> <${site}/>。
>
> **本站不是官方站点。** ${esc(cfg.project_name_zh)} / ${esc(cfg.project_name_en)} 的唯一官方网站是
> <${official}/>。本部署仅用于学习、演示与个人用途，与上游作者无隶属关系。
>
> This repository is a **third-party deployment (fork)** of [${author}/jiangshan-map](${upstream}),
> deployed to Cloudflare Pages at <${site}/>. **It is NOT the official site.**
> The only official ${esc(cfg.project_name_en)} site is <${official}/>.
> This deployment is for learning, demo and personal use, and is not affiliated with the upstream author.
>
> Source project (please star the original): ${upstream}
${README_END}
`.trim();

function applyReadme() {
  const p = path.resolve(process.cwd(), 'README.md');
  if (!fs.existsSync(p)) {
    console.warn('[inject] README.md not found; skipping README injection');
    return;
  }
  let md = fs.readFileSync(p, 'utf8');
  const blockWithSpace = readmeBlock + '\n';
  if (md.includes(README_START) && md.includes(README_END)) {
    const s = md.indexOf(README_START);
    const e = md.indexOf(README_END) + README_END.length;
    md = md.slice(0, s) + readmeBlock + md.slice(e);
  } else {
    // Insert after the title block (right before the first '## ' heading) so the
    // third-party notice sits near the top where readers (and the upstream author)
    // expect it, rather than buried at the bottom.
    const h2 = md.search(/^##\s/m);
    if (h2 !== -1) {
      md = md.slice(0, h2) + blockWithSpace + '\n' + md.slice(h2);
    } else {
      md = md.replace(/\n*$/, '') + '\n\n' + blockWithSpace;
    }
  }
  fs.writeFileSync(p, md);
  console.log('[inject] README.md: notice OK');
}

applyIndex();
applyReadme();
console.log('[inject] done.');
