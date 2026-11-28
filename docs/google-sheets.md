# Export to Google Sheets

Export transactions to a Google Sheets spreadsheet.

Setup instructions:

1. Follow the instructions [here](https://theoephraim.github.io/node-google-spreadsheet/#/guides/authentication?id=setting-up-your-quotapplicationquot) to create a google service account.
2. Create a [new sheet](https://sheets.new/) and share it with your service account using the `serviceAccountEmail`.
3. Create a sheet named `_moneyman` with the following headers in the first row:
   | date | amount | description | memo | category | account | hash | comment | scraped at | scraped by | identifier | chargedCurrency | raw |

Use the following configuration to setup:

```typescript
storage: {
  googleSheets?: {
    /**
     * The super secret api key of your service account
     */
    serviceAccountPrivateKey: string;
    /**
     * The service account's email address
     */
    serviceAccountEmail: string;
    /**
     * The id of the spreadsheet you shared with the service account
     */
    sheetId: string;
    /**
     * The name of the sheet you want to add the transactions to
     * @default "_moneyman"
     */
    worksheetName: string;
    /**
     * Optional. The name of a sheet that holds the current pending
     * (authorized but not yet processed) transactions.
     * When unset, pending transactions are not saved.
     */
    pendingWorksheetName?: string;
  };
};
```

## Pending transactions

The main worksheet only ever receives completed transactions, and it is
append-only. A pending transaction's hash changes once the card company
processes it, so appending pending rows there would count them twice.

Set `pendingWorksheetName` to also keep a snapshot of what is pending right
now. On every run that sheet is cleared and rewritten with the current pending
transactions, so it never holds stale rows. It is created automatically with
the main headers plus `status`, `originalAmount` and `originalCurrency`. For
pending rows, `amount` falls back to `originalAmount` when the charged amount
is not known yet.

If any account fails to scrape, the pending sheet is left untouched for that
run, so a temporary failure does not wipe the last good snapshot.

To get an up-to-date total, add the pending sheet's `amount` column to the
completed rows in the main sheet.
