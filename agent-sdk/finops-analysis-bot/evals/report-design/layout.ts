import type { LayoutMark, MarkRole, MarkSection, RectMark, TextMark } from "../../bot/lib/pdf.js";
import type { SectionId } from "../../bot/lib/theme.js";

export type TileView = {
  label: TextMark;
  value: TextMark;
  note: TextMark;
  box: RectMark | null;
  /** The coloured strip along the top of the tile. */
  accent: RectMark | null;
};

export type BarView = {
  label: TextMark;
  value: TextMark;
  /** The full-width grey track the bar sits on. */
  track: RectMark | null;
  /** Absent when the amount is zero. */
  bar: RectMark | null;
};

/** One block as a reader sees it: tiles, notes, one table, one bar chart. */
export type BlockView = {
  tiles: TileView[];
  notes: string[];
  /** The first header row. */
  headers: TextMark[];
  /** How many times the header row was drawn. More than one means the table crossed a page. */
  headerRows: number;
  rows: string[][];
  /** The total row, or empty when the table has none. */
  total: string[];
  /** True when the table printed its "no rows" line instead of rows. */
  empty: boolean;
  caption: string;
  bars: BarView[];
  marks: LayoutMark[];
};

export type SectionView = BlockView & {
  id: SectionId;
  eyebrow: string;
  title: string;
  definition: string;
};

export type ContentsLine = { number: string; title: string; page: string };

export type ReportView = {
  pages: number;
  marks: LayoutMark[];
  cover: BlockView & { contents: ContentsLine[] };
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
    (rows[mark.row ?? 0] ??= []).push(mark);
  }
  return rows;
}

function atRow<T extends LayoutMark>(marks: readonly T[], row: number | undefined): T | null {
  return marks.find((mark) => mark.row === row) ?? null;
}

function blockView(marks: LayoutMark[]): BlockView {
  const heads = texts(marks, "table_head");
  const headerRows = rects(marks, "table_head_rule").length;
  const columns = headerRows === 0 ? 0 : heads.length / headerRows;
  const tileValues = texts(marks, "tile_value");
  const tileNotes = texts(marks, "tile_note");
  const barValues = texts(marks, "bar_value");
  return {
    tiles: texts(marks, "tile_label").flatMap((label) => {
      const value = atRow(tileValues, label.row);
      const note = atRow(tileNotes, label.row);
      if (!value || !note) {
        return [];
      }
      return [
        {
          label,
          value,
          note,
          box: atRow(rects(marks, "tile_box"), label.row),
          accent: atRow(rects(marks, "tile_accent"), label.row),
        },
      ];
    }),
    notes: texts(marks, "note").map((mark) => mark.value),
    headers: heads.slice(0, columns),
    headerRows,
    rows: byRow(texts(marks, "table_cell")).map((cells) => cells.map((cell) => cell.value)),
    total: texts(marks, "table_total").map((mark) => mark.value),
    empty: texts(marks, "table_empty").length > 0,
    caption: texts(marks, "bar_caption")[0]?.value ?? "",
    bars: texts(marks, "bar_label").flatMap((label) => {
      const value = atRow(barValues, label.row);
      if (!value) {
        return [];
      }
      return [
        {
          label,
          value,
          track: atRow(rects(marks, "bar_track"), label.row),
          bar: atRow(rects(marks, "bar"), label.row),
        },
      ];
    }),
    marks,
  };
}

function isSectionId(section: MarkSection): section is SectionId {
  return section !== "cover" && section !== "page";
}

/** Groups the renderer's flat mark list into the cover and the sections. */
export function viewOf(marks: readonly LayoutMark[]): ReportView {
  const ids: SectionId[] = [];
  for (const mark of marks) {
    if (isSectionId(mark.section) && !ids.includes(mark.section)) {
      ids.push(mark.section);
    }
  }
  const cover = marks.filter((mark) => mark.section === "cover");
  const numbers = texts(cover, "contents_number");
  const pages = texts(cover, "contents_page");
  return {
    pages: marks.reduce((max, mark) => Math.max(max, mark.page + 1), 0),
    marks: [...marks],
    cover: {
      ...blockView(cover),
      contents: texts(cover, "contents_label").map((label) => ({
        number: atRow(numbers, label.row)?.value ?? "",
        title: label.value,
        page: atRow(pages, label.row)?.value ?? "",
      })),
    },
    sections: ids.map((id) => {
      const own = marks.filter((mark) => mark.section === id);
      return {
        ...blockView(own),
        id,
        eyebrow: texts(own, "section_eyebrow")[0]?.value ?? "",
        title: texts(own, "section_title")[0]?.value ?? "",
        definition: texts(own, "section_definition")[0]?.value ?? "",
      };
    }),
  };
}
