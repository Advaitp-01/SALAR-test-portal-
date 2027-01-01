import React from 'react';
import {
  MATRIX_COLS,
  MATRIX_ROWS,
  parseMatrixAnswerKey,
  toggleMatrixCell,
  type MatrixCol,
  type MatrixRow,
} from '../../lib/bulkImageUtils';

interface MatrixMatchGridProps {
  value: string;
  onChange: (nextValue: string) => void;
  columns?: readonly MatrixCol[];
  compact?: boolean;
  readOnly?: boolean;
  activeColor?: 'emerald' | 'blue';
}

export const MatrixMatchGrid: React.FC<MatrixMatchGridProps> = ({
  value,
  onChange,
  columns = ['p', 'q', 'r', 's'],
  compact = false,
  readOnly = false,
  activeColor = 'emerald',
}) => {
  const map = parseMatrixAnswerKey(value);
  const colsToShow = columns.length > 0 ? columns : MATRIX_COLS.slice(0, 4);
  const activeBg =
    activeColor === 'blue'
      ? 'bg-[#0032A0] text-white border-[#0032A0]'
      : 'bg-[#059669] text-white border-[#059669]';

  const handleToggle = (row: MatrixRow, col: MatrixCol) => {
    if (readOnly) return;
    onChange(toggleMatrixCell(value, row, col));
  };

  return (
    <div className="inline-block max-w-full overflow-x-auto">
      <table className="border-collapse border border-slate-300 bg-white text-center">
        <thead>
          <tr className="bg-slate-50">
            <th
              className={`border border-slate-300 font-mono font-bold text-slate-600 ${
                compact ? 'px-2 py-0.5 text-[10px]' : 'px-3 py-1.5 text-xs'
              }`}
            >
              Row
            </th>
            {colsToShow.map((col) => (
              <th
                key={col}
                className={`border border-slate-300 font-mono font-bold text-slate-700 ${
                  compact ? 'px-2.5 py-0.5 text-[10px]' : 'px-3.5 py-1.5 text-xs'
                }`}
              >
                ({col})
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {MATRIX_ROWS.map((row) => (
            <tr key={row}>
              <td
                className={`border border-slate-300 font-mono font-bold text-slate-800 bg-slate-50 ${
                  compact ? 'px-2 py-0.5 text-[10px]' : 'px-3 py-1.5 text-xs'
                }`}
              >
                ({row})
              </td>
              {colsToShow.map((col) => {
                const checked = (map[row] || []).includes(col);
                return (
                  <td key={col} className="border border-slate-300 p-0.5">
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => handleToggle(row, col)}
                      aria-label={`Match ${row} to ${col}`}
                      className={`flex items-center justify-center rounded border font-mono font-bold transition-colors ${
                        compact ? 'w-7 h-6 text-[10px]' : 'w-9 h-8 text-xs'
                      } ${
                        checked
                          ? activeBg
                          : 'bg-white text-slate-400 border-slate-200 hover:border-[#0032A0] hover:text-[#0032A0]'
                      }`}
                    >
                      {checked ? col : '·'}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
