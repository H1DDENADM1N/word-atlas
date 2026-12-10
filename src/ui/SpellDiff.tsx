import { useMemo, type CSSProperties } from "react";
import { diffSpelling } from "../lib/diff";

/**
 * Character-by-character comparison shown after a wrong spelling answer.
 * Both rows live in one grid so a column means the same letter in both rows;
 * a letter present on only one side is padded with an empty cell on the other.
 */
export function SpellDiff({ typed, expected, practice = false }: { typed: string; expected: string; practice?: boolean }) {
  const diff = useMemo(() => diffSpelling(typed, expected), [typed, expected]);
  const columns = diff.typed.length;
  const style = {
    gridTemplateColumns: `4.8em repeat(${columns}, max-content)`,
  } as CSSProperties;

  return (
    <div
      className={`spell-diff${practice ? " spell-diff-practice" : ""}`}
      aria-label={`拼写对比：你的拼写 ${typed || "未输入"}，正确拼写 ${expected}`}
      style={style}
    >
      <span className="spell-diff-label">你的拼写</span>
      {diff.typed.map((tok, i) => (
        <span key={`t-${i}`} className={`diff-ch diff-${tok.kind}`}>
          {tok.ch || "\u00a0"}
        </span>
      ))}
      <span className="spell-diff-label">正确拼写</span>
      {diff.expected.map((tok, i) => (
        <span key={`e-${i}`} className={`diff-ch diff-${tok.kind}`}>
          {tok.ch || "\u00a0"}
        </span>
      ))}
    </div>
  );
}
