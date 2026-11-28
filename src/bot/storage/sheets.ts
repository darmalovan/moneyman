import assert from "node:assert";
import { createLogger } from "../../utils/logger.js";
import {
  GoogleSpreadsheet,
  GoogleSpreadsheetWorksheet,
} from "google-spreadsheet";
import { JWT } from "google-auth-library";
import { TransactionStatuses } from "israeli-bank-scrapers/lib/transactions.js";
import type {
  SaveContext,
  TransactionRow,
  TransactionStorage,
} from "../../types.js";
import { sendError } from "../notifier.js";
import { sendDeprecationMessage } from "../deprecationManager.js";
import { createSaveStats } from "../saveStats.js";
import { tableRow, TableHeaders } from "../transactionTableRow.js";
import type { MoneymanConfig } from "../../config.js";

const logger = createLogger("GoogleSheetsStorage");

const PendingHeaders = [
  ...TableHeaders.filter((h) => h !== "raw"),
  "status",
  "originalAmount",
  "originalCurrency",
];

export class GoogleSheetsStorage implements TransactionStorage {
  private worksheetName: string;

  constructor(private config: MoneymanConfig) {
    this.worksheetName =
      this.config.storage.googleSheets?.worksheetName || "_moneyman";
  }
  canSave() {
    return Boolean(this.config.storage.googleSheets);
  }

  /**
   * Pending transactions are only passed in when a pending worksheet is
   * configured. They never go into the main worksheet.
   */
  get supportsPendingTransactions() {
    return Boolean(this.config.storage.googleSheets?.pendingWorksheetName);
  }

  async saveTransactions(
    allTxns: Array<TransactionRow>,
    onProgress: (status: string) => Promise<void>,
    context?: SaveContext,
  ) {
    const [doc] = await Promise.all([this.getDoc(), onProgress("Getting doc")]);

    const pendingTxns = allTxns.filter(
      (tx) => tx.status === TransactionStatuses.Pending,
    );
    const txns = allTxns.filter(
      (tx) => tx.status !== TransactionStatuses.Pending,
    );

    await onProgress(`Getting sheet ${this.worksheetName}`);
    const sheet = doc.sheetsByTitle[this.worksheetName];
    assert(sheet, `Sheet ${this.worksheetName} not found`);

    const [headerRowResult] = await Promise.allSettled([
      sheet.loadHeaderRow(),
      onProgress(`Loading header row`),
    ]);

    if (headerRowResult.status === "rejected") {
      logger("Error loading header row", headerRowResult.reason);
      sendError(headerRowResult.reason, "GoogleSheetsStorage::loadHeaderRow");
      await onProgress(`Loading header row failed: ${headerRowResult.reason}`);
      throw new Error(`Failed to load header row: ${headerRowResult.reason}`);
    }
    logger(`Loaded header row: ${sheet.headerValues}`);

    const existingHashes = await this.loadHashes(sheet, onProgress);

    const stats = createSaveStats(
      "Google Sheets",
      this.worksheetName,
      allTxns,
      {
        highlightedTransactions: {
          Added: [] as Array<TransactionRow>,
        },
      },
    );

    const newTxns = txns.filter((tx) => {
      if (this.config.options.scraping.transactionHashType === "moneyman") {
        // Use the new uniqueId as the unique identifier for the transactions if the hash type is moneyman
        if (existingHashes.has(tx.uniqueId)) {
          stats.existing++;
          return false;
        }
      }

      if (existingHashes.has(tx.hash)) {
        if (this.config.options.scraping.transactionHashType === "moneyman") {
          logger(`Skipping, old hash ${tx.hash} is already in the sheet`);
        }

        stats.existing++;
        return false;
      }

      return true;
    });

    const hasRawColumn = sheet.headerValues.includes("raw");
    const rows = newTxns.map((tx) =>
      tableRow(
        tx,
        hasRawColumn,
        this.config.options.scraping.transactionHashType,
      ),
    );
    if (rows.length) {
      stats.highlightedTransactions.Added.push(...newTxns);
      stats.added = rows.length;
      const [addRowsResult] = await Promise.allSettled([
        sheet.addRows(
          rows.map((row) => ({ ...row, amount: row.amount ?? "" })),
        ),
        onProgress(`Saving ${rows.length} rows`),
      ]);
      if (this.config.options.scraping.transactionHashType !== "moneyman") {
        sendDeprecationMessage(
          "hashFiledChange",
          this.config.options.scraping.hiddenDeprecations,
        );
      }

      if (addRowsResult.status === "rejected") {
        logger("Error saving rows", addRowsResult.reason);
        sendError(
          addRowsResult.reason,
          "GoogleSheetsStorage::saveTransactions",
        );
        await onProgress(
          `recovering stats after saving failed: ${addRowsResult.reason}`,
        );

        try {
          const hashes = await this.loadHashes(sheet, onProgress);
          const notSaved = newTxns.filter(
            ({ hash, uniqueId }) => !hashes.has(hash) && !hashes.has(uniqueId),
          );
          stats.added -= notSaved.length;
          stats.otherSkipped = notSaved.length;
        } catch (e) {
          logger("Error loading hashes", e);
          sendError(e, "GoogleSheetsStorage::saveTransactions");
        }
      }
    }

    const pendingWorksheetName =
      this.config.storage.googleSheets?.pendingWorksheetName;
    if (pendingWorksheetName) {
      await this.savePendingTransactions(
        doc,
        pendingWorksheetName,
        pendingTxns,
        hasRawColumn,
        onProgress,
        context,
      );
    }

    return stats;
  }

  /**
   * Replace the contents of the pending worksheet with the current pending
   * transactions. Pending rows change hash once processed, so this sheet is a
   * snapshot rather than an append-only log.
   */
  private async savePendingTransactions(
    doc: GoogleSpreadsheet,
    worksheetName: string,
    pendingTxns: Array<TransactionRow>,
    includeRaw: boolean,
    onProgress: (status: string) => Promise<void>,
    context?: SaveContext,
  ) {
    const failed = context?.accountResults?.filter((r) => !r.success) ?? [];
    if (failed.length > 0) {
      // A failed scrape returns no pending transactions for that account;
      // keep the previous snapshot rather than wiping it.
      await onProgress(
        `Skipping ${worksheetName}: ${failed.length} account(s) failed to scrape`,
      );
      return;
    }

    const headers = [...PendingHeaders, ...(includeRaw ? ["raw"] : [])];
    let sheet = doc.sheetsByTitle[worksheetName];
    if (!sheet) {
      await onProgress(`Creating sheet ${worksheetName}`);
      sheet = await doc.addSheet({
        title: worksheetName,
        headerValues: headers,
      });
    } else {
      await sheet.clearRows();
      await sheet.setHeaderRow(headers);
    }

    if (pendingTxns.length === 0) {
      await onProgress(`No pending transactions for ${worksheetName}`);
      return;
    }

    await onProgress(
      `Saving ${pendingTxns.length} pending rows to ${worksheetName}`,
    );
    await sheet.addRows(
      pendingTxns.map((tx) => {
        const row = tableRow(
          tx,
          includeRaw,
          this.config.options.scraping.transactionHashType,
        );
        // Pending transactions often have no charged amount yet.
        const amount = tx.chargedAmount || tx.originalAmount;
        return {
          ...row,
          amount: amount ?? "",
          status: tx.status,
          originalAmount: tx.originalAmount ?? "",
          originalCurrency: tx.originalCurrency ?? "",
        };
      }),
    );
  }

  private async getDoc() {
    const googleSheetsConfig = this.config.storage.googleSheets;
    assert(googleSheetsConfig, "Google Sheets configuration not found");

    const authClient = new JWT({
      email: googleSheetsConfig.serviceAccountEmail,
      key: googleSheetsConfig.serviceAccountPrivateKey,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
    const doc = new GoogleSpreadsheet(googleSheetsConfig.sheetId, authClient);
    await doc.loadInfo();
    return doc;
  }

  /**
   * Load hashes from the "hash" column, assuming the first row is a header row
   */
  private async loadHashes(
    sheet: GoogleSpreadsheetWorksheet,
    onProgress: (status: string) => Promise<void>,
  ) {
    const column = sheet.headerValues.indexOf("hash");
    assert(column !== -1, "Hash column not found");
    assert(column < 26, "Currently only supports single letter columns");

    const columnLetter = String.fromCharCode(65 + column);
    const range = `${columnLetter}2:${columnLetter}`;

    const [columns] = await Promise.allSettled([
      sheet.getCellsInRange(range, {
        majorDimension: "COLUMNS",
      }) as Promise<string[][]>,
      onProgress(`Loading hashes (${range})`),
    ]);

    if (columns.status === "rejected") {
      logger("Failed to load hashes", columns.reason);
      await onProgress(`Loading hashes failed: ${columns.reason}`);
      throw new Error(`Loading hashes failed: ${columns.reason}`);
    }

    return Array.isArray(columns.value)
      ? new Set(columns.value[0])
      : new Set<string>();
  }
}
