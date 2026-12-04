/** 知识地层页签的年度画像：年轮、知识指纹与月历。 */
import { dateKey, parseKey } from "../../../utils/dates";
import { escapeAttr } from "../../../utils/charts";
import { appendSvg } from "../../../utils/dom";
import { t, tf } from "../../../i18n";
import type { DashboardView } from "../../dashboard-view";

export function renderYearly(view: DashboardView, root: HTMLElement): void {
  const year = new Date().getFullYear();
  const entries = Object.entries(view.plugin.store.data.days).filter(([key]) => key.startsWith(`${year}-`));
  const card = view.analyticsCard(root, t("年度画像"), tf("{year} 年", { year }));
  card.setAttribute("id", "sd-yearly");

  if (view.insightsSection === "wheel") {
    const petals = entries
      .map(([key, day]) => {
        const dayOfYear = Math.floor((parseKey(key).getTime() - new Date(year, 0, 0).getTime()) / 86400000);
        const angle = (dayOfYear / 365) * Math.PI * 2 - Math.PI / 2;
        const length = 14 + Math.min(54, day.contribution * 3);
        const x1 = 110 + Math.cos(angle) * 36;
        const y1 = 110 + Math.sin(angle) * 36;
        const x2 = 110 + Math.cos(angle) * (36 + length);
        const y2 = 110 + Math.sin(angle) * (36 + length);
        const color = day.contribution > 0 ? "var(--interactive-accent)" : "var(--background-modifier-border)";
        return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>`;
      })
      .join("");
    const tracks = [
      `<circle cx="110" cy="110" r="36" fill="none" stroke="var(--background-modifier-border)" stroke-width="1"/>`,
      `<circle cx="110" cy="110" r="72" fill="none" stroke="var(--background-modifier-border)" stroke-width="1" stroke-dasharray="3 5"/>`,
      `<circle cx="110" cy="110" r="108" fill="none" stroke="var(--background-modifier-border)" stroke-width="1"/>`,
    ].join("");
    const monthTicks = Array.from({ length: 12 }, (_, month) => {
      const angle = (month / 12) * Math.PI * 2 - Math.PI / 2;
      const inner = 106;
      const outer = 116;
      const x1 = 110 + Math.cos(angle) * inner;
      const y1 = 110 + Math.sin(angle) * inner;
      const x2 = 110 + Math.cos(angle) * outer;
      const y2 = 110 + Math.sin(angle) * outer;
      const lx = 110 + Math.cos(angle) * 124;
      const ly = 110 + Math.sin(angle) * 124;
      return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="var(--background-modifier-border)" stroke-width="1"/><text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" font-size="9" text-anchor="middle" dominant-baseline="middle" fill="var(--text-faint)">${tf("{n}月", { n: month + 1 })}</text>`;
    }).join("");
    const watermark = `<text x="110" y="116" text-anchor="middle" font-size="26" font-weight="600" fill="var(--text-faint)" opacity="0.18">${year}</text>`;
    appendSvg(card.createDiv({ cls: "sd-chart-slot" }), `<svg viewBox="0 0 220 220" class="sd-wheel" role="img" aria-label="${escapeAttr(`${t("年轮")} · ${tf("{year} 年", { year })}`)}">${tracks}${monthTicks}${watermark}${petals}</svg>`);
    return;
  }

  if (view.insightsSection === "fingerprint") {
    const fingerprintSvg = Array.from({ length: 12 }, (_, month) => {
      const bars = Array.from({ length: 31 }, (_, index) => {
        const key = `${year}-${String(month + 1).padStart(2, "0")}-${String(index + 1).padStart(2, "0")}`;
        const value = view.plugin.store.getDay(key).contribution;
        return `<rect x="${index * 13}" y="${month * 20}" width="9" height="13" rx="2" fill="var(--interactive-accent)" opacity="${value > 0 ? 0.2 + Math.min(0.8, value / 12) : 0.06}"/>`;
      }).join("");
      return `<text x="0" y="${month * 20 + 11}" font-size="9" fill="var(--text-faint)">${month + 1}</text>${bars}`;
    }).join("");
    appendSvg(card.createDiv({ cls: "sd-chart-slot" }), `<svg viewBox="0 0 420 248" class="sd-fingerprint" role="img" aria-label="${escapeAttr(`${t("知识指纹")} · ${t("每天一根色条")}`)}">${fingerprintSvg}</svg>`);
    return;
  }

  for (let month = 0; month < 12; month += 1) {
    const section = card.createDiv({ cls: "sd-calendar-month" });
    section.createDiv({ cls: "sd-calendar-title", text: tf("{n} 月", { n: month + 1 }) });
    const grid = section.createDiv({ cls: "sd-calendar-grid" });
    for (let day = 1; day <= new Date(year, month + 1, 0).getDate(); day += 1) {
      const date = new Date(year, month, day);
      const value = view.plugin.store.getDay(dateKey(date)).contribution;
      const cell = grid.createDiv({ cls: "sd-calendar-cell", attr: { title: `${dateKey(date)} · ${tf("{n} 分", { n: value })}` } });
      cell.createDiv({ cls: "sd-calendar-moon", text: view.moonGlyph(date) });
      cell.createDiv({ cls: "sd-calendar-value", text: value > 0 ? String(value) : "·" });
    }
  }
}
