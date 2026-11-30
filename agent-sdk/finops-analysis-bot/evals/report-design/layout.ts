import type { LayoutMark, MarkRole, RectMark, TextMark } from "../../bot/lib/pdf.js";
import type { SectionId } from "../../bot/lib/theme.js";

/** One section as a reader sees it: tiles, notes, one table, one bar chart. */
export type SectionView = {
  id: SectionId;
  title: string;
  definition: string;
  tiles: { label: string; value: string; caption: string }[];
  notes: string[];
  headers: string[];
  /** How many times the table header row was drawn. More than one means the table crossed a page. */
  headerRows: number;
  rows: string[][];
  /** True when the table printed its "no rows" line instead of rows. */
  empty: boolean;
  bars: BarView[];
  marks: LayoutMark[];
};

export type BarView = {
  label: TextMark;
  value: TextMark;
  /** Absent when the amount is zero. */
  bar: RectMark | null;
};

export type ReportView = {
  pages: number;
  marks: LayoutMark[];
  sections: SectionView[];
};

export function texts(marks: readonly LayoutMark[], role: MarkRole): TextMark[] {
  return marks.filter((mark): mark is TextMark => mark.kind === "text" && mark.role === role);
}

export function rects(marks: readonly LayoutMark[], role: MarkRole): RectMark[] {
  return marks.filter((mark): mark is RectMark => mark.kind === "rect" && mark.role === role);
}

function byRow<T extends LayoutMark>(marks: readonly T[]): T[][] {
  const rows: T[][] = [];
  for (const mark of marks) {
    const index = mark.row ?? 0;
    (rows[index] ??= []).push(mark);
  }
  return rows;
}

function sectionView(id: SectionId, marks: LayoutMark[]): SectionView {
  const heads = texts(marks, "table_head");
  const headerBands = rects(marks, "table_head_band").length;
  const columns = headerBands === 0 ? 0 : heads.length / headerBands;
  const labels = texts(marks, "bar_label");
  const values = texts(marks, "bar_value");
  const barRects = rects(marks, "bar");
  const tileLabels = texts(marks, "tile_label");
  const tileValues = texts(marks, "tile_value");
  const tileCaptions = texts(marks, "tile_caption");
  return {
    id,
    title: texts(marks, "section_title")[0]?.value ?? "",
    definition: texts(marks, "section_definition")[0]?.value ?? "",
    tiles: tileLabels.map((label, index) => ({
      label: label.value,
      value: tileValues[index]?.value ?? "",
      caption: tileCaptions[index]?.value ?? "",
    })),
    notes: texts(marks, "note").map((mark) => mark.value),
    headers: heads.slice(0, columns).map((mark) => mark.value),
    headerRows: headerBands,
    rows: byRow(texts(marks, "table_cell")).map((cells) => cells.map((cell) => cell.value)),
    empty: texts(marks, "table_empty").length > 0,
    bars: labels.flatMap((label, index) => {
      const value = values[index];
      if (!value) {
        return [];
      }
      return [{ label, value, bar: barRects.find((bar) => bar.row === label.row) ?? null }];
    }),
    marks,
  };
}

/** Groups the renderer's flat mark list into pages and sections. */
export function viewOf(marks: readonly LayoutMark[]): ReportView {
  const ids: SectionId[] = [];
  for (const mark of marks) {
    if (mark.section && !ids.includes(mark.section)) {
      ids.push(mark.section);
    }
  }
  return {
    pages: marks.reduce((max, mark) => Math.max(max, mark.page + 1), 0),
    marks: [...marks],
    sections: ids.map((id) =>
      sectionView(
        id,
        marks.filter((mark) => mark.section === id),
      ),
    ),
  };
}
