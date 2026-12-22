# Check a Google Sheets tab

Use this option when your team already tracks campaign spend or lead follow-up in Google Sheets. LiftOff reads the same tab again on each check. For a one-time review without a Google sign-in, paste rows into setup instead.

## Connect a tab

1. Open `liftoff setup` on your computer. Choose campaign spend or lead follow-up, then **Read updates from Google Sheets**.
2. Select **Sign in with Google**. If you see fields for a client ID and secret, ask your team to complete the one-time registration below.
3. Review the permission before you approve it. [Google's read-only Sheets scope](https://developers.google.com/workspace/sheets/api/scopes) allows reading every spreadsheet your account can access. Consider using a separate account with access only to the reporting file. The connector requests just the selected tab and cannot edit the sheet.
4. Open the tab in your browser. Copy the address from the address bar, including `gid=`, and paste it into setup. Leave **Skip the first row of headings** checked if row 1 contains column labels.
5. Select **Save and check this tab**. Confirm replacement only if you want to replace the current agent's schedule, rules and connections. The source must return readable data before LiftOff saves it. Saving alone does not start a schedule.

| Check | Column A | Column B | Column C |
| --- | --- | --- | --- |
| Campaign spend | Campaign name | Spend | Budget for the same period |
| Lead follow-up | Lead reference | Brief call notes | Unused |

Use the same currency in both amounts, with a decimal point and up to two decimal places. The connector reads formatted values. It accepts plain numbers and the currency symbols $, £ and €. Avoid names, phone numbers, private transcripts and credentials. A later AI run can send these rows to the model you choose.

LiftOff reads a window of 100 rows following any heading, up to 20,000 characters. Blank rows count toward that window. Keep current records at the top. [Google's tab ID](https://developers.google.com/workspace/sheets/api/guides/concepts) remains the same if you rename the tab. If you delete the tab and create a new one, connect its new address.

## One-time registration for an administrator

1. Enable the [Google Sheets API](https://console.cloud.google.com/apis/library/sheets.googleapis.com) in your Google Cloud project. Configure the consent screen and the users who can sign in.
2. Create an [OAuth web application client](https://developers.google.com/identity/protocols/oauth2/web-server). Register the exact redirect address displayed in setup, including the local port and `/setup/oauth/callback`. If you change the host or port, register the new address too.
3. Enter the client ID and secret in local setup. Alternatively, supply `GOOGLE_SHEETS_CLIENT_ID` and `GOOGLE_SHEETS_CLIENT_SECRET` in the LiftOff vault or runtime environment. Users with a configured client can proceed directly to Google sign-in.

After successful consent, LiftOff stores the refresh token and any credentials entered through setup in its encrypted vault. The connector configuration includes the spreadsheet ID and tab ID. Keep that workspace private. To withdraw access, remove the app from [your Google account connections](https://myaccount.google.com/connections).

## Verify a connection

Use a separate reporting tab with a campaign, spend and budget. Run a check with spend below budget, change spend to exceed the budget, then run another check. Look for the new amount and the over-budget finding. Verify the source sheet has no changes from LiftOff. If Google denies the read, check the account's access to the file, the registered redirect address and whether the Sheets API is enabled.
