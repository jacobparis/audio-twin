import { vi } from "vitest";

// Cache directives are compiled by Next.js, not by vitest, so here cached functions just run
// uncached and these calls are no-ops. Tests that care about invalidation spy on them.
vi.mock("next/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/cache")>()),
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
  refresh: vi.fn(),
}));
