import type { SupabaseClient } from "@supabase/supabase-js";
import { SHEET_MUSIC_BUCKET } from "@/lib/sheet-music";
import { STUDIO_DOCUMENTS_BUCKET } from "@/lib/studio-documents";
import { AVATARS_BUCKET } from "@/lib/avatar/constants";
import { cancelBillableSubscriptions } from "@/lib/hosted-billing/founding";
import { createPlatformStripe } from "@/lib/hosted-billing/stripe";
import { expireCheckoutSession } from "@/lib/payments";
import { fetchAllRows } from "@/lib/server/fetch-all";
import { getPolicy } from "@/lib/server/scheduling";

const STORAGE_PAGE = 100;

/** Every object under a storage folder, at any depth. */
export async function listStorageFiles(
  service: SupabaseClient,
  bucket: string,
  folder: string
): Promise<string[]> {
  const files: string[] = [];
  for (let offset = 0; ; offset += STORAGE_PAGE) {
    const { data, error } = await service.storage
      .from(bucket)
      .list(folder, { limit: STORAGE_PAGE, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw new Error(`${bucket}: ${error.message}`);
    for (const entry of data ?? []) {
      const path = `${folder}/${entry.name}`;
      // Storage lists folders as entries without an id.
      if (entry.id === null) files.push(...(await listStorageFiles(service, bucket, path)));
      else files.push(path);
    }
    if ((data ?? []).length < STORAGE_PAGE) return files;
  }
}

/** Families must not be able to pay a studio that no longer exists. */
async function closePaymentLinks(service: SupabaseClient, teacherId: string) {
  const { stripe_secret_key: secretKey } = await getPolicy(service, teacherId);
  if (!secretKey) return;
  const invoices = await fetchAllRows<{ id: string; stripe_checkout_session_id: string }>(
    () =>
      service
        .from("invoices")
        .select("id, stripe_checkout_session_id")
        .eq("teacher_id", teacherId)
        .eq("status", "sent")
        .not("stripe_checkout_session_id", "is", null)
  );
  for (const invoice of invoices) {
    try {
      await expireCheckoutSession(secretKey, invoice.stripe_checkout_session_id);
    } catch (e) {
      // The studio's key may be revoked, and Stripe closes the link within a
      // day anyway. Not a reason to refuse the deletion.
      console.error("delete account: close payment link", invoice.id, e);
    }
  }
}

/**
 * Permanently delete a teacher's account: subscription, studio data, uploaded
 * files, then the sign-in. Throws with nothing deleted if the subscription
 * can't be cancelled, so a deleted account is never billed again.
 */
export async function deleteAccount(
  service: SupabaseClient,
  teacherId: string
): Promise<void> {
  const { data: teacher, error } = await service
    .from("teachers")
    .select("stripe_customer_id")
    .eq("id", teacherId)
    .maybeSingle();
  if (error) throw new Error(error.message);

  if (teacher?.stripe_customer_id) {
    const stripe = createPlatformStripe();
    if (!stripe) throw new Error("Hosted billing is not configured");
    await cancelBillableSubscriptions(stripe, teacher.stripe_customer_id);
  }

  await closePaymentLinks(service, teacherId);

  // List files before the rows go: if storage is down, stop while the account
  // is still whole.
  const buckets = [SHEET_MUSIC_BUCKET, STUDIO_DOCUMENTS_BUCKET, AVATARS_BUCKET];
  const files = await Promise.all(
    buckets.map((bucket) => listStorageFiles(service, bucket, teacherId))
  );

  const { error: deleteError } = await service.rpc("delete_studio", {
    p_teacher_id: teacherId,
  });
  if (deleteError) throw new Error(deleteError.message);

  for (const [i, bucket] of buckets.entries()) {
    for (let start = 0; start < files[i].length; start += STORAGE_PAGE) {
      const { error: removeError } = await service.storage
        .from(bucket)
        .remove(files[i].slice(start, start + STORAGE_PAGE));
      if (removeError) {
        console.error("delete account: files left behind", teacherId, bucket, removeError.message);
      }
    }
  }

  const { error: authError } = await service.auth.admin.deleteUser(teacherId);
  if (authError) throw new Error(`Sign-in not removed: ${authError.message}`);
}
