# Connecting CSI Workspace to Google Drive, Docs and Calendar

CSI Workspace connects to Google through a **service account**: a "robot" Google identity that belongs to CSI. It has its own email address, for example `csi-workspace@csi-workspace-123.iam.gserviceaccount.com`, and it can **only** see the folder and calendar you share with it. Nobody's personal password is used.

**What you get:**
- **Save to Google Docs** on call reports, project reports and Fakawe digests. This creates an editable Google Doc in a shared CSI folder. Saving again updates the same Doc.
- **Add to Google Calendar** on meetings. The event is updated if the meeting changes in CSI Workspace, and removed if it's cancelled. Confidential meetings are never added.
- **Import from Google Calendar** on the Meetings page. Upcoming events on the shared calendar become CSI meeting records, and attendees with CSI Workspace accounts are added as participants.

It takes about 20 minutes. Use a CSI Google Workspace account; a Workspace **super administrator** may need to do steps 2 and 5.

---

## 1. Create a Google Cloud project and turn on the APIs

1. Go to **https://console.cloud.google.com** and sign in with your CSI Google account.
2. Use the project picker at the top to choose **New project**. Name it `CSI Workspace`, then **Create**, and make sure the new project is selected.
3. Go to **APIs & Services → Library**. Search for **Google Drive API**, open it and click **Enable**. Do the same for **Google Calendar API**.

## 2. Create the service account and its key

1. Go to **IAM & Admin → Service Accounts → Create service account**.
   - **Name:** `csi-workspace`. Click **Create and continue**, skip the optional role and user steps, then click **Done**.
2. Copy the service account's **email** (it ends in `.iam.gserviceaccount.com`). You'll need it in steps 3 and 4.
3. Open the service account, go to **Keys → Add key → Create new key → JSON → Create**. A `.json` file downloads.
   - **Treat this file like a password.** Don't email it, don't put it in chat or in GitHub, and delete the download once it's stored in Railway (step 5).

> **"Key creation is disabled"?** Newer Google Workspace organisations block service account keys by default. A super administrator can allow it for this one project:
> 1. **IAM & Admin → Organization Policies**.
> 2. Find **Disable service account key creation** (`iam.disableServiceAccountKeyCreation`).
> 3. Click **Manage policy**, override it for the `CSI Workspace` project, and set **Enforcement: Off**.

## 3. Shared Drive folder (for Google Docs)

Service accounts can only create files inside a **Shared Drive**, not in "My Drive".

1. In **Google Drive**, go to **Shared drives**. Create one called `CSI Workspace`, or use an existing CSI shared drive.
2. Inside it, create a folder, for example `Reports from CSI Workspace`.
3. Right-click the folder, choose **Share**, add the **service account email**, and give it the **Content manager** role. Untick "Notify people", since the robot has no inbox.
4. Open the folder and copy its **ID** from the address bar: the part after `/folders/`.

> **Can't add the service account?** The Workspace admin may need to allow sharing outside the organisation for shared drives. Go to **admin.google.com → Apps → Google Workspace → Drive and Docs → Sharing settings**. The service account's address is outside CSI's domain, so external sharing must be allowed, at least for this shared drive.

## 4. Shared calendar (for Calendar)

1. In **Google Calendar**, go to **Other calendars → + → Create new calendar**. Name it `CSI Meetings`, then **Create calendar**.
2. Open its **Settings**, go to **Share with specific people or groups → Add people**, add the **service account email**, and choose **Make changes to events**.
3. Share it with CSI staff as well, so they see the events.
4. On the same settings page, under **Integrate calendar**, copy the **Calendar ID**. It looks like `c_abc123…@group.calendar.google.com`.

> **Note:** a service account can't send Google invitations to attendees without extra admin delegation. Events appear on the shared calendar, and the event description lists the participants and links back to the CSI record.

## 5. Add the settings to Railway

In Railway, open the CSI Workspace service, go to **Variables → New Variable**, and add:

| Variable | Value |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_JSON` | The **entire contents** of the downloaded `.json` key file. Open it in a text editor, then copy and paste all of it. |
| `GOOGLE_DRIVE_FOLDER_ID` | The folder ID from step 3 |
| `GOOGLE_CALENDAR_ID` | The calendar ID from step 4 |

Railway redeploys automatically. Then delete the downloaded key file from your computer.

## 6. Test it

Sign in as an administrator and go to **Administration → Integrations → Test Google connection → Run test**. All three checks should say **OK**:
- **Service account:** shows the robot's email.
- **Drive folder:** shows the folder name, and confirms it's in a Shared Drive and writable.
- **Calendar:** shows the calendar name.

If a check fails, its message explains the fix: usually the folder or calendar isn't shared with the service account, the share isn't an edit role, or the folder isn't in a Shared Drive.

## Turning it off or replacing the key

- **To stop all access instantly:** remove the service account from the folder and calendar sharing, or delete its key in Google Cloud (**Service account → Keys → delete**).
- **To rotate the key:** create a new key, update `GOOGLE_SERVICE_ACCOUNT_JSON` in Railway, then delete the old key in Google Cloud.

## What this can and can't see

- **It can see:** the one shared folder (and only that folder) and the one shared calendar.
- **It can't see:** anyone's Gmail, personal Drive, or personal calendar.
- **Who can save:** only people who can edit or review a report can save it to Google Docs. The shared folder makes the Doc visible to everyone who has access to that folder, and the app says so next to the button.
- Confidential meetings are never put on the shared calendar.
