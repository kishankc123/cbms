// The columns Import Sales understands: the template's own column names. Pure: no database.

import type { ColumnMapping, FieldDef } from "@/lib/import-columns";
import { payFields, type PayKey } from "@/lib/import-payments";
import { PROJECT_FIELD } from "@/lib/projects/import-project";

export type ImportFieldKey = "date" | "customer" | "amount" | "billType" | "revenue" | "project" | PayKey;
export type ImportField = FieldDef<ImportFieldKey>;

export const IMPORT_FIELDS: ImportField[] = [
  { key: "date", label: "Date", required: true, help: "dd/mm/yyyy, in AD or BS." },
  { key: "amount", label: "Amount", required: true, help: "The invoice amount, VAT included (VAT is worked out from it)." },
  { key: "customer", label: "Customer", required: false, help: "Leave blank for cash sales that are paid in full." },
  { key: "billType", label: "Bill type", required: false, help: "Taxable or zero-rated." },
  { key: "revenue", label: "Revenue account", required: false, help: "The revenue account the sale is booked to. Blank uses the default you choose (Sales Revenue)." },
  PROJECT_FIELD,
  ...payFields("Received into", "How much has been received for the invoice.", "The cash or bank account name."),
];

export type SalesColumnMapping = ColumnMapping<ImportFieldKey>;
