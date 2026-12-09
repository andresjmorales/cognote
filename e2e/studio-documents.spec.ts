import { test, expect } from "@playwright/test";
import { SEED, signInAsTeacher } from "./helpers/auth";

const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"
);

test.describe("studio documents", () => {
  test("upload, share to the family portal, unshare, delete", async ({ page }) => {
    // Unique bytes and title so reruns never hit the duplicate-file guard.
    const stamp = `${Date.now()}`;
    const title = `Studio Policy ${stamp}`;
    const portal = `/portal/${SEED.portalTokenJordan}`;

    await signInAsTeacher(page);
    await page.goto("/studio");
    const card = page.locator("#documents");
    await expect(card.getByRole("heading", { name: "Documents" })).toBeVisible();

    await card.getByRole("button", { name: "Upload", exact: true }).click();
    await card.locator("#studio-document-file").setInputFiles({
      name: "policy.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.concat([PDF, Buffer.from(`% ${stamp}\n`)]),
    });
    await card.getByLabel("Title").fill(title);
    await card.getByRole("button", { name: "Upload", exact: true }).click();

    const link = card.getByRole("link", { name: new RegExp(`^${title}`) });
    await expect(link).toBeVisible();
    const fileUrl = await link.getAttribute("href");
    expect(fileUrl).toMatch(/^\/api\/documents\/[0-9a-f-]+\/file$/);
    const documentId = fileUrl!.split("/")[3];

    // The teacher can open it; it renders inline as a PDF.
    const teacherFile = await page.request.get(fileUrl!);
    expect(teacherFile.status()).toBe(200);
    expect(teacherFile.headers()["content-type"]).toBe("application/pdf");

    // Private by default: not on the portal, and the portal route 404s.
    const portalFileUrl = `/api/portal/${SEED.portalTokenJordan}/documents/${documentId}`;
    expect((await page.request.get(portalFileUrl)).status()).toBe(404);
    await page.goto(portal);
    await expect(page.getByRole("link", { name: title })).toHaveCount(0);

    // Share it.
    await page.goto("/studio");
    await card
      .getByRole("switch", { name: `Share ${title} with families` })
      .click();
    await expect(
      card.getByRole("switch", { name: `Share ${title} with families` })
    ).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("status").filter({ hasText: "Shared with families" })).toBeVisible();

    await page.goto(portal);
    const portalLink = page
      .locator("#studio-policies")
      .getByRole("link", { name: title });
    await expect(portalLink).toBeVisible();
    await expect(portalLink).toHaveAttribute("href", portalFileUrl);
    const familyFile = await page.request.get(portalFileUrl);
    expect(familyFile.status()).toBe(200);
    expect(familyFile.headers()["content-type"]).toBe("application/pdf");

    // Unshare: the link disappears and the file is no longer reachable.
    await page.goto("/studio");
    await card
      .getByRole("switch", { name: `Share ${title} with families` })
      .click();
    await expect(
      card.getByRole("switch", { name: `Share ${title} with families` })
    ).toHaveAttribute("aria-checked", "false");
    await page.goto(portal);
    await expect(page.getByRole("link", { name: title })).toHaveCount(0);
    expect((await page.request.get(portalFileUrl)).status()).toBe(404);

    // Delete.
    await page.goto("/studio");
    await card.getByRole("button", { name: `Delete ${title}` }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(card.getByRole("link", { name: new RegExp(`^${title}`) })).toHaveCount(0);
    expect((await page.request.get(fileUrl!)).status()).toBe(404);
  });

  test("rejects a file whose contents don't match its type", async ({ page }) => {
    await signInAsTeacher(page);
    await page.goto("/studio");
    const card = page.locator("#documents");
    await card.getByRole("button", { name: "Upload", exact: true }).click();
    await card.locator("#studio-document-file").setInputFiles({
      name: "not-really.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("<html><script>alert(1)</script></html>"),
    });
    await card.getByRole("button", { name: "Upload", exact: true }).click();
    await expect(card.getByRole("alert")).toHaveText(
      "File does not look like a .pdf file"
    );
  });
});
