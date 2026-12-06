# Deploying CSI Workspace on Render (near one-click)

The `render.yaml` file in this repository sets up everything for you: the Docker build, a 1 GB permanent disk for the database, port 4000, the health check, production settings, demo data off and auto-deploy on every push.

**Cost:** Render "Starter" web service, about US$7/month, plus about US$0.25/month for the 1 GB disk. Check render.com/pricing for current prices.

## Steps

1. Go to **render.com** and sign up with **GitHub**, using the account that owns `Ntando-Mahlangu/CSI-WORKSPACE`.
2. In the dashboard, click **New → Blueprint**.
3. Select the **CSI-WORKSPACE** repository. If it isn't listed, click "Configure account" and give Render access to it.
4. Render reads `render.yaml` and asks for two values:
   - `BOOTSTRAP_ADMIN_EMAIL`: your email address.
   - `BOOTSTRAP_ADMIN_PASSWORD`: a temporary password, at least 10 characters with letters and numbers.
5. Click **Apply**. Render asks for a payment method because of the persistent disk. The build takes about 5 minutes.
6. When the service shows **Live**, open its address (`https://csi-workspace-xxxx.onrender.com`). Sign in with the email and password from step 4, then choose a new password.
7. In Render, open the service, then **Environment**, and delete `BOOTSTRAP_ADMIN_PASSWORD`.

## Afterwards

- **Updates:** every push to `main` redeploys automatically. The database on the disk is kept.
- **Backups:** Render takes daily snapshots of the disk, kept for 7 days. For your own copies, use Administration → Data → Export.
- **Custom domain:** open the service, then **Settings → Custom Domains**. After adding it, set the `PUBLIC_URL` environment variable to that address.
- **Problems:** open the service and click **Logs**. A healthy start ends with `CSI Workspace API listening on port 4000 (production)`.
