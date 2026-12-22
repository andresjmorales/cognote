import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const cancelBillableSubscriptions = vi.fn();
const createPlatformStripe = vi.fn();
vi.mock("@/lib/hosted-billing/founding", () => ({
  cancelBillableSubscriptions: (...args: unknown[]) =>
    cancelBillableSubscriptions(...args),
}));
vi.mock("@/lib/hosted-billing/stripe", () => ({
  createPlatformStripe: () => createPlatformStripe(),
}));
vi.mock("@/lib/server/scheduling", () => ({
  getPolicy: async () => ({ stripe_secret_key: null }),
}));

import { deleteAccount, listStorageFiles } from "./delete-account";

type Entry = { name: string; id: string | null };

function fakeService(opts: {
  customerId?: string | null;
  folders?: Record<string, Entry[]>;
  rpcError?: string;
}) {
  const steps: string[] = [];
  const removed: string[] = [];
  const service = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { stripe_customer_id: opts.customerId ?? null },
            error: null,
          }),
        }),
      }),
    }),
    rpc: async (name: string) => {
      steps.push(name);
      return { error: opts.rpcError ? { message: opts.rpcError } : null };
    },
    storage: {
      from: (bucket: string) => ({
        list: async (folder: string, { limit, offset }: { limit: number; offset: number }) => ({
          data: (opts.folders?.[`${bucket}:${folder}`] ?? []).slice(offset, offset + limit),
          error: null,
        }),
        remove: async (paths: string[]) => {
          steps.push("remove files");
          removed.push(...paths);
          return { error: null };
        },
      }),
    },
    auth: {
      admin: {
        deleteUser: async () => {
          steps.push("delete user");
          return { error: null };
        },
      },
    },
  };
  return { service: service as unknown as SupabaseClient, steps, removed };
}

describe("deleteAccount", () => {
  beforeEach(() => {
    cancelBillableSubscriptions.mockReset();
    createPlatformStripe.mockReset();
  });

  it("deletes nothing when the subscription can't be cancelled", async () => {
    createPlatformStripe.mockReturnValue({});
    cancelBillableSubscriptions.mockRejectedValue(new Error("Stripe is down"));
    const { service, steps } = fakeService({ customerId: "cus_1" });
    await expect(deleteAccount(service, "t1")).rejects.toThrow("Stripe is down");
    expect(steps).toEqual([]);
  });

  it("keeps the files and the sign-in when the studio data can't be deleted", async () => {
    const { service, steps } = fakeService({ rpcError: "boom" });
    await expect(deleteAccount(service, "t1")).rejects.toThrow("boom");
    expect(steps).toEqual(["delete_studio"]);
  });

  it("removes data, nested files, then the sign-in", async () => {
    const { service, steps, removed } = fakeService({
      folders: {
        "sheet-music:t1": [
          { name: "item1", id: null },
          { name: "loose.pdf", id: "a" },
        ],
        "sheet-music:t1/item1": [{ name: "score.pdf", id: "b" }],
        "avatars:t1": [{ name: "me.png", id: "c" }],
      },
    });
    await deleteAccount(service, "t1");
    expect(removed.sort()).toEqual([
      "t1/item1/score.pdf",
      "t1/loose.pdf",
      "t1/me.png",
    ]);
    expect(steps[0]).toBe("delete_studio");
    expect(steps.at(-1)).toBe("delete user");
  });
});

describe("listStorageFiles", () => {
  it("reads past the first page", async () => {
    const entries = Array.from({ length: 230 }, (_, i) => ({ name: `${i}`, id: `${i}` }));
    const { service } = fakeService({ folders: { "avatars:t1": entries } });
    expect(await listStorageFiles(service, "avatars", "t1")).toHaveLength(230);
  });
});
