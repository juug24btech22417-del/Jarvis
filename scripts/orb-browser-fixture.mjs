// Tiny local website for the orb live-browser end-to-end check.
//   node scripts/orb-browser-fixture.mjs   → http://127.0.0.1:3456
import http from "node:http";

const PORT = Number(process.env.ORB_FIXTURE_PORT) || 3456;

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<meta name="description" content="${title} fixture page"><style>
body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:32px auto;padding:0 20px;color:#1d1d1f}
nav,footer{color:#6e6e73;font-size:13px}button,input,select{padding:8px 12px;margin:4px;font:inherit}
.risky{background:#ff3b30;color:#fff;border:0;border-radius:8px}.ok{background:#0a84ff;color:#fff;border:0;border-radius:8px}
</style></head><body>${body}</body></html>`;

const ARTICLE = page(
  "The Art of Coffee Brewing",
  `<nav>Home · Guides · About</nav>
  <article>
    <h1>The Art of Coffee Brewing</h1>
    <p>Coffee brewing is the method of turning roasted coffee beans into a drink. The four most common methods at home are pour-over, French press, espresso and cold brew. Each one changes how much flavour and caffeine ends up in the cup.</p>
    <h2>Water temperature</h2>
    <p>Most drip and pour-over recipes use water between 90 and 96 degrees Celsius. Water that is too hot pulls out bitter compounds. Water that is too cold leaves the coffee sour and weak. A simple kettle with a thermometer is enough for a good cup.</p>
    <h2>Grind size</h2>
    <p>Grind size controls how fast water moves through the coffee. A fine grind is right for espresso and a coarse grind is right for a French press. If a pour-over drains in under two minutes the grind is probably too coarse.</p>
    <h2>The golden ratio</h2>
    <p>A common starting ratio is one part coffee to sixteen parts water by weight. For a 250 gram cup that means about 15 grams of coffee. Adjust the ratio to taste: more coffee for a stronger cup, less for a lighter one.</p>
    <p>Fresh beans matter more than any tool. Use coffee within four weeks of the roast date and store it in an airtight container away from light.</p>
    <a href="/search?q=coffee+guides">More coffee guides</a>
  </article>
  <footer>Fixture site · 2026</footer>`
);

const FORM = page(
  "Contact the Coffee Desk",
  `<nav>Home · Contact</nav>
  <main>
    <h1>Contact the Coffee Desk</h1>
    <p>Send us a question about beans, gear or brewing. We reply within two working days.</p>
    <form id="contact" onsubmit="event.preventDefault();document.getElementById('status').textContent='Thanks, message saved.'">
      <label>Your name <input id="name" name="name" placeholder="Your name" aria-label="Your name"></label><br>
      <label>Topic
        <select id="topic" name="topic" aria-label="Topic">
          <option value="">Choose a topic</option>
          <option>Beans</option><option>Equipment</option><option>Order help</option>
        </select>
      </label><br>
      <label>Message <textarea id="message" name="message" placeholder="How can we help?" aria-label="Message"></textarea></label><br>
      <label>Quick note <div id="note" contenteditable="true" style="display:inline-block;min-width:420px;min-height:24px;padding:8px 10px;border:1px solid #bbb;border-radius:8px;vertical-align:top">Our grindr is too fine for a French press and the water is too hot.</div></label><br>
      <button type="button" class="ok" id="check">Check recipe</button>
      <button type="submit" class="ok" id="send">Send message</button>
      <button type="button" class="risky" id="delete" onclick="document.getElementById('status').textContent='Account deleted.'">Delete account</button>
      <button type="button" class="ok" id="save">Save draft</button>
    </form>
    <p id="status" role="status"></p>
    <p id="facts"><span id="addr">221b baker street, london nw1 6xe</span> · <span id="phone">+91 98765 43210</span> · <span id="money">₹1,250.50</span></p>
    <p>Tip: include the roast date if your question is about beans.</p>
  </main>`
);

const SEARCH = (q) =>
  page(
    `Search: ${q} — Coffee Fixture`,
    `<main><h1>Results for ${q}</h1>
    <p>Coffee is a brewed drink prepared from roasted coffee beans, the seeds of berries from certain flowering plants in the genus Coffea.</p>
    <ol>
      <li><p>Coffee preparation — Wikipedia. This article covers grinding, brewing and serving coffee.</p></li>
      <li><p>Best coffee grinders of 2026. A review of burr grinders for home brewing.</p></li>
      <li><p>How to brew better coffee at home. A short guide to water, grind and ratio.</p></li>
    </ol>
    <input id="q2" aria-label="Search again" placeholder="Search again" value="" onkeydown="if(event.key==='Enter'){location.href='/search?q='+encodeURIComponent(this.value)}">
    <button id="go" onclick="location.href='/search?q='+encodeURIComponent(document.getElementById('q2').value)">Search</button>
    </main>`
  );

const SHOP = page(
  "Burr Grinder Pro — Coffee Fixture",
  `<main>
    <h1>Burr Grinder Pro</h1>
    <p>Price: 4,999 rupees. Rating: 4.6 out of 5 from 1,284 reviews. Adjustable burr grinder for espresso and pour-over.</p>
    <p>Review highlights: consistent grind, quiet motor, easy to clean. Some buyers say the catch cup is small.</p>
    <button type="button" class="ok" id="cart">Add to cart</button>
    <button type="button" class="risky" id="buy">Buy now</button>
  </main>`
);

const TOPIC = (name) =>
  page(
    `Topic: ${name} — Coffee Fixture`,
    `<main><h1>Topic: ${name}</h1>
    <p>Fixture page about ${name}. Open tabs for the tab janitor checks.</p>
    <button id="play" onclick="try{navigator.mediaSession.playbackState='playing'}catch(e){};this.textContent='Playing'">Pretend playing</button>
    </main>`
  );

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
  const send = (html) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  };
  if (url.pathname === "/article") return send(ARTICLE);
  if (url.pathname === "/form") return send(FORM);
  if (url.pathname === "/search") return send(SEARCH(url.searchParams.get("q") || "coffee"));
  if (url.pathname === "/shop") return send(SHOP);
  if (url.pathname.startsWith("/topic/")) return send(TOPIC(decodeURIComponent(url.pathname.slice(7) || "topic")));
  res.writeHead(302, { Location: "/article" });
  res.end();
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[orb-fixture] http://127.0.0.1:${PORT}/article`);
});
