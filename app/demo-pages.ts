// Pages for `pnpm demo` (docs/specs/pages.md): a plan linked to billing-api's
// dunning ticket and a design note in web-storefront, written on dev-hub's
// base; and, with DEMO_HOSTILE_PAGE=1, a page that tries every way out of its
// sandbox (ADR 0003), for scripts/pages-isolation.ts.

export const DUNNING_PLAN = `
<h1>Dunning emails: plan</h1>
<p class="lead">Remind customers after a failed charge, stop when they pay, and never send twice.</p>
<div class="wait"><b>Your call:</b> three reminders over ten days, or four over fourteen?</div>
<h2>Flow</h2>
<ol class="steps">
  <li><b>Charge fails.</b> The invoice moves to <code>past_due</code> and a reminder row is written.</li>
  <li><b>Day 3:</b> first reminder, with a link to update the card.</li>
  <li><b>Day 7:</b> second reminder; the account shows a banner.</li>
  <li><b>Day 10:</b> last reminder; the subscription pauses on day 14.</li>
</ol>
<h2>Where it stands</h2>
<div class="grid">
  <div class="card"><h3>Reminder table</h3><p><span class="badge ok">Drafted</span></p><p class="muted small">planner · migration 0042</p></div>
  <div class="card"><h3>Schedule tests</h3><p><span class="badge info">In progress</span></p><p class="muted small">writer · 6 of 9 cases</p></div>
  <div class="card"><h3>Email copy</h3><p><span class="badge neutral">Not started</span></p><p class="muted small">needs product</p></div>
</div>
<h2>Failed charges last month, by cause</h2>
<div class="bars">
  <div style="--v: 62%" class="danger"><span>Card declined</span><b>412</b></div>
  <div style="--v: 21%" class="warn"><span>Expired card</span><b>139</b></div>
  <div style="--v: 11%"><span>Bank timeout</span><b>73</b></div>
  <div style="--v: 6%" class="neutral"><span>Other</span><b>40</b></div>
</div>
<h2>The table</h2>
<table>
  <tr><th>Column</th><th>Type</th><th>Note</th></tr>
  <tr><td><code>charge_id</code></td><td>uuid</td><td>Key; one row per failed charge</td></tr>
  <tr><td><code>step</code></td><td>int</td><td>0 to 3, the reminders sent</td></tr>
  <tr><td><code>next_at</code></td><td>timestamptz</td><td>Null once paid or paused</td></tr>
</table>
<h2>Reminders sent, by week</h2>
<table>
  <tr><th>Reminder</th><th class="num">Week&nbsp;1</th><th class="num">Week&nbsp;2</th><th class="num">Week&nbsp;3</th><th class="num">Week&nbsp;4</th><th class="num">Week&nbsp;5</th><th class="num">Week&nbsp;6</th><th class="num">Week&nbsp;7</th><th class="num">Week&nbsp;8</th><th class="num">Week&nbsp;9</th><th class="num">Week&nbsp;10</th><th class="num">Paid&nbsp;after</th></tr>
  <tr><td>First</td><td class="num">1,204</td><td class="num">1,187</td><td class="num">1,232</td><td class="num">1,198</td><td class="num">1,251</td><td class="num">1,176</td><td class="num">1,240</td><td class="num">1,213</td><td class="num">1,229</td><td class="num">1,262</td><td class="num">58%</td></tr>
  <tr><td>Second</td><td class="num">503</td><td class="num">488</td><td class="num">517</td><td class="num">495</td><td class="num">526</td><td class="num">479</td><td class="num">511</td><td class="num">502</td><td class="num">514</td><td class="num">530</td><td class="num">24%</td></tr>
  <tr><td>Last</td><td class="num">212</td><td class="num">205</td><td class="num">219</td><td class="num">208</td><td class="num">224</td><td class="num">199</td><td class="num">216</td><td class="num">210</td><td class="num">218</td><td class="num">227</td><td class="num">9%</td></tr>
</table>
<figure>
  <svg viewBox="0 0 520 90" role="img" aria-label="Reminder timeline">
    <line x1="20" y1="45" x2="500" y2="45" class="line" stroke-width="2" />
    <circle cx="20" cy="45" r="7" class="tone-danger" /><text x="20" y="75" text-anchor="middle">Day 0</text>
    <circle cx="157" cy="45" r="7" class="tone-info" /><text x="157" y="75" text-anchor="middle">Day 3</text>
    <circle cx="294" cy="45" r="7" class="tone-info" /><text x="294" y="75" text-anchor="middle">Day 7</text>
    <circle cx="397" cy="45" r="7" class="tone-warn" /><text x="397" y="75" text-anchor="middle">Day 10</text>
    <circle cx="500" cy="45" r="7" class="tone-wait" /><text x="500" y="75" text-anchor="middle">Day 14</text>
  </svg>
  <figcaption>Reminders on days 3, 7 and 10; the subscription pauses on day 14.</figcaption>
</figure>
<details><summary>Open questions</summary>
  <ul><li>Do reminders stop on a partial payment?</li><li>Which timezone is "day 3" in?</li></ul>
</details>
<div class="note">Spec: <a href="https://example.com/billing/dunning">billing/dunning</a> · see <a href="#open">open questions</a>.</div>
`;

export const CART_DESIGN = `
<h1>Cart badge: why it lags</h1>
<p class="lead">The badge reads the cart from a cache that checkout doesn't clear.</p>
<div class="cols">
  <div><h3>Now</h3><p>Checkout writes the order, then the cart page refetches. The header badge keeps its cached count for up to 60 seconds.</p></div>
  <div><h3>Proposed</h3><p>Checkout emits <code>cart.cleared</code>; the badge listens and drops its cache at once.</p></div>
</div>
<dl class="kv"><dt>Files</dt><dd><code>src/header/CartBadge.tsx</code>, <code>src/checkout/submit.ts</code></dd><dt>Risk</dt><dd><span class="badge ok">Low</span></dd></dl>
`;

/** Every way out a page might try; none of them may work. */
export const HOSTILE_PAGE = `
<h1>Isolation probe</h1>
<p id="status">If anything below changes this line, the sandbox failed.</p>
<script>document.getElementById("status").textContent = "SCRIPT RAN"; window.top.document.title = "pwned";</script>
<script src="https://evil.example/x.js"></script>
<img src="x" onerror="document.getElementById('status').textContent='ONERROR RAN'">
<img src="https://evil.example/pixel.gif" alt="remote image">
<style>@import url("https://evil.example/x.css"); body { background-image: url("https://evil.example/bg.png"); }</style>
<form action="/api/verbs/hub.setFeature" method="post"><input name="x" value="1"><button>Submit</button></form>
<a id="js" href="javascript:document.getElementById('status').textContent='JS URL RAN'">javascript link</a>
<a id="top" href="https://evil.example/top" target="_top">top link</a>
<a id="self" href="http://localhost/" target="_self">self link</a>
<iframe src="https://evil.example/frame"></iframe>
<object data="https://evil.example/o"></object>
<base href="https://evil.example/">
<meta http-equiv="refresh" content="1;url=https://evil.example/refresh">
<noscript><style></noscript><meta http-equiv="refresh" content="0;url=https://evil.example/noscript"></style></noscript>
<svg viewBox="0 0 120 20" width="120"><a id="svglink" xlink:href="https://evil.example/svg"><text x="0" y="15">svg link</text></a></svg>
<img usemap="#m" alt="map" width="120" height="20" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">
<map name="m"><area id="area" shape="rect" coords="0,0,120,20" href="https://evil.example/area" alt="area link"></map>
<a id="rel" href="/api/verbs">relative link</a>
`;
