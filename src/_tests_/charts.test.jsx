import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import LineChart from "../components/Charts/LineChart";
import BarRow from "../components/Charts/BarRow";
import Net from "../components/Charts/Net";

const POINTS = [{ label: "Start", value: 0 }, { label: "Round 1", value: 10 }, { label: "Round 2", value: -20 }, { label: "Round 3", value: 5 }, { label: "Round 4", value: 5 }];
const show = (n) => `#${n}`;

function chart(props) {
  const view = render(<LineChart title="Net by round" points={POINTS} format={show} money head={["Round", "Net so far"]} {...props} />);
  const plot = screen.getByRole("slider", { name: "Net by round" });
  plot.getBoundingClientRect = () => ({ left: 100, width: 400 }); // jsdom lays nothing out
  return { ...view, plot };
}
const tip = (container) => container.querySelector(".ln-plot .viz-tip")?.textContent ?? null;
const dots = (container) => container.querySelectorAll(".ln-dot").length;

describe("LineChart", () => {
  it("shows the last value, the range on y, the first and last labels on x, and no tooltip at rest", () => {
    const { container, plot } = chart();
    expect(container.querySelector("figcaption b").textContent).toBe("#5");
    expect([...container.querySelectorAll(".ln-y span")].map((s) => s.textContent)).toEqual(["#10", "#-20"]);
    expect([...container.querySelectorAll(".ln-x span")].map((s) => s.textContent)).toEqual(["Start", "Round 4"]);
    expect(tip(container)).toBeNull();
    expect([plot.getAttribute("aria-valuemax"), plot.getAttribute("aria-valuenow"), plot.getAttribute("aria-valuetext")]).toEqual(["4", "4", "Round 4: #5"]);
  });

  it("pointing or tapping reads the nearest point, clamped to the ends; a leaving mouse hides it, a lifted finger does not", () => {
    const { container, plot } = chart();
    fireEvent.pointerMove(plot, { clientX: 210 }); // 110 of 400: nearest point 1
    expect(tip(container)).toBe("#10 Round 1");
    expect(plot.getAttribute("aria-valuetext")).toBe("Round 1: #10");
    fireEvent.pointerLeave(plot, { pointerType: "mouse" });
    expect(tip(container)).toBeNull();
    fireEvent.pointerDown(plot, { clientX: 300, pointerType: "touch" });
    expect(tip(container)).toBe("#-20 Round 2");
    fireEvent.pointerLeave(plot, { pointerType: "touch" });
    expect(tip(container)).toBe("#-20 Round 2");
    fireEvent.pointerDown(plot, { clientX: -50 });
    expect(tip(container)).toBe("#0 Start");
    fireEvent.pointerDown(plot, { clientX: 9999 });
    expect(tip(container)).toBe("#5 Round 4");
    fireEvent.blur(plot);
    expect(tip(container)).toBeNull();
  });

  it("a plot with no width yet still reads a point", () => {
    const { container, plot } = chart();
    plot.getBoundingClientRect = () => ({ left: 0, width: 0 });
    fireEvent.pointerDown(plot, { clientX: 0 });
    expect(tip(container)).toBe("#0 Start");
  });

  it("is read point by point from the keyboard: focus, arrows, Home, End, Escape", () => {
    const { container, plot } = chart();
    const key = (k) => fireEvent.keyDown(plot, { key: k });
    fireEvent.focus(plot);
    expect(tip(container)).toBe("#5 Round 4");
    for (const [k, label] of [["ArrowLeft", "Round 3"], ["ArrowDown", "Round 2"], ["ArrowRight", "Round 3"], ["ArrowUp", "Round 4"], ["ArrowUp", "Round 4"], ["Home", "Start"], ["ArrowLeft", "Start"], ["End", "Round 4"]]) {
      key(k);
      expect(plot.getAttribute("aria-valuetext"), k).toMatch(new RegExp(`^${label}:`));
    }
    expect(key("a")).toBe(true); // another key keeps its own action
    expect(key("ArrowLeft")).toBe(false); // the read keys do not scroll the page
    key("Escape");
    expect(tip(container)).toBeNull();
  });

  it("focus keeps the point already being read", () => {
    const { container, plot } = chart();
    fireEvent.pointerDown(plot, { clientX: 200 });
    fireEvent.focus(plot);
    expect(tip(container)).toBe("#10 Round 1");
  });

  it("colours money above, below and on zero; a plain series has one line", () => {
    const money = chart();
    expect(money.container.querySelectorAll(".ln-line")).toHaveLength(3);
    expect([...money.container.querySelectorAll(".ln-dot")].map((p) => p.classList[1])).toEqual(["zero", "up", "down", "up", "up"]);
    money.unmount();
    const plain = chart({ money: false, max: 100 });
    expect([...plain.container.querySelectorAll(".ln-line")].map((p) => p.getAttribute("class"))).toEqual(["ln-line series"]);
    expect(plain.container.querySelector(".ln-dot").classList.contains("series")).toBe(true);
    expect(plain.container.querySelector(".ln-y span").textContent).toBe("#100");
  });

  it("over 31 points, only the last one and the one being read get a dot", () => {
    const points = Array.from({ length: 40 }, (_, i) => ({ label: `p${i}`, value: i }));
    const { container, plot } = chart({ points });
    expect(dots(container)).toBe(1);
    fireEvent.pointerDown(plot, { clientX: 100 });
    expect(dots(container)).toBe(2);
  });

  it("one point, or a flat line at zero, draws without dividing by zero", () => {
    const { container } = chart({ points: [{ label: "Start", value: 0 }] });
    expect(container.querySelectorAll(".ln-x span")).toHaveLength(1);
    expect(container.querySelector(".ln-line").getAttribute("d")).toBe("M50 100");
    expect(container.innerHTML).not.toContain("NaN");
  });

  it("Show as table lists every point under named headers", () => {
    const { container } = chart();
    expect(container.querySelector("summary").textContent).toBe("Show as table");
    const region = container.querySelector(".viz-scroll");
    expect([region.getAttribute("aria-label"), region.getAttribute("tabindex")]).toEqual(["Net by round, as a table", "0"]);
    const texts = (selector) => [...region.querySelectorAll(selector)].map((c) => c.textContent);
    expect(texts('thead th[scope="col"]')).toEqual(["Round", "Net so far"]);
    expect(texts('tbody th[scope="row"]')).toEqual(POINTS.map((p) => p.label));
    expect(texts("tbody td")).toEqual(POINTS.map((p) => show(p.value)));
  });
});

describe("BarRow", () => {
  it("shows each share as a bar and a figure, says what it is a share of, and has the same as a table", () => {
    const { container } = render(<BarRow title="Outcome rates" head={["Outcome", "Hands", "Rate"]} rows={[{ label: "Won", share: 40, detail: "4 of 10 hands" }]} />);
    const row = container.querySelector(".bars li");
    expect(row.getAttribute("tabindex")).toBe("0");
    expect(row.querySelector("b").textContent).toBe("40%");
    expect(row.querySelector(".bar-track i").style.width).toBe("40%");
    expect(row.querySelector(".viz-tip").textContent).toBe("4 of 10 hands");
    expect([...container.querySelectorAll("tbody tr > *")].map((c) => c.textContent)).toEqual(["Won", "4 of 10 hands", "40%"]);
  });
});

describe("Net", () => {
  it("may break a long amount after each thousands comma", () => {
    const { container } = render(<Net value={1234567.5} />);
    expect(container.querySelectorAll("wbr")).toHaveLength(2);
    expect(container.textContent).toBe("+$1,234,567.50");
  });

  it.each([[12, "up", "+$12"], [-7.5, "down", "-$7.50"], [0, "zero", "$0"]])("%d: a %s mark and the signed amount", (value, mark, text) => {
    const { container } = render(<Net value={value} />);
    expect(container.querySelector(".net").textContent).toBe(text);
    expect(container.querySelector("i").className).toBe(mark);
    expect(container.querySelector("i").getAttribute("aria-hidden")).toBe("true");
  });
});
