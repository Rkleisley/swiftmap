"""
A table and a map, linked both ways, in ONE HTML file with no server behind it.

The same app as shiny/02_linked_table.py, as a file you can email: open it from
disk and it works. Table → map: selecting rows sends the export a `select`
command, which draws only those dwells and zooms to them. Map → table: clicking a
dwell posts its row back, and the table marks it.

The map is an ordinary export, `m.to_html(bridge=True)`, in an iframe. The page
and the map talk with postMessage, and rows match features by value, through the
`dwell` column both sides carry.

Run from anywhere:

    python linked_table.py [out.html]
"""
import html
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from swiftmap import Map

rng = np.random.default_rng(12)
n_dwells = 8

# One row per dwell for the table, four corner rows per dwell for the map.
table = pd.DataFrame({
    "dwell": [f"Dwell {i + 1:02d}" for i in range(n_dwells)],
    "clat": 36.02 + rng.normal(0, 0.05, n_dwells),
    "clon": -5.45 + rng.normal(0, 0.09, n_dwells),
    "hours": np.round(rng.gamma(3, 5, n_dwells), 1),
    "risk": rng.choice(["low", "medium", "high"], n_dwells),
})
h, w = 0.012, 0.018
corners = pd.DataFrame([
    {"dwell": r.dwell, "lat": r.clat + dy, "lon": r.clon + dx, "hours": r.hours, "risk": r.risk}
    for r in table.itertuples()
    for dy, dx in [(-h, -w), (-h, w), (h, w), (h, -w)]
])

m = Map()
m.add_polygon(corners, shape_id_col="dwell", name="Dwells", fill_opacity=0.35,
              popup_fields=["dwell", "hours", "risk"],
              popup_names=["Dwell", "Dwell hours", "Risk"])

PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dwells: table and map, linked</title>
<style>
  body { margin: 0; height: 100vh; display: flex; font: 14px system-ui, sans-serif; color: #1f2933; }
  aside { width: 340px; padding: 16px; overflow-y: auto; box-sizing: border-box; }
  iframe { flex: 1; min-width: 0; border: 0; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  p { margin: 0 0 12px; color: #52606d; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #e4e7eb; }
  tbody tr { cursor: pointer; }
  tbody tr:hover { background: #f5f7fa; }
  tbody tr.clicked { box-shadow: inset 4px 0 #d9480f; background: #fff4e6; }
  button { margin-top: 12px; padding: 6px 12px; }
  @media (max-width: 700px) {
    body { flex-direction: column; }
    aside { width: auto; max-height: 45vh; }
  }
</style>
</head>
<body>
<aside>
  <h1>Dwells</h1>
  <p>Tick rows to show only those dwells. Click a dwell on the map to find its row.</p>
  <table>
    <thead><tr><th></th><th>Dwell</th><th>Hours</th><th>Risk</th></tr></thead>
    <tbody></tbody>
  </table>
  <button type="button" disabled>Show all</button>
</aside>
<iframe title="Map of dwells" srcdoc="__MAP__"></iframe>
<script>
const ROWS = __ROWS__;
const frame = document.querySelector("iframe");
const body = document.querySelector("tbody");
const showAll = document.querySelector("button");
const rowOf = new Map();          // dwell -> its <tr>
let ready = false, lastClick = 0;

for (const row of ROWS) {
  const tr = body.insertRow();
  const box = document.createElement("input");
  box.type = "checkbox";
  box.disabled = true;            // until the map says it is up
  box.setAttribute("aria-label", "Show " + row.dwell);
  tr.insertCell().append(box);
  for (const key of ["dwell", "hours", "risk"]) tr.insertCell().textContent = row[key];
  tr.addEventListener("click", (e) => { if (e.target !== box) box.click(); });
  box.addEventListener("change", selectOnMap);
  rowOf.set(row.dwell, tr);
}
showAll.addEventListener("click", () => {
  for (const box of body.querySelectorAll("input")) box.checked = false;
  selectOnMap();
});

// Table -> map. The same call as Python's m.select(...): each one states the whole
// selection, so with no rows ticked it selects the layer whole, and zooms back out.
function selectOnMap() {
  const chosen = [...rowOf].filter(([, tr]) => tr.querySelector("input").checked)
    .map(([dwell]) => dwell);
  showAll.disabled = chosen.length === 0;
  frame.contentWindow.postMessage({
    type: "swiftmap:command", version: 1, command: "select",
    args: { target: "Dwells", where: chosen.length ? { dwell: chosen } : null,
            zoom: true, max_zoom: 13 },
  }, "*");
}

// Map -> table. click_seq moves on every click, so a pan is not mistaken for one.
addEventListener("message", (e) => {
  if (e.source !== frame.contentWindow || e.data.type !== "swiftmap:events") return;
  if (!ready) {
    ready = true;
    for (const box of body.querySelectorAll("input")) box.disabled = false;
  }
  if (e.data.events.click_seq === lastClick) return;
  lastClick = e.data.events.click_seq;
  for (const tr of rowOf.values()) tr.classList.remove("clicked");
  const feature = e.data.clicked_feature;       // null for a click on open map
  const tr = feature && rowOf.get(feature.properties.dwell);
  if (tr) {
    tr.classList.add("clicked");
    tr.scrollIntoView({ block: "nearest" });
  }
});
</script>
</body>
</html>
"""

rows = json.dumps(table[["dwell", "hours", "risk"]].to_dict("records")).replace("</", "<\\/")
out = Path(sys.argv[1] if len(sys.argv) > 1 else "linked_table.html")
out.write_text(PAGE.replace("__ROWS__", rows)
                   .replace("__MAP__", html.escape(m.to_html(bridge=True), quote=True)),
               encoding="utf-8")
print(f"wrote {out}")
