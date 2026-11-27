import { AlertCircle, CheckCircle2, FileSpreadsheet, X } from "lucide-react";
import { useRef, useState } from "react";
import {
  CHANNELS,
  CHANNEL_LABELS,
  getCategoriesByType,
} from "../data/constants";
import type { Transaction, TransactionDraft } from "../types/transaction";
import {
  parseBillFile,
  type BillImportRow,
  type BillParseResult,
} from "../utils/billImport";
import { formatCurrency } from "../utils/format";

interface BillImportProps {
  existingTransactions: Transaction[];
  onImport: (drafts: TransactionDraft[]) => void;
}

type ImportStep = "idle" | "preview" | "done";

export function BillImport({
  existingTransactions,
  onImport,
}: BillImportProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [step, setStep] = useState<ImportStep>("idle");
  const [error, setError] = useState("");
  const [result, setResult] = useState<BillParseResult | null>(null);
  const [rows, setRows] = useState<BillImportRow[]>([]);
  const [importedCount, setImportedCount] = useState(0);
  const [importedLabel, setImportedLabel] = useState("账单");

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    setError("");

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const buffer = e.target?.result;
        if (!(buffer instanceof ArrayBuffer)) {
          throw new Error("读取文件内容失败。");
        }
        const parsed = parseBillFile(buffer, file.name, existingTransactions);
        if (parsed.rows.length === 0) {
          throw new Error("该账单中没有可导入的收入或支出记录。");
        }
        setResult(parsed);
        setRows(parsed.rows);
        setStep("preview");
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "解析失败，请检查文件格式。",
        );
      } finally {
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    };
    reader.onerror = () => {
      setError("读取文件失败，请重试。");
      if (fileInputRef.current) fileInputRef.current.value = "";
    };
    reader.readAsArrayBuffer(file);
  };

  const toggleSkip = (index: number) => {
    setRows((prev) =>
      prev.map((row, i) =>
        i === index ? { ...row, skipped: !row.skipped } : row,
      ),
    );
  };

  const toggleAll = (includeAll: boolean) => {
    setRows((prev) => prev.map((row) => ({ ...row, skipped: !includeAll })));
  };

  const updateField = (
    index: number,
    field: keyof Pick<BillImportRow, "category" | "channel" | "note">,
    value: string,
  ) => {
    setRows((prev) =>
      prev.map((row, i) => (i === index ? { ...row, [field]: value } : row)),
    );
  };

  const handleConfirm = () => {
    const drafts: TransactionDraft[] = rows
      .filter((row) => !row.skipped)
      .map((row) => ({
        date: row.date,
        type: row.type,
        amount: row.amount,
        channel: row.channel,
        category: row.category,
        note: row.note.trim() || undefined,
      }));

    if (drafts.length === 0) return;

    onImport(drafts);
    setImportedCount(drafts.length);
    setImportedLabel(result?.sourceLabel ?? "账单");
    setStep("done");
  };

  const handleReset = () => {
    setStep("idle");
    setResult(null);
    setRows([]);
    setError("");
    setImportedCount(0);
  };

  const toImportCount = rows.filter((r) => !r.skipped).length;
  const allSelected = rows.length > 0 && toImportCount === rows.length;

  if (step === "done") {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-800">
        <CheckCircle2 size={18} className="shrink-0" />
        <span>
          已成功导入 <strong>{importedCount}</strong> 条{importedLabel}记录。
        </span>
        <button
          className="ml-auto text-xs underline hover:no-underline"
          type="button"
          onClick={handleReset}
        >
          继续导入
        </button>
      </div>
    );
  }

  if (step === "preview" && result) {
    const summaryMeta = result.meta
      .filter(
        (line) =>
          line.includes("微信昵称") ||
          line.includes("支付宝账户") ||
          line.includes("起始时间"),
      )
      .join(" · ");

    return (
      <div className="space-y-4 rounded-lg border border-slate-200 bg-slate-50/50 p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-medium text-slate-900">
              {result.sourceLabel}预览
            </p>
            {summaryMeta ? (
              <p className="mt-0.5 text-xs text-slate-600">{summaryMeta}</p>
            ) : null}
            <p className="mt-1 text-xs text-slate-500">
              共解析 <strong>{result.rows.length}</strong> 条收支记录
              {result.skippedNeutralCount > 0 ? (
                <>
                  ，已排除 <strong>{result.skippedNeutralCount}</strong>{" "}
                  条中性/不计收支交易
                </>
              ) : null}
              {result.duplicateCount > 0 ? (
                <>
                  ，检测到 <strong>{result.duplicateCount}</strong>{" "}
                  条与当前账本重复（已默认跳过）
                </>
              ) : null}
              。可逐行调整分类、渠道和备注。
            </p>
          </div>
          <button
            type="button"
            className="shrink-0 text-slate-400 hover:text-slate-600"
            onClick={handleReset}
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </div>

        <div className="max-h-[420px] overflow-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 text-slate-500 shadow-[inset_0_-1px_0_0_#e2e8f0]">
              <tr>
                <th className="px-3 py-2 text-left font-medium">
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={(e) => toggleAll(e.target.checked)}
                      className="h-4 w-4 cursor-pointer accent-teal-600"
                    />
                    <span>导入</span>
                  </label>
                </th>
                <th className="px-3 py-2 text-left font-medium">日期</th>
                <th className="px-3 py-2 text-left font-medium">对方/商品</th>
                <th className="px-3 py-2 text-left font-medium">金额</th>
                <th className="px-3 py-2 text-left font-medium">渠道</th>
                <th className="px-3 py-2 text-left font-medium">分类</th>
                <th className="px-3 py-2 text-left font-medium">备注</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row, index) => {
                const categories = getCategoriesByType(row.type);
                return (
                  <tr
                    key={`${row.raw.orderNo || row.raw.rawTime}-${index}`}
                    className={row.skipped ? "bg-slate-50 opacity-55" : ""}
                  >
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={!row.skipped}
                        onChange={() => toggleSkip(index)}
                        className="h-4 w-4 cursor-pointer accent-teal-600"
                        title={row.skipReason ?? ""}
                      />
                    </td>

                    <td className="whitespace-nowrap px-3 py-2 text-slate-600">
                      {row.date}
                    </td>

                    <td className="max-w-[240px] px-3 py-2">
                      <p className="truncate font-medium text-slate-800">
                        {row.raw.counterparty || row.raw.typeOrCategory}
                      </p>
                      <p className="truncate text-slate-400">
                        {row.raw.product !== "/" && row.raw.product
                          ? row.raw.product
                          : row.raw.typeOrCategory}
                      </p>
                      {row.skipReason ? (
                        <p className="mt-0.5 text-amber-600">{row.skipReason}</p>
                      ) : null}
                    </td>

                    <td
                      className={`whitespace-nowrap px-3 py-2 font-medium ${
                        row.type === "income"
                          ? "text-emerald-700"
                          : "text-rose-700"
                      }`}
                    >
                      {row.type === "income" ? "+" : "-"}
                      {formatCurrency(row.amount)}
                    </td>

                    <td className="px-3 py-2">
                      <select
                        className="w-24 rounded border border-slate-200 bg-white px-1.5 py-1 text-xs outline-none focus:border-teal-500"
                        value={row.channel}
                        disabled={row.skipped}
                        onChange={(e) =>
                          updateField(index, "channel", e.target.value)
                        }
                      >
                        {CHANNELS.map((ch) => (
                          <option key={ch} value={ch}>
                            {CHANNEL_LABELS[ch]}
                          </option>
                        ))}
                      </select>
                    </td>

                    <td className="px-3 py-2">
                      <select
                        className="w-24 rounded border border-slate-200 bg-white px-1.5 py-1 text-xs outline-none focus:border-teal-500"
                        value={row.category}
                        disabled={row.skipped}
                        onChange={(e) =>
                          updateField(index, "category", e.target.value)
                        }
                      >
                        {categories.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                    </td>

                    <td className="px-3 py-2">
                      <input
                        type="text"
                        className="w-40 rounded border border-slate-200 bg-white px-1.5 py-1 text-xs outline-none focus:border-teal-500 disabled:opacity-40"
                        value={row.note}
                        disabled={row.skipped}
                        onChange={(e) =>
                          updateField(index, "note", e.target.value)
                        }
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-500">
            将导入 <strong className="text-slate-800">{toImportCount}</strong>{" "}
            条记录，跳过 {rows.length - toImportCount} 条。
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 hover:bg-slate-50"
              onClick={handleReset}
            >
              取消
            </button>
            <button
              type="button"
              className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50"
              onClick={handleConfirm}
              disabled={toImportCount === 0}
            >
              确认导入 {toImportCount} 条
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <button
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
          type="button"
          onClick={() => fileInputRef.current?.click()}
        >
          <FileSpreadsheet size={16} aria-hidden="true" />
          导入微信 / 支付宝账单
        </button>
        <span className="text-xs text-slate-500">
          支持微信（.xlsx / .xls / .csv）及支付宝（.csv / .xlsx）导出明细，自动识别来源并预览编辑。
        </span>
      </div>
      <input
        ref={fileInputRef}
        className="hidden"
        type="file"
        accept=".xlsx,.xls,.csv"
        onChange={(e) => handleFile(e.target.files?.[0])}
      />
      {error ? (
        <p className="flex items-center gap-1.5 text-xs text-rose-600">
          <AlertCircle size={14} />
          {error}
        </p>
      ) : null}
    </div>
  );
}
