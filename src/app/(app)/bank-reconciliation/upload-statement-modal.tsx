"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, CalendarClock, Check, CheckCircle2, CloudUpload, Download, Info, X } from "lucide-react";
import { useProblem } from "@/components/problem-dialog";
import { Button } from "@/components/ui/button";
import { D } from "@/components/calendar/date-text";
import { addDays } from "@/lib/calendar";
import {
  downloadStatementTemplate,
  previewStatementFile,
  reviewStatementImport,
  confirmStatementImport,
  getLastStatementEnd,
  type StatementPreview,
  type StatementImportReview,
} from "./actions";
import type { ColumnMapping } from "@/lib/banking/normalize-rows";

// Each field of the statement, and the colour its column takes in the preview, so a wrong match stands out. Money in and out use the
// same colours as the IN and OUT tags on the reconciliation rows.
const TINT = {
  date: "bg-[var(--status-pending-bg)] text-[var(--status-pending-text)]",
  in: "bg-[var(--status-success-bg)] text-[var(--status-success-text)]",
  out: "bg-[var(--status-action-bg)] text-[var(--status-action-text)]",
  amount: "bg-surface-2 text-ink",
};
const FIELDS: { key: keyof ColumnMapping; label: string; hint?: string; required?: boolean; tint?: string }[] = [
  { key: "date", label: "Date", required: true, tint: TINT.date },
  { key: "description", label: "Description" },
  { key: "reference", label: "Reference" },
  { key: "debit", label: "Money out (withdrawal)", tint: TINT.out },
  { key: "credit", label: "Money in (deposit)", tint: TINT.in },
  { key: "amount", label: "Amount (one column)", hint: "Use only when the bank has one column, with a minus for money out.", tint: TINT.amount },
  { key: "balance", label: "Balance" },
];
const STEPS = ["Choose file", "Match columns", "Review and import"] as const;
const fmt = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plural = (n: number, one: string, many = one + "s") => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const sameMapping = (a: ColumnMapping | null, b: ColumnMapping) => !!a && FIELDS.every((f) => (a[f.key] ?? "") === (b[f.key] ?? ""));

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1] ?? "");
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function StepBar({ at }: { at: number }) {
  return (
    <ol className="flex items-center gap-2 text-xs">
      {STEPS.map((s, i) => (
        <li key={s} className={`flex items-center gap-2 ${i < STEPS.length - 1 ? "flex-1" : ""}`}>
          <span className={`flex items-center gap-1.5 whitespace-nowrap ${i === at ? "font-medium text-ink" : "text-ink-2"}`}>
            <span
              className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-medium ${
                i < at ? "bg-[var(--status-success-bg)] text-[var(--status-success-text)]" : i === at ? "bg-accent text-[var(--on-accent)]" : "bg-surface-2 text-ink-2"
              }`}
            >
              {i < at ? <Check aria-hidden className="h-3 w-3" /> : i + 1}
            </span>
            {s}
          </span>
          {i < STEPS.length - 1 && <span className="h-px flex-1 bg-line-strong" />}
        </li>
      ))}
    </ol>
  );
}

export function UploadStatementModal({ bankAccountId, onClose, onImported }: { bankAccountId: string; onClose: () => void; onImported: () => void }) {
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [fileName, setFileName] = useState("");
  const [base64, setBase64] = useState("");
  const [preview, setPreview] = useState<StatementPreview | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({ date: "" });
  const [remember, setRemember] = useState(true);
  const [review, setReview] = useState<StatementImportReview | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);
  const [lastEnd, setLastEnd] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState<null | "reading" | "reviewing" | "importing">(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [result, setResult] = useState<{ imported: number; duplicates: number; skipped: number } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const { report, dialog } = useProblem();

  useEffect(() => {
    getLastStatementEnd(bankAccountId).then(setLastEnd, () => setLastEnd(null));
  }, [bankAccountId]);

  async function readFile(file: File) {
    if (!/\.(csv|xlsx|xls)$/i.test(file.name)) return report("Choose a CSV or Excel file (.csv, .xlsx or .xls).", null);
    setLoading("reading");
    try {
      const b64 = await fileToBase64(file);
      const p = await previewStatementFile({ bankAccountId, fileName: file.name, base64: b64 });
      setFileName(file.name);
      setBase64(b64);
      setPreview(p);
      setMapping(p.suggestedMapping ?? { date: "" });
      setRemember(p.suggestedFrom !== "saved");
      setMissing(null);
      setStep(1);
    } catch (e) {
      report(e instanceof Error ? e.message : "This file could not be read", null);
    } finally {
      setLoading(null);
    }
  }

  async function toReview() {
    if (!mapping.date) return setMissing("Choose the column that holds the date.");
    if (!mapping.debit && !mapping.credit && !mapping.amount) return setMissing("Choose the money columns: Money in and Money out, or one Amount column.");
    setMissing(null);
    setLoading("reviewing");
    try {
      setReview(await reviewStatementImport({ bankAccountId, fileName, base64, mapping }));
      setShowSkipped(false);
      setStep(2);
    } catch (e) {
      report(e instanceof Error ? e.message : "This file could not be checked", null);
    } finally {
      setLoading(null);
    }
  }

  async function runImport() {
    setLoading("importing");
    try {
      const rememberThis = remember && !(preview?.suggestedFrom === "saved" && sameMapping(preview.suggestedMapping, mapping));
      setResult(await confirmStatementImport({ bankAccountId, fileName, base64, mapping, saveAsTemplateName: rememberThis ? `${preview?.bankLabel ?? "Bank"} statement` : "" }));
    } catch (e) {
      report(e instanceof Error ? e.message : "The statement could not be imported", null);
    } finally {
      setLoading(null);
    }
  }

  async function downloadSample() {
    try {
      const t = await downloadStatementTemplate();
      const bytes = Uint8Array.from(atob(t.base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = t.fileName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      report(e instanceof Error ? e.message : "The sample file could not be made", null);
    }
  }

  // The colour of each column of the file in the preview: that of the field it is matched to.
  const tintOf = (header: string) => FIELDS.find((f) => f.tint && mapping[f.key] === header)?.tint ?? "";
  const savedLayoutUnchanged = preview?.suggestedFrom === "saved" && sameMapping(preview.suggestedMapping, mapping);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto py-8">
      <div className="absolute inset-0 bg-[var(--bg-overlay)]" onClick={onClose} />
      <div className="relative w-full max-w-3xl space-y-4 rounded-[var(--radius-modal)] border border-line bg-surface p-5 shadow-[var(--shadow-modal)]">
        <div className="flex items-center justify-between gap-3">
          <h2 className="min-w-0 truncate text-base font-semibold text-ink">
            Upload bank statement{fileName && !result ? <span className="font-normal text-ink-2"> · {fileName}</span> : null}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-ink-2 hover:bg-hover hover:text-ink">
            <X aria-hidden className="h-4 w-4" />
          </button>
        </div>

        {result ? (
          <div className="space-y-2 py-6 text-center">
            <CheckCircle2 aria-hidden className="mx-auto h-10 w-10 text-[var(--status-success-text)]" />
            <p className="text-base font-medium text-ink">{plural(result.imported, "line")} imported</p>
            <p className="text-sm text-ink-2">
              They are waiting in To do, with matches from your books suggested where we found them.
              {result.duplicates > 0 && ` ${plural(result.duplicates, "line was", "lines were")} already imported and skipped.`}
              {result.skipped > 0 && ` ${plural(result.skipped, "row")} had no date or amount and ${result.skipped === 1 ? "was" : "were"} left out.`}
            </p>
            <div className="pt-2">
              <Button
                variant="primary"
                onClick={() => {
                  onImported();
                  onClose();
                }}
              >
                Start reconciling
              </Button>
            </div>
          </div>
        ) : (
          <>
            <StepBar at={step} />

            {step === 0 && (
              <div className="space-y-3">
                {lastEnd && (
                  <div className="flex items-center gap-2.5 rounded-lg bg-[var(--status-success-bg)] px-3 py-2 text-sm text-[var(--status-success-text)]">
                    <CalendarClock aria-hidden className="h-4 w-4 shrink-0" />
                    <span>
                      Your last statement ran to <span className="font-medium"><D value={lastEnd} /></span>. Download from{" "}
                      <span className="font-medium"><D value={addDays(lastEnd, 1)} /></span> onwards from your bank.
                    </span>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => fileInput.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragging(false);
                    const f = e.dataTransfer.files?.[0];
                    if (f) void readFile(f);
                  }}
                  disabled={loading !== null}
                  className={`flex w-full flex-col items-center gap-1 rounded-xl border-[1.5px] border-dashed px-6 py-8 text-center transition-colors ${
                    dragging ? "border-accent bg-[var(--info-border)]" : "border-[var(--info-border)] bg-[var(--info-bg)] hover:border-accent"
                  }`}
                >
                  <CloudUpload aria-hidden className="h-8 w-8 text-accent" />
                  <span className="mt-1 text-sm font-medium text-[var(--info-text)]">{loading === "reading" ? "Reading your file…" : dragging ? "Drop it here" : "Drop your statement here, or click to choose"}</span>
                  <span className="text-xs text-[var(--accent-text)]">The file as your bank gives it. No changes needed.</span>
                  <span className="mt-3 flex flex-wrap justify-center gap-1.5">
                    <span className="rounded-full bg-[var(--status-success-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-success-text)]">Excel .xlsx</span>
                    <span className="rounded-full bg-[var(--status-success-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-success-text)]">Excel .xls</span>
                    <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium text-ink-2">CSV</span>
                    <span className="rounded-full bg-[var(--status-action-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-action-text)]">Dates in AD or BS</span>
                  </span>
                </button>
                <input ref={fileInput} type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void readFile(f);
                }} />
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-2">
                  <span className="flex items-center gap-1.5">
                    <Info aria-hidden className="h-3.5 w-3.5" /> Lines already imported are skipped, so overlapping files are safe.
                  </span>
                  <button type="button" onClick={downloadSample} className="flex items-center gap-1 text-[var(--accent-text)] hover:underline">
                    <Download aria-hidden className="h-3.5 w-3.5" /> Download sample file
                  </button>
                </div>
              </div>
            )}

            {step === 1 && preview && (
              <div className="space-y-4">
                <p className="text-sm text-ink-2">
                  {preview.suggestedFrom === "saved"
                    ? `These are the columns you used last time for ${preview.bankLabel}. Check them; the preview is coloured by what each column became.`
                    : preview.suggestedFrom === "guessed"
                      ? "We matched what we could from the column names. Check each one; the preview is coloured by what each column became."
                      : "Choose which column of your file holds each detail. The preview is coloured by what each column becomes."}
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {FIELDS.map((f) => {
                    const chosen = mapping[f.key] ?? "";
                    return (
                      <label key={f.key} className={`block rounded-lg border px-2.5 py-2 ${chosen ? "border-line-strong" : "border-line"}`} title={f.hint}>
                        <span className="mb-1 flex items-center justify-between gap-2 text-[11px] text-ink-2">
                          <span className="flex items-center gap-1.5">
                            {f.tint && <span className={`h-2 w-2 rounded-sm ${f.tint}`} />}
                            {f.label}
                            {f.required && " *"}
                          </span>
                          {chosen ? <CheckCircle2 aria-label="Matched" className="h-3.5 w-3.5 text-[var(--status-success-text)]" /> : <span>optional</span>}
                        </span>
                        <select
                          value={chosen}
                          onChange={(e) => {
                            setMapping((m) => ({ ...m, [f.key]: e.target.value }));
                            setMissing(null);
                          }}
                          className={`w-full rounded-md border border-line-strong bg-surface px-2 py-[3px] text-[13px] focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent ${chosen ? "font-medium text-ink" : "text-ink-3"}`}
                        >
                          <option value="">Not used</option>
                          {preview.headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  })}
                </div>

                <div className="overflow-x-auto rounded-lg border border-line">
                  <table className="w-full text-xs">
                    <thead>
                      <tr>
                        {preview.headers.map((h) => (
                          <th key={h} className={`whitespace-nowrap border-b border-line px-2 py-1.5 text-left font-medium ${tintOf(h) || "text-ink-2"}`}>
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.sampleRows.slice(0, 5).map((row, i) => (
                        <tr key={i} className="border-b border-line last:border-0">
                          {preview.headers.map((h, j) => (
                            <td key={j} className={`whitespace-nowrap px-2 py-1 ${tintOf(h) || "text-ink-2"}`}>
                              {row[j]}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="-mt-2 text-xs text-ink-3">First {Math.min(5, preview.sampleRows.length)} of {plural(preview.totalRows, "row")}</p>

                {missing && <p className="text-sm text-[var(--status-critical-text)]">{missing}</p>}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  {savedLayoutUnchanged ? (
                    <span />
                  ) : (
                    <label className="flex items-center gap-2 text-sm text-ink-2">
                      <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                      Remember these columns for {preview.bankLabel}
                    </label>
                  )}
                  <div className="flex gap-2">
                    <Button variant="ghost" onClick={() => setStep(0)}>
                      Back
                    </Button>
                    <Button variant="primary" onClick={toReview} loading={loading === "reviewing"}>
                      Review
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {step === 2 && review && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {[
                    { n: review.newLines, label: "New lines to import", tone: "bg-[var(--status-success-bg)] text-[var(--status-success-text)]" },
                    { n: review.duplicates, label: "Already imported, skipped", tone: "bg-[var(--status-pending-bg)] text-[var(--status-pending-text)]" },
                    { n: review.skippedRows.length, label: "Rows with no date or amount", tone: review.skippedRows.length ? "bg-[var(--status-action-bg)] text-[var(--status-action-text)]" : "bg-surface-2 text-ink-2" },
                    { n: review.totalRows, label: "Rows in the file", tone: "bg-surface-2 text-ink-2" },
                  ].map((c) => (
                    <div key={c.label} className={`rounded-lg px-3 py-2 ${c.tone}`}>
                      <p className="text-xl font-semibold tabular-nums">{c.n.toLocaleString()}</p>
                      <p className="text-[11px]">{c.label}</p>
                    </div>
                  ))}
                </div>

                {review.newLines > 0 && (
                  <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
                    <div>
                      <p className="text-[11px] text-ink-2">Statement dates</p>
                      <p className="font-medium text-ink">
                        <D value={review.from} /> to <D value={review.to} />
                      </p>
                    </div>
                    <div>
                      <p className="flex items-center gap-1 text-[11px] text-ink-2">
                        <ArrowDownLeft aria-hidden className="h-3 w-3 text-[var(--status-success-text)]" /> Money in
                      </p>
                      <p className="font-medium tabular-nums text-[var(--status-success-text)]">
                        {fmt(review.moneyIn)} <span className="font-normal text-ink-2">· {plural(review.moneyInLines, "line")}</span>
                      </p>
                    </div>
                    <div>
                      <p className="flex items-center gap-1 text-[11px] text-ink-2">
                        <ArrowUpRight aria-hidden className="h-3 w-3 text-[var(--status-action-text)]" /> Money out
                      </p>
                      <p className="font-medium tabular-nums text-ink">
                        {fmt(review.moneyOut)} <span className="font-normal text-ink-2">· {plural(review.moneyOutLines, "line")}</span>
                      </p>
                    </div>
                  </div>
                )}

                {review.skippedRows.length > 0 && (
                  <div className="rounded-lg bg-[var(--status-action-bg)] px-3 py-2 text-sm text-[var(--status-action-text)]">
                    <p className="flex items-start gap-2">
                      <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>
                        {plural(review.skippedRows.length, "row")} will be left out because {review.skippedRows.length === 1 ? "it has" : "they have"} no readable date or no amount.{" "}
                        <button type="button" onClick={() => setShowSkipped((v) => !v)} className="underline">
                          {showSkipped ? "Hide them" : "Show them"}
                        </button>
                      </span>
                    </p>
                    {showSkipped && (
                      <ul className="mt-2 max-h-40 space-y-0.5 overflow-y-auto pl-6 text-xs">
                        {review.skippedRows.map((r) => (
                          <li key={r.line}>
                            Row {r.line}: {r.reason === "no_date" ? "no readable date (write dates dd/mm/yyyy)" : "no amount"}
                            {r.text && <span className="opacity-80"> · {r.text}</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {review.problem && (
                  <p className="flex items-start gap-2 rounded-lg bg-[var(--status-critical-bg)] px-3 py-2 text-sm text-[var(--status-critical-text)]">
                    <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                    {review.problem}
                  </p>
                )}

                <div className="flex justify-end gap-2">
                  <Button variant="ghost" onClick={() => setStep(1)}>
                    Back
                  </Button>
                  {!review.problem && (
                    <Button variant="primary" onClick={runImport} loading={loading === "importing"}>
                      Import {plural(review.newLines, "line")}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
      {dialog}
    </div>
  );
}
