/**
 * The dashboard's charts, drawn without a library: a stacked column chart (one column per day). Colours are CSS custom
 * properties named by the caller, so they follow the light and dark themes. Text goes through textContent, as
 * everywhere else (dom.ts). It can carry a reference figure to set the columns against, such as the calories burnt
 * (DR-46): a line on each column.
 */

import { niceScale } from "../core/dashboard";
import { formatNumber } from "../core/units";
import { el } from "./dom";

const SVG_NS = "http://www.w3.org/2000/svg";

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number | undefined> = {}, ...children: (Node | string)[]): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) node.setAttribute(k, String(v));
  node.append(...children);
  return node;
}

/** A series' identity: its name, and the custom property that holds its colour (e.g. `--macro-protein`). */
export interface Series {
  readonly key: string;
  readonly name: string;
  readonly color: string;
  /** Drawn in the series' colour in place of a square key, as a meal's time of day (DR-55). */
  readonly glyph?: () => SVGElement;
}

const fill = (s: Series) => `var(${s.color})`;

/** A reference's entry in a legend: a line for a key, its name and an optional figure. */
interface LegendMarker {
  readonly name: string;
  readonly color: string;
  readonly figure?: string;
}

/** The legend: a key and the name of each series, with an optional figure after it, and the reference's line last. */
function legend(series: readonly Series[], figures?: readonly string[], marker?: LegendMarker): HTMLElement {
  return el(
    "ul",
    { class: "chart-legend" },
    ...series.map((s, i) =>
      el(
        "li",
        {},
        s.glyph ? el("span", { class: "chart-glyph", style: `color: ${fill(s)}` }, s.glyph()) : el("span", { class: "chart-key", style: `background: ${fill(s)}` }),
        s.name,
        figures?.[i] && el("span", { class: "chart-figure" }, figures[i]),
      ),
    ),
    marker &&
      el(
        "li",
        { class: "chart-legend-marker" },
        el("span", { class: "chart-marker-key", style: `background: var(${marker.color})` }),
        marker.name,
        marker.figure && el("span", { class: "chart-figure" }, marker.figure),
      ),
  );
}

/** A hidden-by-default table with every number the chart shows, for reading without colour or hover. */
function tableView(caption: string, head: readonly string[], rows: readonly (readonly string[])[]): HTMLElement {
  return el(
    "details",
    { class: "chart-table" },
    el("summary", {}, "Table"),
    el(
      "div",
      { class: "table-wrap" },
      el(
        "table",
        {},
        el("caption", { class: "visually-hidden" }, caption),
        el("thead", {}, el("tr", {}, ...head.map((h, i) => el("th", { scope: "col", class: i > 0 ? "num" : undefined }, h)))),
        el("tbody", {}, ...rows.map(([first, ...rest]) => el("tr", {}, el("th", { scope: "row" }, first ?? ""), ...rest.map((c) => el("td", { class: "num" }, c))))),
      ),
    ),
  );
}

export interface Column {
  /** Under the column, e.g. "Thu 19". */
  readonly label: string;
  /** The tooltip's and table's heading, e.g. "Thursday, 19 Nov 2026". */
  readonly title: string;
  /** One value per series, in the series' order. */
  readonly values: readonly number[];
  /** A line under the tooltip's figures, e.g. the day's logged energy. */
  readonly note?: string;
  /** Drawn in a stronger ink: the day the diary shows. */
  readonly current?: boolean;
  /** Marked under its label, in today's colour, as today is everywhere (DR-55). */
  readonly today?: boolean;
  /** Why the column is left out of the averages over these days (DR-66): drawn fainter under stripes, said in its tooltip. */
  readonly leftOut?: string;
}

export interface ColumnChartOptions {
  readonly title: string;
  readonly series: readonly Series[];
  readonly columns: readonly Column[];
  /** A value with its unit, e.g. "32 g". */
  readonly format: (value: number) => string;
  /** The total of a column, with its unit, as the tooltip's last line. */
  readonly formatTotal: (value: number) => string;
  /** The table's column for the total, e.g. "Total (g)"; the table's other headings are the series' names. */
  readonly totalHeading: string;
  /** A figure to set each column against, such as the day's calories burnt: a line across the column. */
  readonly marker?: ColumnMarker;
}

export interface ColumnMarker {
  /** The legend's and the table's name for it, e.g. "Burnt". */
  readonly name: string;
  /** The custom property that holds its colour. */
  readonly color: string;
  /** One per column, in the columns' order; undefined draws no line on that column. */
  readonly values: readonly (number | undefined)[];
  /** Whether a column's figure is still growing, such as today's calories burnt: its line is dashed. */
  readonly partialFor?: (index: number) => boolean;
  /**
   * Also show each column's difference from its line, total − line, as a signed figure above it ("+200", "−340"), in
   * the tooltip and the accessible name ("200 kcal surplus") and in a table column. Worked out from the two figures
   * rounded to whole numbers, so it matches them as shown when `formatTotal` prints whole numbers, as the energy chart's
   * does. A column with nothing in it has none: an empty day is not a measured difference.
   */
  readonly difference?: ColumnDifference;
}

export interface ColumnDifference {
  /** What a total above the line is called, e.g. "surplus". */
  readonly above: string;
  /** What a total below the line is called, e.g. "deficit". */
  readonly below: string;
  /** The table's heading for it, e.g. "Difference". */
  readonly heading: string;
}

/** "+200", "−340" or "0": a difference as the label above a column prints it. */
export function signed(gap: number): string {
  return gap === 0 ? "0" : `${gap > 0 ? "+" : "−"}${formatNumber(Math.abs(gap), 0)}`;
}

const W = 460;
const H = 220;
const PAD = { left: 40, right: 6, top: 10, bottom: 24 };
/** The plot's top padding when columns carry a difference: room for its label above the tallest column. */
const PAD_TOP_DIFFERENCE = 22;
const BAR = 24;
const GAP = 2;
const RADIUS = 4;
/** How far a marker line reaches past each side of its column's bar. */
const MARK_OVERHANG = 5;
/** Each chart's stripes need a pattern of their own id, since a page can hold several charts. */
let hatches = 0;

/** A column's top block: square at the bottom, 4px round corners at the top. */
function roundedTop(x: number, y: number, w: number, h: number): string {
  const r = Math.min(RADIUS, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/**
 * Columns of stacked parts, one per day, on one axis that starts at 0. Hovering or focusing a column shows a tooltip
 * with every part's figure; a table below holds them all.
 */
export function stackedColumns({ title, series, columns, format, formatTotal, totalHeading, marker }: ColumnChartOptions): HTMLElement {
  const totals = columns.map((c) => c.values.reduce((a, b) => a + b, 0));
  const marks = columns.map((_, i) => {
    const v = marker?.values[i];
    return v !== undefined && v > 0 ? v : undefined;
  });
  const markName = marker?.name ?? "";
  const difference = marker?.difference;
  // Total − line, from the two figures as shown; none on a column with nothing in it, or with no line.
  const diffs = columns.map((_, i) => (difference && marks[i] !== undefined && totals[i]! > 0 ? Math.round(totals[i]!) - Math.round(marks[i]!) : undefined));
  const describeDiff = (gap: number) => (gap === 0 ? "Even" : `${formatTotal(Math.abs(gap))} ${gap > 0 ? difference!.above : difference!.below}`);
  const scale = niceScale(Math.max(0, ...totals, ...marks.map((v) => v ?? 0)));
  const padTop = diffs.some((d) => d !== undefined) ? PAD_TOP_DIFFERENCE : PAD.top;
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - padTop - PAD.bottom;
  const band = plotW / Math.max(1, columns.length);
  const barW = Math.min(BAR, band * 0.6);
  const y = (v: number) => padTop + plotH - (v / scale.max) * plotH;
  const hatchId = `chart-hatch-${++hatches}`;
  const defs = columns.some((c) => c.leftOut)
    ? svg(
        "defs",
        {},
        svg("pattern", { id: hatchId, width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" }, svg("line", { x1: 0, y1: 0, x2: 0, y2: 6, class: "chart-hatch-line" })),
      )
    : undefined;

  const grid = svg("g", { class: "chart-grid" });
  for (let i = 0; i * scale.step <= scale.max + 1e-9; i++) {
    const v = i * scale.step;
    grid.append(
      svg("line", { x1: PAD.left, x2: W - PAD.right, y1: y(v), y2: y(v), class: v === 0 ? "chart-baseline" : undefined }),
      svg("text", { x: PAD.left - 6, y: y(v), class: "chart-tick", "text-anchor": "end", "dominant-baseline": "middle" }, formatNumber(v, 1)),
    );
  }

  const tooltip = el("div", { class: "chart-tooltip", hidden: true, "aria-hidden": "true" });
  const showTip = (i: number, target: SVGElement) => {
    const c = columns[i]!;
    tooltip.replaceChildren(
      el("div", { class: "chart-tooltip-title" }, c.title),
      ...series
        .map((s, k) => ({ s, v: c.values[k]! }))
        .reverse() // Top of the stack first, as it is drawn.
        .map(({ s, v }) => el("div", { class: "chart-tooltip-row" }, el("span", { class: "chart-line-key", style: `background: ${fill(s)}` }), el("strong", {}, format(v)), ` ${s.name}`)),
      el("div", { class: "chart-tooltip-row chart-tooltip-total" }, el("strong", {}, formatTotal(totals[i]!)), " total"),
      ...(marker && marks[i] !== undefined
        ? [el("div", { class: "chart-tooltip-row" }, el("span", { class: "chart-line-key", style: `background: var(${marker.color})` }), el("strong", {}, formatTotal(marks[i]!)), ` ${markName}`)]
        : []),
      ...(diffs[i] !== undefined ? [el("div", { class: "chart-tooltip-row chart-tooltip-diff" }, el("strong", {}, describeDiff(diffs[i]!)))] : []),
      ...(c.note ? [el("div", { class: "chart-tooltip-note" }, c.note)] : []),
      ...(c.leftOut ? [el("div", { class: "chart-tooltip-note" }, c.leftOut)] : []),
    );
    // Beside the column, on the side with more room, so that it hides neither the column nor the text above the chart.
    const right = i < columns.length / 2;
    tooltip.style.left = `${((PAD.left + band * (right ? i + 1 : i)) / W) * 100}%`;
    tooltip.classList.toggle("flip", !right);
    tooltip.hidden = false;
    for (const g of plot.querySelectorAll(".chart-column")) g.classList.toggle("active", g === target);
  };
  const hideTip = () => {
    tooltip.hidden = true;
    for (const g of plot.querySelectorAll(".chart-column.active")) g.classList.remove("active");
  };

  const plot = svg("g", {});
  columns.forEach((c, i) => {
    const x = PAD.left + band * i + (band - barW) / 2;
    const top = c.values.reduce((last, v, k) => (v > 0 ? k : last), -1);
    const column = svg("g", {
      class: `chart-column${c.current ? " current" : ""}${c.today ? " today" : ""}${c.leftOut ? " left-out" : ""}`,
      tabindex: 0,
      role: "img",
      "aria-label": `${c.title}: ${series.map((s, k) => `${s.name} ${format(c.values[k]!)}`).join(", ")}; total ${formatTotal(totals[i]!)}${marks[i] !== undefined ? `; ${markName} ${formatTotal(marks[i]!)}` : ""}${diffs[i] !== undefined ? `; ${describeDiff(diffs[i]!)}` : ""}${c.note ? `; ${c.note}` : ""}${c.leftOut ? `; ${c.leftOut}` : ""}`,
    });
    // The hit target is the whole band, from the top of the plot to the day's label, not just the bar.
    column.append(svg("rect", { class: "chart-hit", x: PAD.left + band * i, y: padTop, width: band, height: plotH + PAD.bottom }));
    let base = 0;
    c.values.forEach((v, k) => {
      if (!(v > 0)) return;
      // A 2px gap of the surface between stacked parts: each part gives up 1px at each end it shares.
      const y0 = y(base) - (base > 0 ? GAP / 2 : 0);
      base += v;
      const y1 = y(base) + (k === top ? 0 : GAP / 2);
      const h = y0 - y1;
      if (h <= 0) return;
      const style = `fill: ${fill(series[k]!)}`;
      column.append(k === top ? svg("path", { d: roundedTop(x, y1, barW, h), class: "chart-part", style }) : svg("rect", { x, y: y1, width: barW, height: h, class: "chart-part", style }));
    });
    // Stripes over the whole bar on a day left out of the averages.
    if (c.leftOut && totals[i]! > 0) {
      const h = y(0) - y(totals[i]!);
      if (h > 0) column.append(svg("path", { d: roundedTop(x, y(totals[i]!), barW, h), class: "chart-hatch", fill: `url(#${hatchId})` }));
    }
    const mark = marks[i];
    if (marker && mark !== undefined) {
      // Wider than the bar, with a halo of the surface so that it shows over the parts as well as above them.
      const line = { x1: x - MARK_OVERHANG, x2: x + barW + MARK_OVERHANG, y1: y(mark), y2: y(mark) };
      column.append(svg("line", { ...line, class: "chart-marker-halo" }), svg("line", { ...line, class: `chart-marker${marker.partialFor?.(i) ? " partial" : ""}`, style: `stroke: var(${marker.color})` }));
    }
    const diff = diffs[i];
    if (diff !== undefined) {
      // Above whichever is higher, the column or its line.
      const at = Math.min(y(totals[i]!), y(marks[i]!)) - 6;
      // `over` and `under` carry no colour today (DR-46): they name the sign for tests and any later styling.
      column.append(svg("text", { x: x + barW / 2, y: at, class: `chart-diff${diff > 0 ? " over" : diff < 0 ? " under" : ""}`, "text-anchor": "middle" }, signed(diff)));
    }
    column.append(svg("text", { x: x + barW / 2, y: H - 6, class: "chart-tick chart-day", "text-anchor": "middle" }, c.label));
    if (c.today) column.append(svg("circle", { cx: x + barW / 2, cy: H - 1, r: 2, class: "chart-today" }));
    column.addEventListener("pointerenter", () => showTip(i, column));
    column.addEventListener("focus", () => showTip(i, column));
    column.addEventListener("pointerleave", hideTip);
    column.addEventListener("blur", hideTip);
    plot.append(column);
  });

  return el(
    "figure",
    { class: "chart columns" },
    el("figcaption", { class: "chart-title" }, title),
    legend(series, undefined, marker && marks.some((v) => v !== undefined) ? { name: marker.name, color: marker.color } : undefined),
    el("div", { class: "chart-plot" }, svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": title }, ...(defs ? [defs] : []), grid, plot), tooltip),
    tableView(
      title,
      ["Day", ...series.map((s) => s.name), totalHeading, ...(marker ? [marker.name] : []), ...(difference ? [difference.heading] : [])],
      columns.map((c, i) => [
        c.title,
        ...c.values.map((v) => format(v)),
        formatTotal(totals[i]!),
        ...(marker ? [marks[i] === undefined ? "–" : formatTotal(marks[i]!)] : []),
        ...(difference ? [diffs[i] === undefined ? "–" : describeDiff(diffs[i]!)] : []),
      ]),
    ),
  );
}
