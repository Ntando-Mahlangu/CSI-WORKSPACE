import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { login } from "./helpers";

// WCAG 2.1 A/AA automated checks on the main screens. Automated checks catch roughly a third of
// accessibility problems; they don't replace testing with real screen-reader users.
async function expectAccessible(page: Page, label: string) {
  await page.waitForLoadState("networkidle");
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const summary = r.violations.map((v) => `${label}: ${v.id} (${v.impact}) ×${v.nodes.length} — ${v.help} — e.g. ${v.nodes[0]?.target.join(" ")}`);
  expect(summary, summary.join("\n")).toEqual([]);
}

test("sign-in and account pages are accessible", async ({ page }) => {
  for (const path of ["/login", "/signup", "/forgot-password", "/reset-password"]) {
    await page.goto(path);
    await expectAccessible(page, path);
  }
});

test("main screens are accessible (management user)", async ({ page }) => {
  test.setTimeout(90000);
  await login(page, "naledi");
  for (const path of ["/", "/tasks", "/meetings", "/projects", "/knowledge", "/search?q=pilot", "/reports", "/opportunities", "/learning", "/learning/improvements", "/management", "/notifications", "/profile"]) {
    await page.goto(path);
    await expectAccessible(page, path);
  }
});

test("administration screens are accessible", async ({ page }) => {
  await login(page, "grace");
  for (const path of ["/admin/users", "/admin/roles", "/admin/settings", "/admin/data", "/admin/audit"]) {
    await page.goto(path);
    await expectAccessible(page, path);
  }
});
